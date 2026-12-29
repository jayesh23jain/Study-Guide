import mongoose from 'mongoose';
import Problem from '../models/Problem.js';
import Attempt from '../models/Attempt.js';
import { callGroqChat, GroqServiceError } from '../services/groqClient.js';
import {
  recordDailyActivitySafe,
  resolveLocalDateKey,
} from '../utils/spacedRepetition.js';
import {
  getUserAiHelpQuota,
  refundUserAiHelpQuota,
  reserveUserAiHelpQuota,
} from '../utils/aiHelpQuota.js';

const MAX_PASSED_CODE_CHARS = 8000;

function canAccessProblem(problem, userId) {
  if (!problem) return false;
  if (problem.source === 'sample') return true;
  return Boolean(problem.owner && String(problem.owner) === String(userId));
}

function parseExplanationJson(rawText) {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsed = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    // Fallback: extract first JSON object if model wrapped it with prose
    const objMatch = cleaned.match(/\{[\s\S]*\}/);
    if (objMatch) {
      try {
        parsed = JSON.parse(objMatch[0]);
      } catch {
        parsed = null;
      }
    }
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new GroqServiceError(
      'Groq returned an unreadable explanation format. Please try again.',
      502,
      'EXPLANATION_PARSE_ERROR'
    );
  }

  const idea = String(parsed.idea || '').trim();
  const steps = Array.isArray(parsed.steps)
    ? parsed.steps.map((s) => String(s || '').trim()).filter(Boolean)
    : [];
  const timeComplexity = String(parsed.timeComplexity || '').trim();
  const spaceComplexity = String(parsed.spaceComplexity || '').trim();

  if (!idea || steps.length === 0 || !timeComplexity || !spaceComplexity) {
    throw new GroqServiceError(
      'Groq returned an incomplete explanation. Please try again.',
      502,
      'EXPLANATION_INCOMPLETE'
    );
  }

  return {
    idea,
    steps: steps.slice(0, 8),
    timeComplexity,
    spaceComplexity,
  };
}

const LANGUAGE_LABELS = {
  javascript: 'JavaScript',
  cpp: 'C++',
  java: 'Java',
  python: 'Python 3',
};

function formatLanguageLabel(lang) {
  return LANGUAGE_LABELS[String(lang || '').toLowerCase().trim()] || 'JavaScript';
}

/**
 * Generates a structured explanation of the user's passing solution
 * using Groq ONLY (never calls Gemini, never sends referenceSolution).
 */
