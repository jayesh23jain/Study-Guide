import { PARAM_TYPES } from '../models/Problem.js';
import { callGeminiJson, getGeminiConfig } from '../services/aiClient.js';
import {
  getGeminiQuotaStatus,
  refundGeminiQuota,
  reserveGeminiQuota,
} from '../utils/geminiQuota.js';

const ALLOWED_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
]);
const ALLOWED_DIFFICULTIES = new Set(['Easy', 'Medium', 'Hard']);
const JS_IDENTIFIER_RE = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;
// ~10 MB raw file is ~13.7M base64 chars
const MAX_BASE64_LENGTH = 14_000_000;

function buildStarterCode(functionName, params = []) {
  if (functionName && JS_IDENTIFIER_RE.test(functionName)) {
    const argList = params.map((p) => p.name).join(', ');
    return `function ${functionName}(${argList}) {\n  // Write your solution here\n}\n`;
  }
  return `function solve() {\n  // Write your solution here\n}\n`;
}

function sanitizeParams(rawParams) {
  if (!Array.isArray(rawParams)) return [];
  const seen = new Set();
  const clean = [];
  for (const item of rawParams) {
    const name = String(item?.name || '').trim();
    const type = String(item?.type || '').trim();
    if (!JS_IDENTIFIER_RE.test(name) || !PARAM_TYPES.includes(type)) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    clean.push({ name, type });
  }
  return clean;
}

function sanitizeConstraints(rawConstraints) {
  if (!Array.isArray(rawConstraints)) return [];
  return rawConstraints
    .map((c) => {
      if (typeof c === 'string') {
        const description = c.trim();
        return description ? { param: '', description } : null;
      }
      const description = String(c?.description || '').trim();
      if (!description) return null;
      const out = {
        param: String(c?.param || '').trim(),
        description,
      };
      for (const key of ['min', 'max', 'minLength', 'maxLength']) {
        if (typeof c[key] === 'number' && Number.isFinite(c[key])) {
          out[key] = c[key];
        }
      }
      return out;
    })
    .filter(Boolean);
}

function sanitizeExamples(rawExamples, params) {
  if (!Array.isArray(rawExamples)) return [];
  const paramNames = params.map((p) => p.name);
  return rawExamples
    .filter(
      (ex) =>
        ex &&
        typeof ex.input === 'object' &&
        ex.input !== null &&
        ex.expected !== undefined
    )
    .map((ex) => {
      const cleanInput = {};
      for (const name of paramNames) {
        if (Object.prototype.hasOwnProperty.call(ex.input, name)) {
          cleanInput[name] = ex.input[name];
        }
      }
      return {
        input: Object.keys(cleanInput).length > 0 ? cleanInput : ex.input,
        expected: ex.expected,
        isExample: true,
        explanation: String(ex.explanation || '').trim(),
      };
    })
    .slice(0, 6);
}

/**
 * Streams NDJSON progress lines when the client sends `Accept: application/x-ndjson`,
 * or falls back to standard JSON otherwise.
 */
function createProgressResponder(req, res) {
  const wantsStream = String(req.headers.accept || '').includes(
    'application/x-ndjson'
  );
  let streamStarted = false;

  const ensureStream = () => {
    if (!wantsStream || streamStarted) return;
    streamStarted = true;
    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.flushHeaders?.();
  };

  return {
    sendProgress(message) {
      if (!wantsStream) return;
      ensureStream();
      res.write(`${JSON.stringify({ type: 'progress', message })}\n`);
    },
    sendResult(data) {
      if (wantsStream) {
        ensureStream();
        res.write(`${JSON.stringify({ type: 'result', ...data })}\n`);
        res.end();
        return;
      }
      res.json(data);
    },
    sendError(error, next) {
      const status = error?.status || 500;
      const message = error?.message || 'Internal server error';
      const code = error?.code || undefined;

      if (wantsStream && streamStarted) {
        res.write(
          `${JSON.stringify({
            type: 'error',
            error: message,
            status,
            code,
            quota: error?.quota || undefined,
          })}\n`
        );
        res.end();
        return;
      }
      next(error);
    },
  };
}

