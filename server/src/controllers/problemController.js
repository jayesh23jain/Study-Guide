import Problem, { PARAM_TYPES } from '../models/Problem.js';
import Attempt from '../models/Attempt.js';
import StudyRoom from '../models/StudyRoom.js';
import ReviewItem from '../models/ReviewItem.js';
import { closeAndDeleteActiveRoom } from '../realtime/studySocket.js';
import {
  REVIEW_INTERVAL_DAYS,
  buildRevisionKey,
  recordDailyActivitySafe,
  resolveLocalDateKey,
  scheduleReviewOnStruggleSafe,
} from '../utils/spacedRepetition.js';

const ALLOWED_DIFFICULTIES = ['Easy', 'Medium', 'Hard'];
const JS_IDENTIFIER_RE = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;
const MAX_TITLE_LENGTH = 200;
const MAX_STATEMENT_LENGTH = 30000;
const MAX_STARTER_CODE_LENGTH = 20000;
const MAX_AI_CODE_LENGTH = 50000;
const MAX_CONSTRAINTS_COUNT = 50;
const MAX_PARAMS_COUNT = 20;
const MAX_CONCEPTS_COUNT = 30;
const MAX_EXAMPLES_COUNT = 20;
const MAX_TESTS_COUNT = 100;
const MAX_SEED_TESTS_COUNT = 20;

function isOwnedByUser(problem, userId) {
  return Boolean(
    problem &&
      userId &&
      problem.owner &&
      String(problem.owner) === String(userId)
  );
}

// Turn a title like "Two Sum!" into a URL-safe slug like "two-sum".
function slugifyTitle(title) {
  const base = title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  return base || 'problem';
}

// Guarantee a unique slug in MongoDB (e.g. "two-sum" -> "two-sum-2" if taken).
async function generateUniqueSlug(title) {
  const base = slugifyTitle(title);
  let candidate = base;
  let counter = 2;

  while (await Problem.exists({ slug: candidate })) {
    candidate = `${base}-${counter}`;
    counter += 1;
  }

  return candidate;
}

// Build a clean default JS skeleton from functionName and typed params.
function buildDefaultStarterCode(functionName, params = [], returnType = '') {
  const usesTree =
    returnType === 'tree' ||
    (Array.isArray(params) && params.some((p) => p?.type === 'tree'));
  const treeHeader = usesTree
    ? '// Binary tree node: { val, left, right } (TreeNode is available globally; empty tree is null)\n'
    : '';
  if (functionName) {
    const argList = params.map((p) => p.name).join(', ');
    return `${treeHeader}function ${functionName}(${argList}) {\n  // Write your solution here\n}\n`;
  }
  return `${treeHeader}// Write your JavaScript solution here\nfunction solve() {\n  \n}\n`;
}

function normalizeConstraints(constraints) {
  if (!Array.isArray(constraints)) return [];
  return constraints
    .map((item) => {
      if (typeof item === 'string') {
        const description = item.trim();
        return description ? { param: '', description } : null;
      }
      const description = String(item?.description || '').trim();
      if (!description) return null;
      const clean = {
        param: String(item?.param || '').trim(),
        description,
      };
      for (const key of ['min', 'max', 'minLength', 'maxLength']) {
        if (typeof item[key] === 'number' && Number.isFinite(item[key])) {
          clean[key] = item[key];
        }
      }
      return clean;
    })
    .filter(Boolean);
}

function normalizeTests(rawTests) {
  if (!Array.isArray(rawTests)) return [];
  return rawTests
    .filter(
      (t) =>
        t &&
        typeof t.input === 'object' &&
        t.input !== null &&
        t.expected !== undefined
    )
    .map((t) => ({
      input: t.input,
      expected: t.expected,
      isExample: Boolean(t.isExample),
      explanation: String(t.explanation || '').trim(),
      label: String(t.label || '').trim(),
      sizeSummary: String(t.sizeSummary || '').trim(),
    }));
}

const ALLOWED_SEED_TIERS = new Set([
  'min-length',
  'small',
  'medium',
  'large',
  'max-length',
  'all-min',
  'all-max',
]);
const ALLOWED_VALUE_MODES = new Set(['random', 'all-min', 'all-max']);
const ALLOWED_TREE_SHAPES = new Set([
  '',
  'empty',
  'single',
  'balanced',
  'left-skewed',
  'right-skewed',
]);