export async function generateExplanationFromGroq({
  problem,
  passedCode,
  language = 'javascript',
  callGroqImpl = callGroqChat,
}) {
  const langLabel = formatLanguageLabel(language);
  const signature = problem.functionName
    ? `${problem.functionName}(${(problem.params || []).map((p) => `${p.name}: ${p.type}`).join(', ')})${problem.returnType ? ` -> ${problem.returnType}` : ''}`
    : 'Not specified';

  const constraintsText = (problem.constraints || [])
    .map((c) => `- ${c.description}`)
    .join('\n');

  const systemPrompt = `You are a concise computer science tutor explaining a student's OWN passing ${langLabel} solution.
Return ONLY valid JSON with these exact 4 keys:
{
  "idea": "2 to 3 clear sentences explaining the core idea of THIS student's passing solution.",
  "steps": [
    "Step 1 in plain English explaining what this code does first.",
    "Step 2...",
    "Step 3..."
  ],
  "timeComplexity": "O(...) — 1 concise sentence explaining why for THIS code (not a different algorithm).",
  "spaceComplexity": "O(...) — 1 concise sentence explaining why for THIS code."
}
Rules:
- Explain ONLY the student's actual passing code shown below (do not pretend they wrote a different algorithm).
- Keep steps short, concrete, and 3 to 6 items long.
- Return valid JSON only with no markdown or extra commentary.`;

  const userPrompt = [
    `Problem: ${problem.title} (${problem.difficulty})`,
    `Language: ${langLabel}`,
    `Function signature: ${signature}`,
    `Statement:\n${problem.statement}`,
    constraintsText ? `Constraints:\n${constraintsText}` : '',
    `Student's passing ${langLabel} code:\n${String(passedCode).slice(0, MAX_PASSED_CODE_CHARS)}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const { content, model, durationMs } = await callGroqImpl({
    systemPrompt,
    userPrompt,
    temperature: 0.2,
    maxCompletionTokens: 800,
    jsonMode: true,
  });

  const parsed = parseExplanationJson(content);

  return {
    ...parsed,
    provider: 'groq',
    model,
    durationMs,
  };
}

/**
 * POST /api/explanations
 * Phase 8: Explains the user's saved `passedCode` using Groq ONLY.
 * Rules enforced:
 * 1. Unlocked ONLY when attempt.status === 'passed' (full tests passed).
 * 2. Explains `attempt.passedCode` (never unsubmitted editor code or referenceSolution).
 * 3. For older passed attempts without `passedCode`, returns 409 asking user to Submit again.
 * 4. Reuses saved explanation when `explainedCode === passedCode` (0 Groq calls, does NOT count against daily quota);
 *    flags `outdated: true` if a later passing solution differs so UI can offer Regenerate.
 * 5. Enforces per-user AI_HELP_DAILY_LIMIT; never falls back to Gemini.
 */
export async function requestExplanation(req, res, next) {
  try {
    const {
      problemSlug,
      attemptId,
      regenerate = false,
    } = req.body || {};

    const slug = String(problemSlug || '').toLowerCase().trim();
    if (!slug) {
      return res.status(400).json({ error: 'problemSlug is required.' });
    }

    // Explicit allowlist: never loads referenceSolution, bruteForceSolution, or inputGenerator
    const problem = await Problem.findOne({ slug })
      .select(
        'slug title difficulty statement functionName params returnType constraints source owner'
      )
      .lean();

    if (!canAccessProblem(problem, req.user._id)) {
      return res.status(404).json({ error: `Problem "${slug}" not found.` });
    }

    let attempt = null;
    if (attemptId && mongoose.Types.ObjectId.isValid(attemptId)) {
      attempt = await Attempt.findOne({
        _id: attemptId,
        user: req.user._id,
        problem: problem._id,
      });
    }
    if (!attempt) {
      attempt = await Attempt.findOne({
        user: req.user._id,
        problem: problem._id,
        isActive: true,
      }).sort({ updatedAt: -1 });
    }

    // Rule 1: Unlock ONLY after all full tests pass
    if (!attempt || attempt.status !== 'passed') {
      return res.status(403).json({
        error: 'Pass all full tests before unlocking the explanation.',
        code: 'EXPLANATION_LOCKED',
      });
    }

    // Rule 3: Older passed attempts without saved passedCode -> ask user to Submit again
    const passedCode = String(attempt.passedCode || '').trim();
    if (!passedCode) {
      return res.status(409).json({
        error:
          'Your passing code was not saved on this older attempt. Please click Submit again to save your passing solution, then generate the explanation.',
        code: 'PASSED_CODE_MISSING',
      });
    }

    const existing = attempt.explanation;
    const hasExisting = Boolean(existing && existing.idea);
    const explainedCode = String(existing?.explainedCode || '').trim();
    const isOutdated = hasExisting && explainedCode !== passedCode;

    // Rule 2: Reuse saved explanation when present and regenerate was not requested
    // Saved results NEVER count against AI_HELP_DAILY_LIMIT.
    if (hasExisting && !regenerate) {
      if (!attempt.explanationViewed) {
        attempt.explanationViewed = true;
        await attempt.save();
      }
      const quota = await getUserAiHelpQuota(req.user._id);
      return res.json({
        explanation: existing,
        reused: true,
        outdated: isOutdated,
        attemptId: attempt._id,
        quota,
      });
    }

    // Enforce per-user daily AI help limit BEFORE calling Groq
    const reservation = await reserveUserAiHelpQuota(req.user._id);
    if (!reservation.allowed) {
      return res.status(429).json({
        error: `Daily AI help limit reached (${reservation.quota.limit}/${reservation.quota.limit} used today). Saved hints and explanations remain available. Limit resets at midnight UTC.`,
        code: 'AI_HELP_DAILY_LIMIT_REACHED',
        quota: reservation.quota,
      });
    }

    // Generate explanation for attempt.passedCode via Groq ONLY
    let generated;
    try {
      generated = await generateExplanationFromGroq({
        problem,
        passedCode,
        language: attempt.passedLanguage || attempt.language || 'javascript',
      });
    } catch (err) {
      // Never burn daily quota when Groq fails (429, wrong key, unavailable model, etc.)
      await refundUserAiHelpQuota(req.user._id).catch(() => {});
      err.quota = await getUserAiHelpQuota(req.user._id).catch(() => reservation.quota);
      throw err;
    }

    const explanationEntry = {
      idea: generated.idea,
      steps: generated.steps,
      timeComplexity: generated.timeComplexity,
      spaceComplexity: generated.spaceComplexity,
      explainedCode: passedCode,
      provider: 'groq',
      model: generated.model,
      createdAt: new Date(),
    };

    attempt.explanation = explanationEntry;
    attempt.explanationViewed = true;
    attempt.date = new Date();
    await attempt.save();

    await recordDailyActivitySafe({
      userId: req.user._id,
      dateKey: resolveLocalDateKey(req),
    });

    res.json({
      explanation: attempt.explanation,
      reused: false,
      outdated: false,
      attemptId: attempt._id,
      durationMs: generated.durationMs,
      quota: reservation.quota,
    });
  } catch (error) {
    next(error);
  }
}