/**
 * Reserves 1 unit from both the per-user (GEMINI_DAILY_LIMIT) and app-wide
 * (GEMINI_TOTAL_DAILY_LIMIT) daily quotas before calling Gemini, and refunds
 * both if the Gemini call fails.
 */
async function runWithGeminiQuota(req, responder, next, fn) {
  const reservation = await reserveGeminiQuota(req.user._id);
  if (!reservation.allowed) {
    const err = new Error(
      reservation.scope === 'app'
        ? `Today's shared Gemini limit for this app (${reservation.quota.app.limit}/${reservation.quota.app.limit}) has been reached. Resets at midnight UTC.`
        : `You've reached your daily Gemini import/test limit (${reservation.quota.user.limit}/${reservation.quota.user.limit} used today). Resets at midnight UTC.`
    );
    err.status = 429;
    err.code =
      reservation.scope === 'app'
        ? 'GEMINI_APP_DAILY_LIMIT_REACHED'
        : 'GEMINI_USER_DAILY_LIMIT_REACHED';
    err.quota = reservation.quota;
    return responder.sendError(err, next);
  }

  try {
    return await fn(reservation.quota);
  } catch (error) {
    await refundGeminiQuota(req.user._id).catch(() => {});
    throw error;
  }
}

/**
 * GET /api/ai/quota
 * Returns the user's and app-wide remaining daily Gemini import/test allowance.
 */