function normalizeSeedTests(rawSeedTests) {
  if (!Array.isArray(rawSeedTests)) return [];
  return rawSeedTests
    .filter(
      (s) =>
        s &&
        ALLOWED_SEED_TIERS.has(s.tier) &&
        typeof s.seed === 'number' &&
        Number.isFinite(s.seed) &&
        typeof s.sizeHint === 'number' &&
        Number.isFinite(s.sizeHint)
    )
    .map((s) => ({
      label: String(s.label || s.tier).trim(),
      tier: s.tier,
      seed: Math.trunc(s.seed),
      sizeHint: Math.max(0, Math.trunc(s.sizeHint)),
      valueMode: ALLOWED_VALUE_MODES.has(s.valueMode) ? s.valueMode : 'random',
      treeShape: ALLOWED_TREE_SHAPES.has(String(s.treeShape || ''))
        ? String(s.treeShape || '')
        : '',
      uniqueValues: Boolean(s.uniqueValues),
      sizeSummary: String(s.sizeSummary || '').trim(),
      cappedFrom:
        typeof s.cappedFrom === 'number' && Number.isFinite(s.cappedFrom)
          ? Math.trunc(s.cappedFrom)
          : null,
    }));
}

// Shared validation & normalization used by both createProblem and updateProblem.
function validateUserProblemBody(body = {}) {
  const {
    title,
    statement,
    difficulty = 'Easy',
    concepts = [],
    constraints = [],
    functionName = '',
    params = [],
    returnType = '',
    anyOrder = false,
    starterCode = '',
    examples = [],
  } = body;

  if (!title || !String(title).trim()) {
    return { error: 'Title is required.' };
  }
  if (String(title).trim().length > MAX_TITLE_LENGTH) {
    return { error: `Title must be ${MAX_TITLE_LENGTH} characters or fewer.` };
  }
  if (!statement || !String(statement).trim()) {
    return { error: 'Problem statement is required.' };
  }
  if (String(statement).trim().length > MAX_STATEMENT_LENGTH) {
    return {
      error: `Problem statement must be ${MAX_STATEMENT_LENGTH.toLocaleString('en-US')} characters or fewer.`,
    };
  }
  if (String(starterCode || '').length > MAX_STARTER_CODE_LENGTH) {
    return {
      error: `Starter code must be ${MAX_STARTER_CODE_LENGTH.toLocaleString('en-US')} characters or fewer.`,
    };
  }
  if (Array.isArray(constraints) && constraints.length > MAX_CONSTRAINTS_COUNT) {
    return { error: `At most ${MAX_CONSTRAINTS_COUNT} constraints are allowed.` };
  }
  if (Array.isArray(params) && params.length > MAX_PARAMS_COUNT) {
    return { error: `At most ${MAX_PARAMS_COUNT} parameters are allowed.` };
  }
  if (Array.isArray(examples) && examples.length > MAX_EXAMPLES_COUNT) {
    return { error: `At most ${MAX_EXAMPLES_COUNT} examples are allowed.` };
  }
  if (!ALLOWED_DIFFICULTIES.includes(difficulty)) {
    return { error: 'Difficulty must be Easy, Medium, or Hard.' };
  }

  const cleanFunctionName = String(functionName).trim();
  if (cleanFunctionName && !JS_IDENTIFIER_RE.test(cleanFunctionName)) {
    return {
      error: 'Function name must be a valid JavaScript identifier (e.g. twoSum).',
    };
  }

  // Validate optional typed params against version 1 types
  const cleanParams = [];
  if (Array.isArray(params)) {
    for (const p of params) {
      const name = String(p?.name || '').trim();
      const type = String(p?.type || '').trim();
      if (!name && !type) continue;
      if (!name || !JS_IDENTIFIER_RE.test(name)) {
        return {
          error: `Invalid parameter name "${name}". Use a valid JS identifier.`,
        };
      }
      if (!PARAM_TYPES.includes(type)) {
        return {
          error: `Unsupported parameter type "${type}". Allowed: ${PARAM_TYPES.join(', ')}.`,
        };
      }
      cleanParams.push({ name, type });
    }
  }

  const cleanReturnType = String(returnType || '').trim();
  if (cleanReturnType && !PARAM_TYPES.includes(cleanReturnType)) {
    return { error: `Unsupported return type "${cleanReturnType}".` };
  }

  // Normalize concepts from either array of strings or comma-separated string
  const cleanConcepts = (
    Array.isArray(concepts) ? concepts : String(concepts).split(',')
  )
    .map((c) => String(c).trim())
    .filter(Boolean)
    .slice(0, MAX_CONCEPTS_COUNT);

  const cleanConstraints = normalizeConstraints(constraints);
  const cleanStarterCode = String(starterCode).trim()
    ? String(starterCode)
    : buildDefaultStarterCode(cleanFunctionName, cleanParams, cleanReturnType);

  const cleanExamples = normalizeTests(
    Array.isArray(examples)
      ? examples.map((ex) => ({ ...ex, isExample: true }))
      : []
  );

  return {
    data: {
      title: String(title).trim(),
      statement: String(statement).trim(),
      difficulty,
      concepts: cleanConcepts,
      constraints: cleanConstraints,
      functionName: cleanFunctionName,
      params: cleanParams,
      returnType: cleanReturnType,
      anyOrder: Boolean(anyOrder),
      starterCode: cleanStarterCode,
      examples: cleanExamples,
    },
  };
}

function serializeForComparison(value) {
  return JSON.stringify(value ?? null);
}

/**
 * GET /api/problems
 * Lists visible problems (hiding easier fallback problems until Phase 7):
 * - Samples (source: "sample") are visible to everyone.
 * - User problems (source: "user") are strictly private to their owner.
 */
export async function listProblems(req, res, next) {
  try {
    const requestedSource = req.query.source;
    const filter = { isEasierProblem: false };

    if (requestedSource === 'sample') {
      filter.source = 'sample';
    } else if (requestedSource === 'user') {
      if (!req.user) {
        return res.json({ problems: [] });
      }
      filter.source = 'user';
      filter.owner = req.user._id;
    } else if (req.user) {
      filter.$or = [
        { source: 'sample' },
        { source: 'user', owner: req.user._id },
      ];
    } else {
      filter.source = 'sample';
    }

    const problems = await Problem.find(filter)
      .select(
        'slug title difficulty source verificationStatus concepts functionName params returnType anyOrder createdAt'
      )
      // Sort user problems before samples, newest first within each group
      .sort({ source: -1, createdAt: -1 })
      .lean();

    res.json({ problems });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/problems/:slug
 * Fetches one problem for the editor and browser Web Worker runner.
 * Enforces privacy: another user's private problem returns 404.
 */
export async function getProblemBySlug(req, res, next) {
  try {
    const slug = req.params.slug.toLowerCase().trim();
    const problem = await Problem.findOne({ slug })
      .populate(
        'easierProblem',
        'slug title statement concepts functionName params returnType anyOrder constraints tests referenceSolution bruteForceSolution inputGenerator verificationStatus verificationNote'
      )
      .lean();

    if (!problem) {
      return res.status(404).json({ error: `Problem "${slug}" not found.` });
    }

    if (
      problem.source === 'user' &&
      !isOwnedByUser(problem, req.user?._id)
    ) {
      return res.status(404).json({ error: `Problem "${slug}" not found.` });
    }

    // Hard rule (Phase 7): Never offer or open an unverified hidden easier problem
    if (problem.isEasierProblem && problem.verificationStatus !== 'verified') {
      return res.status(404).json({
        error: 'This warm-up problem is unverified and cannot be opened.',
      });
    }

    const allTests = problem.tests || [];
    const seedTests = problem.seedTests || [];
    const examples = allTests.filter((t) => t.isExample);
    const easierProblemStatus =
      !problem.isEasierProblem && problem.easierProblem
        ? problem.easierProblem.verificationStatus
        : 'none';
    const easierVerified = easierProblemStatus === 'verified';

    // When a user's saved warm-up is unverified, include its saved verification
    // bundle so Retry can re-verify it locally in the Web Worker (0 AI calls)
    // before falling back to generating a new warm-up. Never expose its slug!
    let savedUnverifiedEasier = null;
    if (
      problem.source === 'user' &&
      !problem.isEasierProblem &&
      easierProblemStatus === 'unverified' &&
      problem.easierProblem?.functionName &&
      problem.easierProblem?.referenceSolution &&
      problem.easierProblem?.bruteForceSolution &&
      problem.easierProblem?.inputGenerator
    ) {
      const ep = problem.easierProblem;
      const epTests = Array.isArray(ep.tests) ? ep.tests : [];
      savedUnverifiedEasier = {
        title: ep.title,
        statement: ep.statement,
        concepts: ep.concepts || [],
        functionName: ep.functionName,
        params: ep.params || [],
        returnType: ep.returnType || '',
        anyOrder: Boolean(ep.anyOrder),
        constraints: ep.constraints || [],
        examples: epTests.filter((t) => t.isExample),
        referenceSolution: ep.referenceSolution,
        bruteForceSolution: ep.bruteForceSolution,
        inputGenerator: ep.inputGenerator,
      };
    }

    // When viewing an easier warm-up, look up its parent problem so
    // "Back to your problem" works reliably even after a page refresh,
    // and schedule the parent problem in "Revise today" (+1 day, non-fatal).
    let parentProblemSlug = null;
    let parentProblemTitle = null;
    if (problem.isEasierProblem) {
      const parentFilter = { easierProblem: problem._id };
      if (problem.source === 'user' && req.user?._id) {
        parentFilter.owner = req.user._id;
      }
      const parent = await Problem.findOne(parentFilter)
        .select('_id slug title')
        .lean();
      if (parent) {
        parentProblemSlug = parent.slug;
        parentProblemTitle = parent.title;
        if (req.user?._id) {
          const todayDateKey = resolveLocalDateKey(req);
          await Promise.all([
            scheduleReviewOnStruggleSafe({
              userId: req.user._id,
              problemId: parent._id,
              isEasierProblem: false,
              trigger: 'warmup',
              todayDateKey,
            }),
            recordDailyActivitySafe({
              userId: req.user._id,
              dateKey: todayDateKey,
            }),
          ]);
        }
      }
    }

    // Include active spaced-repetition review state for revision mode (?revise=1)
    let activeReview = null;
    if (req.user?._id && !problem.isEasierProblem) {
      try {
        const rev = await ReviewItem.findOne({
          user: req.user._id,
          problem: problem._id,
          status: 'active',
        })
          .select('stage status dueDateKey revisionKey lastTrigger')
          .lean();
        if (rev) {
          const stage = Number(rev.stage) || 0;
          activeReview = {
            stage,
            intervalDays: REVIEW_INTERVAL_DAYS[stage] ?? 1,
            status: rev.status,
            dueDateKey: rev.dueDateKey,
            revisionKey: rev.revisionKey || buildRevisionKey(rev.dueDateKey, stage),
            lastTrigger: rev.lastTrigger,
          };
        }
      } catch {
        activeReview = null;
      }
    }

    res.json({
      problem: {
        _id: problem._id,
        slug: problem.slug,
        title: problem.title,
        difficulty: problem.difficulty,
        statement: problem.statement,
        source: problem.source,
        functionName: problem.functionName,
        params: problem.params,
        returnType: problem.returnType,
        starterCode:
          problem.starterCode ||
          buildDefaultStarterCode(
            problem.functionName,
            problem.params,
            problem.returnType
          ),
        constraints: problem.constraints,
        examples,
        tests: allTests,
        seedTests,
        tierWarnings: problem.tierWarnings || [],
        totalTests: allTests.length + seedTests.length,
        referenceSolution: problem.referenceSolution || '',
        bruteForceSolution: problem.bruteForceSolution || '',
        inputGenerator: problem.inputGenerator || '',
        anyOrder: problem.anyOrder,
        verificationStatus: problem.verificationStatus,
        verificationNote: problem.verificationNote || '',
        testsStale: Boolean(problem.testsStale),
        easierProblemStatus,
        easierProblemNote: problem.easierProblem?.verificationNote || '',
        easierProblemSlug: easierVerified ? problem.easierProblem.slug : null,
        easierProblemTitle: easierVerified ? problem.easierProblem.title : null,
        easierProblemUsesTree: Boolean(
          problem.easierProblem &&
            (problem.easierProblem.returnType === 'tree' ||
              (problem.easierProblem.params || []).some((p) => p.type === 'tree'))
        ),
        savedUnverifiedEasier,
        parentProblemSlug,
        parentProblemTitle,
        activeReview,
        concepts: problem.concepts,
        isEasierProblem: problem.isEasierProblem,
        createdAt: problem.createdAt,
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/problems
 * Creates a user-added problem (source: "user").
 * Sets testsStale = true so ProblemDetailPage automatically generates & verifies
 * tests in a browser Web Worker right after saving.
 */
export async function createProblem(req, res, next) {
  try {
    const { data, error } = validateUserProblemBody(req.body);
    if (error) {
      return res.status(400).json({ error });
    }

    const { examples, ...problemFields } = data;
    const slug = await generateUniqueSlug(problemFields.title);

    const created = await Problem.create({
      ...problemFields,
      tests: examples,
      slug,
      source: 'user',
      owner: req.user._id,
      isEasierProblem: false,
      easierProblem: null,
      verificationStatus: 'unverified',
      verificationNote: '',
      testsStale: true,
    });

    res.status(201).json({
      problem: {
        _id: created._id,
        slug: created.slug,
        title: created.title,
        difficulty: created.difficulty,
        source: created.source,
        verificationStatus: created.verificationStatus,
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * PUT /api/problems/:slug
 * Updates a user-added problem (source: "user" only).
 * If constraints or function signature change, flags testsStale = true so tests
 * regenerate automatically against the new constraints.
 */
export async function updateProblem(req, res, next) {
  try {
    const slug = req.params.slug.toLowerCase().trim();
    const existing = await Problem.findOne({ slug });

    if (!existing) {
      return res.status(404).json({ error: `Problem "${slug}" not found.` });
    }

    if (existing.source !== 'user') {
      return res
        .status(403)
        .json({ error: 'Sample problems cannot be edited.' });
    }

    if (!isOwnedByUser(existing, req.user._id)) {
      return res
        .status(403)
        .json({ error: 'You do not have permission to edit this problem.' });
    }

    const { data, error } = validateUserProblemBody(req.body);
    if (error) {
      return res.status(400).json({ error });
    }

    const { examples, ...problemFields } = data;

    const constraintsChanged =
      serializeForComparison(existing.constraints) !==
      serializeForComparison(problemFields.constraints);
    const signatureChanged =
      existing.functionName !== problemFields.functionName ||
      serializeForComparison(existing.params) !==
        serializeForComparison(problemFields.params) ||
      Boolean(existing.anyOrder) !== Boolean(problemFields.anyOrder);

    Object.assign(existing, problemFields);

    if (examples.length > 0 && existing.tests.length === 0) {
      existing.tests = examples;
    }

    if (constraintsChanged || signatureChanged) {
      // Rebuild seedTests and re-verify against the new constraints
      existing.seedTests = [];
      existing.tierWarnings = [];
      existing.testsStale = true;
      existing.verificationStatus = 'unverified';
      existing.verificationNote =
        'Constraints or signature changed — rebuilding tests.';
    }

    await existing.save();

    res.json({
      problem: {
        _id: existing._id,
        slug: existing.slug,
        title: existing.title,
        difficulty: existing.difficulty,
        source: existing.source,
        verificationStatus: existing.verificationStatus,
        testsStale: existing.testsStale,
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * PUT /api/problems/:slug/generated-tests
 * Persists browser-Web-Worker-verified tests, reference/brute/generator code,
 * updated starterCode from signature, and (if provided) the hidden easier problem.
 * Applies to source: "user" only. Never links an easier problem to an easier problem.
 */
export async function saveGeneratedTests(req, res, next) {
  try {
    const slug = req.params.slug.toLowerCase().trim();
    const existing = await Problem.findOne({ slug });

    if (!existing) {
      return res.status(404).json({ error: `Problem "${slug}" not found.` });
    }

    if (existing.source !== 'user') {
      return res.status(403).json({
        error: 'Generated tests apply to user problems only.',
      });
    }

    if (!isOwnedByUser(existing, req.user._id)) {
      return res.status(403).json({
        error: 'You do not have permission to update this problem.',
      });
    }

    const {
      stage = null,
      functionName,
      params,
      returnType,
      anyOrder,
      constraints,
      tests,
      seedTests,
      tierWarnings,
      referenceSolution,
      bruteForceSolution,
      inputGenerator,
      verificationStatus,
      verificationNote,
      easierProblem: easierPayload,
    } = req.body || {};

    // Enforce size/count caps on generated payloads
    if (Array.isArray(tests) && tests.length > MAX_TESTS_COUNT) {
      return res.status(400).json({
        error: `At most ${MAX_TESTS_COUNT} stored tests are allowed.`,
      });
    }
    if (Array.isArray(seedTests) && seedTests.length > MAX_SEED_TESTS_COUNT) {
      return res.status(400).json({
        error: `At most ${MAX_SEED_TESTS_COUNT} seed tests are allowed.`,
      });
    }
    if (Array.isArray(constraints) && constraints.length > MAX_CONSTRAINTS_COUNT) {
      return res.status(400).json({
        error: `At most ${MAX_CONSTRAINTS_COUNT} constraints are allowed.`,
      });
    }
    for (const [label, val] of [
      ['referenceSolution', referenceSolution],
      ['bruteForceSolution', bruteForceSolution],
      ['inputGenerator', inputGenerator],
    ]) {
      if (typeof val === 'string' && val.length > MAX_AI_CODE_LENGTH) {
        return res.status(400).json({
          error: `${label} must be ${MAX_AI_CODE_LENGTH.toLocaleString('en-US')} characters or fewer.`,
        });
      }
    }

    // Stage 3 updates ONLY the linked hidden easier problem without touching main tests
    if (stage !== 3) {
      if (functionName && JS_IDENTIFIER_RE.test(String(functionName).trim())) {
        existing.functionName = String(functionName).trim();
      }
      if (Array.isArray(params) && params.length > 0) {
        const validParams = params.filter(
          (p) =>
            p?.name &&
            JS_IDENTIFIER_RE.test(String(p.name).trim()) &&
            PARAM_TYPES.includes(String(p.type || '').trim())
        );
        if (validParams.length > 0) {
          existing.params = validParams.map((p) => ({
            name: String(p.name).trim(),
            type: String(p.type).trim(),
          }));
        }
      }
      if (returnType && PARAM_TYPES.includes(String(returnType).trim())) {
        existing.returnType = String(returnType).trim();
      }
      if (typeof anyOrder === 'boolean') {
        existing.anyOrder = anyOrder;
      }
      if (
        Array.isArray(constraints) &&
        constraints.length > 0 &&
        existing.constraints.length === 0
      ) {
        existing.constraints = normalizeConstraints(constraints);
      }

      // Keep starterCode aligned with the generated function signature
      if (existing.functionName) {
        existing.starterCode = buildDefaultStarterCode(
          existing.functionName,
          existing.params,
          existing.returnType
        );
      }

      if (Array.isArray(tests)) {
        existing.tests = normalizeTests(tests);
      }
      if (Array.isArray(seedTests)) {
        existing.seedTests = normalizeSeedTests(seedTests);
      }
      if (Array.isArray(tierWarnings)) {
        existing.tierWarnings = tierWarnings
          .map((w) => String(w || '').trim())
          .filter(Boolean);
      }
      if (typeof referenceSolution === 'string') {
        existing.referenceSolution = referenceSolution;
      }
      if (typeof bruteForceSolution === 'string') {
        existing.bruteForceSolution = bruteForceSolution;
      }
      if (typeof inputGenerator === 'string') {
        existing.inputGenerator = inputGenerator;
      }

      // Stage 1 leaves testsStale = true until Stage 2 finishes verification
      if (stage === 1) {
        existing.testsStale = true;
      } else {
        if (verificationStatus) {
          existing.verificationStatus =
            verificationStatus === 'verified' ? 'verified' : 'unverified';
        }
        if (typeof verificationNote === 'string') {
          existing.verificationNote = verificationNote.trim();
        }
        existing.testsStale = false;
      }
    }

    // Save/update hidden easier problem (never make an easier problem for an easier problem)
    if (easierPayload && !existing.isEasierProblem) {
      const epParams = Array.isArray(easierPayload.params)
        ? easierPayload.params.filter(
            (p) =>
              p?.name &&
              JS_IDENTIFIER_RE.test(String(p.name).trim()) &&
              PARAM_TYPES.includes(String(p.type || '').trim())
          )
        : [];
      const epFn = JS_IDENTIFIER_RE.test(String(easierPayload.functionName || '').trim())
        ? String(easierPayload.functionName).trim()
        : '';

      if (easierPayload.title && easierPayload.statement && epFn && epParams.length > 0) {
        const epFields = {
          title: String(easierPayload.title).trim(),
          statement: String(easierPayload.statement).trim(),
          difficulty: 'Easy',
          source: 'user',
          owner: req.user._id,
          isEasierProblem: true,
          easierProblem: null,
          concepts: Array.isArray(easierPayload.concepts)
            ? easierPayload.concepts.map((c) => String(c).trim()).filter(Boolean)
            : [],
          functionName: epFn,
          params: epParams.map((p) => ({
            name: String(p.name).trim(),
            type: String(p.type).trim(),
          })),
          returnType: PARAM_TYPES.includes(String(easierPayload.returnType || '').trim())
            ? String(easierPayload.returnType).trim()
            : '',
          anyOrder: Boolean(easierPayload.anyOrder),
          constraints: normalizeConstraints(easierPayload.constraints),
          starterCode: buildDefaultStarterCode(
            epFn,
            epParams,
            PARAM_TYPES.includes(String(easierPayload.returnType || '').trim())
              ? String(easierPayload.returnType).trim()
              : ''
          ),
          tests: normalizeTests(easierPayload.tests),
          seedTests: normalizeSeedTests(easierPayload.seedTests),
          tierWarnings: Array.isArray(easierPayload.tierWarnings)
            ? easierPayload.tierWarnings
                .map((w) => String(w || '').trim())
                .filter(Boolean)
            : [],
          referenceSolution: String(easierPayload.referenceSolution || ''),
          bruteForceSolution: String(easierPayload.bruteForceSolution || ''),
          inputGenerator: String(easierPayload.inputGenerator || ''),
          verificationStatus:
            easierPayload.verificationStatus === 'verified'
              ? 'verified'
              : 'unverified',
          verificationNote: String(easierPayload.verificationNote || '').trim(),
          testsStale: false,
        };

        if (existing.easierProblem) {
          await Problem.findByIdAndUpdate(
            existing.easierProblem,
            { $set: epFields },
            { runValidators: true }
          );
        } else {
          const epSlug = await generateUniqueSlug(epFields.title);
          const epDoc = await Problem.create({ ...epFields, slug: epSlug });
          existing.easierProblem = epDoc._id;
        }
      }
    }

    await existing.save();

    res.json({
      saved: true,
      verificationStatus: existing.verificationStatus,
      totalTests: existing.tests.length + existing.seedTests.length,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * DELETE /api/problems/:slug
 * Deletes a user-created problem (source: "user" only) along with its linked
 * hidden easier problem so no orphan documents remain in MongoDB.
 */
export async function deleteProblem(req, res, next) {
  try {
    const slug = req.params.slug.toLowerCase().trim();
    const existing = await Problem.findOne({ slug });

    if (!existing) {
      return res.status(404).json({ error: `Problem "${slug}" not found.` });
    }

    if (existing.source !== 'user') {
      return res
        .status(403)
        .json({ error: 'Sample problems cannot be deleted.' });
    }

    if (!isOwnedByUser(existing, req.user._id)) {
      return res
        .status(403)
        .json({ error: 'You do not have permission to delete this problem.' });
    }

    const idsToClean = [existing._id];
    if (existing.easierProblem) {
      idsToClean.push(existing.easierProblem);
      await Problem.deleteOne({
        _id: existing.easierProblem,
        source: 'user',
        owner: req.user._id,
        isEasierProblem: true,
      });
    }

    // Close any live Study Together rooms for this problem and delete their DB records
    const linkedRooms = await StudyRoom.find({ problem: { $in: idsToClean } })
      .select('roomCode')
      .lean();
    for (const r of linkedRooms) {
      if (r?.roomCode) {
        closeAndDeleteActiveRoom(
          r.roomCode,
          'This study room was closed because the host deleted the problem.'
        );
      }
    }
    if (linkedRooms.length > 0) {
      await StudyRoom.deleteMany({ problem: { $in: idsToClean } });
    }

    await Attempt.deleteMany({ problem: { $in: idsToClean } });
    await ReviewItem.deleteMany({ problem: { $in: idsToClean } }).catch(() => {});
    await Problem.deleteOne({ _id: existing._id });

    res.json({
      deleted: true,
      slug: existing.slug,
      deletedRooms: linkedRooms.length,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/problems/:slug/convert-to-tree
 * Atomically upgrades a saved user problem from array-encoded trees to native
 * `type: "tree"` ONLY AFTER the new tree test suite has been generated and
 * verified in the browser Web Worker.
 * - Never touches existing Attempt documents (old code & History stay intact!).
 * - Refuses unverified conversions so old tests & types stay preserved on failure.
 * - Optionally upgrades the linked warm-up problem if a verified tree warm-up is provided.
 */
export async function convertProblemToTree(req, res, next) {
  try {
    const slug = req.params.slug.toLowerCase().trim();
    const existing = await Problem.findOne({ slug });

    if (!existing) {
      return res.status(404).json({ error: `Problem "${slug}" not found.` });
    }
    if (existing.source !== 'user') {
      return res
        .status(403)
        .json({ error: 'Sample problems cannot be converted.' });
    }
    if (!isOwnedByUser(existing, req.user._id)) {
      return res
        .status(403)
        .json({ error: 'You do not have permission to convert this problem.' });
    }
    if (existing.isEasierProblem) {
      return res
        .status(400)
        .json({ error: 'Convert the main problem instead of its warm-up.' });
    }

    const {
      functionName,
      params,
      returnType,
      anyOrder,
      constraints,
      tests,
      seedTests,
      tierWarnings,
      referenceSolution,
      bruteForceSolution,
      inputGenerator,
      verificationStatus,
      verificationNote,
      easierProblem: easierPayload,
    } = req.body || {};

    if (verificationStatus !== 'verified') {
      return res.status(400).json({
        error:
          'New tree tests could not be verified — keeping your old problem type and tests unchanged.',
      });
    }

    const validParams = Array.isArray(params)
      ? params
          .filter(
            (p) =>
              p?.name &&
              JS_IDENTIFIER_RE.test(String(p.name).trim()) &&
              PARAM_TYPES.includes(String(p.type || '').trim())
          )
          .map((p) => ({
            name: String(p.name).trim(),
            type: String(p.type).trim(),
          }))
      : [];

    const cleanReturnType = PARAM_TYPES.includes(String(returnType || '').trim())
      ? String(returnType).trim()
      : existing.returnType || '';

    const hasTreeType =
      cleanReturnType === 'tree' ||
      validParams.some((p) => p.type === 'tree');

    if (validParams.length === 0 || !hasTreeType) {
      return res.status(400).json({
        error: 'Converted problem must include at least one "tree" parameter or return type.',
      });
    }

    const cleanTests = normalizeTests(tests);
    if (cleanTests.length === 0) {
      return res.status(400).json({
        error: 'At least one verified tree test case is required to convert.',
      });
    }

    if (cleanTests.length > MAX_TESTS_COUNT) {
      return res.status(400).json({
        error: `At most ${MAX_TESTS_COUNT} stored tests are allowed.`,
      });
    }
    if (Array.isArray(seedTests) && seedTests.length > MAX_SEED_TESTS_COUNT) {
      return res.status(400).json({
        error: `At most ${MAX_SEED_TESTS_COUNT} seed tests are allowed.`,
      });
    }
    for (const [label, val] of [
      ['referenceSolution', referenceSolution],
      ['bruteForceSolution', bruteForceSolution],
      ['inputGenerator', inputGenerator],
    ]) {
      if (typeof val === 'string' && val.length > MAX_AI_CODE_LENGTH) {
        return res.status(400).json({
          error: `${label} exceeds maximum length.`,
        });
      }
    }

    const cleanFn =
      functionName && JS_IDENTIFIER_RE.test(String(functionName).trim())
        ? String(functionName).trim()
        : existing.functionName;

    existing.functionName = cleanFn;
    existing.params = validParams;
    existing.returnType = cleanReturnType;
    if (typeof anyOrder === 'boolean') existing.anyOrder = anyOrder;
    if (Array.isArray(constraints) && constraints.length > 0) {
      existing.constraints = normalizeConstraints(constraints);
    }
    existing.starterCode = buildDefaultStarterCode(
      cleanFn,
      validParams,
      cleanReturnType
    );
    existing.tests = cleanTests;
    existing.seedTests = normalizeSeedTests(seedTests);
    existing.tierWarnings = Array.isArray(tierWarnings)
      ? tierWarnings.map((w) => String(w || '').trim()).filter(Boolean)
      : [];
    if (typeof referenceSolution === 'string') {
      existing.referenceSolution = referenceSolution;
    }
    if (typeof bruteForceSolution === 'string') {
      existing.bruteForceSolution = bruteForceSolution;
    }
    if (typeof inputGenerator === 'string') {
      existing.inputGenerator = inputGenerator;
    }
    existing.verificationStatus = 'verified';
    existing.verificationNote = String(verificationNote || '').trim();
    existing.testsStale = false;

    // Optional verified tree warm-up replacement (only replace if verified!)
    let warmupUpdated = false;
    if (
      easierPayload &&
      easierPayload.verificationStatus === 'verified' &&
      easierPayload.title &&
      easierPayload.statement
    ) {
      const epParams = Array.isArray(easierPayload.params)
        ? easierPayload.params
            .filter(
              (p) =>
                p?.name &&
                JS_IDENTIFIER_RE.test(String(p.name).trim()) &&
                PARAM_TYPES.includes(String(p.type || '').trim())
            )
            .map((p) => ({
              name: String(p.name).trim(),
              type: String(p.type).trim(),
            }))
        : [];
      const epFn = JS_IDENTIFIER_RE.test(
        String(easierPayload.functionName || '').trim()
      )
        ? String(easierPayload.functionName).trim()
        : '';
      const epReturn = PARAM_TYPES.includes(
        String(easierPayload.returnType || '').trim()
      )
        ? String(easierPayload.returnType).trim()
        : '';

      if (epFn && epParams.length > 0) {
        const epFields = {
          title: String(easierPayload.title).trim(),
          statement: String(easierPayload.statement).trim(),
          difficulty: 'Easy',
          source: 'user',
          owner: req.user._id,
          isEasierProblem: true,
          easierProblem: null,
          concepts: Array.isArray(easierPayload.concepts)
            ? easierPayload.concepts.map((c) => String(c).trim()).filter(Boolean)
            : [],
          functionName: epFn,
          params: epParams,
          returnType: epReturn,
          anyOrder: Boolean(easierPayload.anyOrder),
          constraints: normalizeConstraints(easierPayload.constraints),
          starterCode: buildDefaultStarterCode(epFn, epParams, epReturn),
          tests: normalizeTests(easierPayload.tests),
          seedTests: normalizeSeedTests(easierPayload.seedTests),
          tierWarnings: Array.isArray(easierPayload.tierWarnings)
            ? easierPayload.tierWarnings
                .map((w) => String(w || '').trim())
                .filter(Boolean)
            : [],
          referenceSolution: String(easierPayload.referenceSolution || ''),
          bruteForceSolution: String(easierPayload.bruteForceSolution || ''),
          inputGenerator: String(easierPayload.inputGenerator || ''),
          verificationStatus: 'verified',
          verificationNote: String(easierPayload.verificationNote || '').trim(),
          testsStale: false,
        };

        if (existing.easierProblem) {
          await Problem.findByIdAndUpdate(
            existing.easierProblem,
            { $set: epFields },
            { runValidators: true }
          );
        } else {
          const epSlug = await generateUniqueSlug(epFields.title);
          const epDoc = await Problem.create({ ...epFields, slug: epSlug });
          existing.easierProblem = epDoc._id;
        }
        warmupUpdated = true;
      }
    }

    await existing.save();

    res.json({
      converted: true,
      slug: existing.slug,
      warmupUpdated,
      verificationStatus: existing.verificationStatus,
      totalTests: existing.tests.length + existing.seedTests.length,
    });
  } catch (error) {
    next(error);
  }
}