export async function getGeminiQuota(req, res, next) {
  try {
    const quota = await getGeminiQuotaStatus(req.user._id);
    res.json({ quota });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/ai/extract-problem
 * Fast Auto-fill for the Add Problem page using GEMINI_FAST_MODEL + minimal thinking.
 * Does NOT save anything to MongoDB.
 */
export async function extractProblem(req, res, next) {
  const responder = createProgressResponder(req, res);

  try {
    const text = String(req.body?.text || '').trim();
    const file = req.body?.file || null;

    if (!text && !file?.base64) {
      return res.status(400).json({
        error:
          'Paste a coding problem or upload an image/PDF before clicking Auto-fill.',
      });
    }

    let cleanFile = null;
    if (file?.base64) {
      const mimeType = String(file.mimeType || '').toLowerCase();
      if (!ALLOWED_MIME_TYPES.has(mimeType)) {
        return res.status(400).json({
          error:
            'Unsupported file type. Upload a PNG, JPEG, WebP image, or a PDF.',
        });
      }
      if (String(file.base64).length > MAX_BASE64_LENGTH) {
        return res.status(413).json({
          error:
            'File is too large. Please upload an image or PDF under 10 MB.',
        });
      }
      cleanFile = { mimeType, base64: String(file.base64) };
    }

    const { fastModel } = getGeminiConfig();
    const startedAt = Date.now();

    const systemPrompt = `Extract a coding problem into JSON for a JavaScript practice app.
Supported types ONLY: "int", "string", "boolean", "int[]", "string[]", "int[][]".
Return ONLY valid JSON:
{
  "title": "Short problem title",
  "statement": "Complete problem description (no solutions)",
  "difficulty": "Easy" | "Medium" | "Hard",
  "concepts": ["Arrays"],
  "functionName": "camelCaseName",
  "params": [{ "name": "nums", "type": "int[]" }],
  "returnType": "int[]",
  "anyOrder": false,
  "constraints": [{ "param": "nums", "description": "2 <= nums.length <= 10^4", "min": -1000, "max": 1000, "minLength": 2, "maxLength": 10000 }],
  "examples": [{ "input": { "nums": [2,7,11,15] }, "expected": [0,1], "explanation": "" }]
}
Rules:
- Only include numeric min/max/minLength/maxLength when explicitly stated.
- Only include examples that are actually present in the problem text/image/PDF (use [] if none are given).
- Every example input object must use exact keys matching params[].name.`;

    const userPrompt = text
      ? `Extract the coding problem from this text${cleanFile ? ' and attached file' : ''}:\n\n${text}`
      : 'Extract the coding problem from the attached image or PDF.';

    await runWithGeminiQuota(req, responder, next, async (quota) => {
      const raw = await callGeminiJson({
        systemPrompt,
        userPrompt,
        file: cleanFile,
        temperature: 0.1,
        modelOverride: fastModel,
        thinkingMode: 'minimal',
        stageName: 'extract-autofill',
        onProgress: (msg) => responder.sendProgress(msg),
      });

      const params = sanitizeParams(raw.params);
      const functionName = JS_IDENTIFIER_RE.test(
        String(raw.functionName || '').trim()
      )
        ? String(raw.functionName).trim()
        : 'solve';
      const returnType = PARAM_TYPES.includes(String(raw.returnType || '').trim())
        ? String(raw.returnType).trim()
        : '';
      const difficulty = ALLOWED_DIFFICULTIES.has(raw.difficulty)
        ? raw.difficulty
        : 'Medium';
      const concepts = Array.isArray(raw.concepts)
        ? raw.concepts
            .map((c) => String(c).trim())
            .filter(Boolean)
            .slice(0, 8)
        : [];
      const constraints = sanitizeConstraints(raw.constraints);
      const examples = sanitizeExamples(raw.examples, params);

      responder.sendResult({
        durationMs: Date.now() - startedAt,
        quota,
        extracted: {
          title: String(raw.title || 'Untitled Problem').trim(),
          statement: String(raw.statement || text).trim(),
          difficulty,
          concepts,
          functionName,
          params,
          returnType,
          anyOrder: Boolean(raw.anyOrder),
          constraints,
          examples,
          starterCode: buildStarterCode(functionName, params),
        },
      });
    });
  } catch (error) {
    responder.sendError(error, next);
  }
}

/**
 * STAGE 1: POST /api/ai/stage1-signature
 * One small, fast request using GEMINI_FAST_MODEL + minimal thinking (~1-5s)
 * for functionName, params, returnType, constraints, and the statement's examples.
 */
export async function generateStage1Signature(req, res, next) {
  const responder = createProgressResponder(req, res);

  try {
    const problem = req.body?.problem;
    if (!problem?.title || !problem?.statement) {
      return res
        .status(400)
        .json({ error: 'Problem title and statement are required for Stage 1.' });
    }

    const { fastModel } = getGeminiConfig();
    const startedAt = Date.now();

    const systemPrompt = `You extract ONLY the function signature, typed parameters, constraints, and stated examples from a coding question. Be concise and fast.
Supported types ONLY: "int", "string", "boolean", "int[]", "string[]", "int[][]".
Return ONLY valid JSON:
{
  "functionName": "camelCaseJsName",
  "params": [{ "name": "nums", "type": "int[]" }],
  "returnType": "int[]",
  "anyOrder": false,
  "constraints": [{ "param": "nums", "description": "2 <= nums.length <= 10^4", "minLength": 2, "maxLength": 10000 }],
  "examples": [{ "input": { "nums": [2,7,11,15] }, "expected": [0,1], "explanation": "" }]
}
Rules:
- Only extract examples explicitly stated in the problem text; if none exist, return "examples": [].
- Every example input key MUST match params[].name.`;

    const userPrompt = `Title: ${problem.title}\n\nStatement:\n${problem.statement}`;

    await runWithGeminiQuota(req, responder, next, async (quota) => {
      const raw = await callGeminiJson({
        systemPrompt,
        userPrompt,
        temperature: 0.1,
        modelOverride: fastModel,
        thinkingMode: 'minimal',
        stageName: 'stage1-signature',
        onProgress: (msg) => responder.sendProgress(msg),
      });

      const params = sanitizeParams(raw.params);
      const functionName = JS_IDENTIFIER_RE.test(
        String(raw.functionName || '').trim()
      )
        ? String(raw.functionName).trim()
        : 'solve';
      const returnType = PARAM_TYPES.includes(String(raw.returnType || '').trim())
        ? String(raw.returnType).trim()
        : '';
      const constraints = sanitizeConstraints(raw.constraints);
      const examples = sanitizeExamples(raw.examples, params);
      const durationMs = Date.now() - startedAt;

      responder.sendResult({
        durationMs,
        quota,
        stage1: {
          functionName,
          params,
          returnType,
          anyOrder: Boolean(raw.anyOrder),
          constraints,
          examples,
          starterCode: buildStarterCode(functionName, params),
        },
      });
    });
  } catch (error) {
    responder.sendError(error, next);
  }
}

/**
 * STAGE 2: POST /api/ai/stage2-tests
 * Uses GEMINI_MODEL (with low thinking + 503 fallback) to write referenceSolution,
 * bruteForceSolution, and inputGenerator ONLY (no easier problem yet).
 * Never runs any code on the server — verified in browser Web Worker.
 */
export async function generateStage2Tests(req, res, next) {
  const responder = createProgressResponder(req, res);

  try {
    const problem = req.body?.problem;
    if (!problem?.title || !problem?.statement || !problem?.functionName) {
      return res.status(400).json({
        error: 'Title, statement, and functionName are required for Stage 2.',
      });
    }

    const params = sanitizeParams(problem.params);
    if (params.length === 0) {
      return res.status(400).json({
        error: 'At least one typed parameter is required for Stage 2.',
      });
    }

    const startedAt = Date.now();

    const systemPrompt = `Generate a JavaScript test verification bundle for a browser Web Worker (strict mode, no imports, no external libs).
Return ONLY valid JSON:
{
  "referenceSolution": "function ${problem.functionName}(${params.map((p) => p.name).join(', ')}) { ... }",
  "bruteForceSolution": "function ${problem.functionName}(${params.map((p) => p.name).join(', ')}) { ... }",
  "inputGenerator": "function generateInput(rng, options) { ... return { ... }; }"
}
Rules:
1. Both solutions MUST declare exact function name "${problem.functionName}" with params (${params.map((p) => p.name).join(', ')}) and must not mutate inputs. referenceSolution must be optimal enough to handle maximum constraint sizes (e.g. n = 100,000+) within 3 seconds.
2. inputGenerator MUST declare \`function generateInput(rng, options)\` where \`rng()\` returns [0, 1) and \`options\` is optional: \`{ targetLength?: number, valueMode?: "random" | "all-min" | "all-max", tier?: string }\`.
   - When \`options\` is omitted or \`tier === "small"\`, generate small inputs (array len <= 10, matrix <= 5x5, string len <= 14) so 200 brute-force runs finish well under 1s.
   - When \`options.targetLength\` is provided, generate arrays/strings of THAT EXACT length (clamped to constraints) using a fast O(n) loop so large sizes like 100,000 or 700,000 run in milliseconds.
   - When \`options.valueMode === "all-min"\` or \`"all-max"\`, set numeric values to the constraint's minimum or maximum while still obeying all problem guarantees.
3. Returned object MUST have exact keys [${params.map((p) => `"${p.name}"`).join(', ')}] matching types and strictly obeying ALL constraints.
4. Ensure generated inputs always satisfy problem guarantees (e.g. "exactly one valid solution").`;

    const userPrompt = JSON.stringify(
      {
        title: problem.title,
        statement: problem.statement,
        functionName: problem.functionName,
        params,
        returnType: problem.returnType || '',
        anyOrder: Boolean(problem.anyOrder),
        constraints: problem.constraints || [],
        examples: problem.examples || [],
      },
      null,
      2
    );

    await runWithGeminiQuota(req, responder, next, async (quota) => {
      const raw = await callGeminiJson({
        systemPrompt,
        userPrompt,
        temperature: 0.2,
        thinkingMode: 'low',
        stageName: 'stage2-tests',
        onProgress: (msg) => responder.sendProgress(msg),
      });

      if (
        !raw.referenceSolution ||
        !raw.bruteForceSolution ||
        !raw.inputGenerator
      ) {
        const err = new Error(
          'AI returned an incomplete Stage 2 test bundle. Please click Retry.'
        );
        err.status = 502;
        throw err;
      }

      responder.sendResult({
        durationMs: Date.now() - startedAt,
        quota,
        stage2: {
          referenceSolution: String(raw.referenceSolution),
          bruteForceSolution: String(raw.bruteForceSolution),
          inputGenerator: String(raw.inputGenerator),
        },
      });
    });
  } catch (error) {
    responder.sendError(error, next);
  }
}

/**
 * STAGE 3: POST /api/ai/stage3-easier
 * Runs last in the background without blocking Run or Submit.
 * Generates one genuinely easier stepping-stone problem + its own verification bundle.
 */
export async function generateStage3Easier(req, res, next) {
  const responder = createProgressResponder(req, res);

  try {
    const problem = req.body?.problem;
    if (problem?.isEasierProblem) {
      const err = new Error('Cannot create an easier problem for an easier problem.');
      err.status = 400;
      return responder.sendError(err, next);
    }
    if (!problem?.title || !problem?.statement) {
      return res.status(400).json({
        error: 'Problem title and statement are required for Stage 3.',
      });
    }

    const startedAt = Date.now();

    const systemPrompt = `Create ONE simpler warm-up JavaScript coding problem that teaches a core prerequisite concept for the given problem, plus its Web Worker verification bundle.
Supported types ONLY: "int", "string", "boolean", "int[]", "string[]", "int[][]".
Return ONLY valid JSON:
{
  "title": "Simpler problem title",
  "statement": "Clear problem description",
  "concepts": ["Arrays"],
  "functionName": "camelCaseName",
  "params": [{ "name": "nums", "type": "int[]" }],
  "returnType": "boolean",
  "anyOrder": false,
  "constraints": [{ "param": "nums", "description": "1 <= nums.length <= 100", "minLength": 1, "maxLength": 100 }],
  "examples": [{ "input": { "nums": [1, 2, 1] }, "expected": true, "explanation": "" }],
  "referenceSolution": "function camelCaseName(nums) { ... }",
  "bruteForceSolution": "function camelCaseName(nums) { ... }",
  "inputGenerator": "function generateInput(rng) { return { nums: ... }; }"
}
Rules:
- inputGenerator MUST declare \`function generateInput(rng)\` where \`rng()\` returns a float in [0, 1) and \`rng.int(min, max)\` returns an integer in [min, max] inclusive. Do not call any external libraries.
- Keep generated inputs small so 200 brute-force runs finish well under 1s.
- Include at least 2 concrete examples whose input keys match params[].name.`;

    const userPrompt = JSON.stringify(
      {
        originalTitle: problem.title,
        originalStatement: problem.statement,
        concepts: problem.concepts || [],
      },
      null,
      2
    );

    await runWithGeminiQuota(req, responder, next, async (quota) => {
      const raw = await callGeminiJson({
        systemPrompt,
        userPrompt,
        temperature: 0.2,
        thinkingMode: 'low',
        stageName: 'stage3-easier',
        onProgress: (msg) => responder.sendProgress(msg),
      });

      const epParams = sanitizeParams(raw.params);
      const epFn = JS_IDENTIFIER_RE.test(String(raw.functionName || '').trim())
        ? String(raw.functionName).trim()
        : '';

      if (
        !raw.title ||
        !raw.statement ||
        !epFn ||
        epParams.length === 0 ||
        !raw.referenceSolution ||
        !raw.bruteForceSolution ||
        !raw.inputGenerator
      ) {
        const err = new Error(
          'AI returned an incomplete easier problem. Please click Retry.'
        );
        err.status = 502;
        throw err;
      }

      responder.sendResult({
        durationMs: Date.now() - startedAt,
        quota,
        easierProblem: {
          title: String(raw.title).trim(),
          statement: String(raw.statement).trim(),
          difficulty: 'Easy',
          concepts: Array.isArray(raw.concepts)
            ? raw.concepts
                .map((c) => String(c).trim())
                .filter(Boolean)
                .slice(0, 6)
            : [],
          functionName: epFn,
          params: epParams,
          returnType: PARAM_TYPES.includes(String(raw.returnType || '').trim())
            ? String(raw.returnType).trim()
            : '',
          anyOrder: Boolean(raw.anyOrder),
          constraints: sanitizeConstraints(raw.constraints),
          examples: sanitizeExamples(raw.examples, epParams),
          starterCode: buildStarterCode(epFn, epParams),
          referenceSolution: String(raw.referenceSolution),
          bruteForceSolution: String(raw.bruteForceSolution),
          inputGenerator: String(raw.inputGenerator),
        },
      });
    });
  } catch (error) {
    responder.sendError(error, next);
  }
}
