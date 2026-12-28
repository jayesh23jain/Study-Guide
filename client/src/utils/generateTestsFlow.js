import { verifyBundleInWorker } from './verifyInWorker.js';
import { postAiWithProgress } from './streamAiRequest.js';
import { authFetch } from './authFetch.js';

function formatSeconds(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

async function reloadProblem(slug) {
  const res = await authFetch(`/api/problems/${encodeURIComponent(slug)}`);
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Could not reload updated problem.');
  }
  return data.problem;
}

/**
 * STAGE 1 (~1-5s target): Fast metadata + examples extraction via GEMINI_FAST_MODEL.
 * Saves signature, params, constraints, starterCode, and extracted examples immediately
 * so Run can be enabled right away (unless the statement has no examples).
 */
export async function runStage1(problem, { onProgress } = {}) {
  const startedAt = performance.now();

  const alreadyHasStage1 =
    Boolean(problem.functionName) &&
    (problem.params || []).length > 0 &&
    (problem.examples || []).length > 0;

  if (alreadyHasStage1) {
    console.log(`[Stage 1] Skipped (already extracted) for "${problem.slug}" (0.0s)`);
    return {
      problem,
      durationMs: 0,
      hasExamples: true,
      skipped: true,
    };
  }

  onProgress?.('Extracting function signature, params, constraints, and examples...');
  const data = await postAiWithProgress(
    '/api/ai/stage1-signature',
    {
      problem: {
        title: problem.title,
        statement: problem.statement,
      },
    },
    { onProgress }
  );

  const s1 = data.stage1;
  const mergedParams =
    (problem.params || []).length > 0 ? problem.params : s1.params;
  const mergedFn = problem.functionName || s1.functionName;
  const mergedReturn = problem.returnType || s1.returnType;
  const mergedConstraints =
    (problem.constraints || []).length > 0 ? problem.constraints : s1.constraints;
  const mergedExamples =
    (problem.examples || []).length > 0 ? problem.examples : s1.examples;

  const saveRes = await authFetch(
    `/api/problems/${encodeURIComponent(problem.slug)}/generated-tests`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stage: 1,
        functionName: mergedFn,
        params: mergedParams,
        returnType: mergedReturn,
        anyOrder: Boolean(problem.anyOrder || s1.anyOrder),
        constraints: mergedConstraints,
        tests: mergedExamples,
      }),
    }
  );
  const saveData = await saveRes.json().catch(() => ({}));
  if (!saveRes.ok) {
    throw new Error(saveData.error || `Stage 1 save failed (HTTP ${saveRes.status}).`);
  }

  const fresh = await reloadProblem(problem.slug);
  const durationMs = Math.round(performance.now() - startedAt);
  console.log(
    `[Stage 1] Signature & ${fresh.examples.length} example(s) ready for "${problem.slug}" in ${formatSeconds(durationMs)}`
  );

  return {
    problem: fresh,
    durationMs,
    hasExamples: (fresh.examples || []).length > 0,
    skipped: false,
  };
}

/**
 * STAGE 2 (background): Generates referenceSolution, bruteForceSolution, and
 * inputGenerator with GEMINI_MODEL (low thinking + 503 fallback), verifies
 * examples + 200 random inputs in a browser Web Worker, and enables Submit.
 */
export async function runStage2(problem, { onProgress } = {}) {
  const startedAt = performance.now();

  onProgress?.('Generating reference solution, brute force, and input generator...');
  const data = await postAiWithProgress(
    '/api/ai/stage2-tests',
    {
      problem: {
        title: problem.title,
        statement: problem.statement,
        functionName: problem.functionName,
        params: problem.params,
        returnType: problem.returnType,
        anyOrder: Boolean(problem.anyOrder),
        constraints: problem.constraints || [],
        examples: problem.examples || [],
      },
    },
    { onProgress }
  );

  const s2 = data.stage2;

  onProgress?.(
    'Verifying examples, 200 small random tests, and large constraint tiers in browser Web Worker...'
  );
  const verification = await verifyBundleInWorker({
    mode: 'full',
    functionName: problem.functionName,
    params: problem.params || [],
    returnType: problem.returnType || '',
    constraints: problem.constraints || [],
    statement: problem.statement || '',
    examples: problem.examples || [],
    anyOrder: Boolean(problem.anyOrder),
    referenceSolution: s2.referenceSolution,
    bruteForceSolution: s2.bruteForceSolution,
    inputGenerator: s2.inputGenerator,
  });

  onProgress?.('Saving verified test suite and seed plan...');
  const saveRes = await authFetch(
    `/api/problems/${encodeURIComponent(problem.slug)}/generated-tests`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stage: 2,
        tests:
          verification.tests.length > 0
            ? verification.tests
            : problem.examples || [],
        seedTests: verification.seedTests || [],
        tierWarnings: verification.tierWarnings || [],
        referenceSolution: s2.referenceSolution,
        bruteForceSolution: s2.bruteForceSolution,
        inputGenerator: s2.inputGenerator,
        verificationStatus: verification.verificationStatus,
        verificationNote: verification.verificationNote,
      }),
    }
  );
  const saveData = await saveRes.json().catch(() => ({}));
  if (!saveRes.ok) {
    throw new Error(saveData.error || `Stage 2 save failed (HTTP ${saveRes.status}).`);
  }

  const fresh = await reloadProblem(problem.slug);
  const durationMs = Math.round(performance.now() - startedAt);
  console.log(
    `[Stage 2] ${fresh.tests.length} small + ${fresh.seedTests.length} seed tests (${fresh.verificationStatus}) ready for "${problem.slug}" in ${formatSeconds(durationMs)}`
  );

  return {
    problem: fresh,
    durationMs,
  };
}

/**
 * ZERO-AI local upgrade / constraint rebuild:
 * Rebuilds small edge tests + medium/large/max-length seedTests in the browser
 * Web Worker using the problem's existing referenceSolution & inputGenerator
 * without making any Gemini API calls.
 */
export async function runLocalTierUpgrade(problem, { onProgress } = {}) {
  const startedAt = performance.now();

  onProgress?.(
    'Building constraint-based test tiers locally in browser Web Worker (0 AI calls)...'
  );

  const verification = await verifyBundleInWorker({
    mode: 'upgrade-only',
    functionName: problem.functionName,
    params: problem.params || [],
    returnType: problem.returnType || '',
    constraints: problem.constraints || [],
    statement: problem.statement || '',
    examples: problem.examples || [],
    existingTests: problem.tests || [],
    anyOrder: Boolean(problem.anyOrder),
    referenceSolution: problem.referenceSolution || '',
    bruteForceSolution: problem.bruteForceSolution || '',
    inputGenerator: problem.inputGenerator || '',
  });

  if (verification.status !== 'ok') {
    throw new Error(
      verification.verificationNote || 'Local tier upgrade failed in Web Worker.'
    );
  }

  onProgress?.('Saving upgraded test tiers...');
  const saveRes = await authFetch(
    `/api/problems/${encodeURIComponent(problem.slug)}/generated-tests`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stage: 'upgrade-tiers',
        tests:
          verification.tests.length > 0
            ? verification.tests
            : problem.tests || [],
        seedTests: verification.seedTests || [],
        tierWarnings: verification.tierWarnings || [],
        verificationStatus:
          problem.bruteForceSolution && problem.inputGenerator
            ? verification.verificationStatus
            : problem.verificationStatus,
        verificationNote: verification.verificationNote,
      }),
    }
  );
  const saveData = await saveRes.json().catch(() => ({}));
  if (!saveRes.ok) {
    throw new Error(
      saveData.error || `Failed to save upgraded tiers (HTTP ${saveRes.status}).`
    );
  }

  const fresh = await reloadProblem(problem.slug);
  const durationMs = Math.round(performance.now() - startedAt);
  console.log(
    `[Tier Upgrade] 0 AI calls — ${fresh.tests.length} small + ${fresh.seedTests.length} seed tests ready for "${problem.slug}" in ${formatSeconds(durationMs)}`
  );

  return {
    problem: fresh,
    durationMs,
    verificationStatus: verification.verificationStatus,
  };
}

/**
 * Helper to persist a verified (or unverified) Stage 3 warm-up problem.
 */
async function saveStage3Easier(problemSlug, ep, verification) {
  const saveRes = await authFetch(
    `/api/problems/${encodeURIComponent(problemSlug)}/generated-tests`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stage: 3,
        easierProblem: {
          ...ep,
          tests:
            verification.tests.length > 0 ? verification.tests : ep.examples || [],
          seedTests: verification.seedTests || [],
          tierWarnings: verification.tierWarnings || [],
          verificationStatus: verification.verificationStatus,
          verificationNote: verification.verificationNote,
        },
      }),
    }
  );
  const saveData = await saveRes.json().catch(() => ({}));
  if (!saveRes.ok) {
    throw new Error(saveData.error || `Stage 3 save failed (HTTP ${saveRes.status}).`);
  }
  return reloadProblem(problemSlug);
}

/**
 * STAGE 3 (on-demand): Re-verifies an already-saved unverified warm-up in the
 * browser Web Worker first (0 AI calls). Generates a brand-new warm-up with AI
 * ONLY if no saved warm-up exists or local re-verification still fails.
 * Never makes an easier problem for an easier problem.
 */
export async function runStage3(
  problem,
  { onProgress, verifyBundle = verifyBundleInWorker } = {}
) {
  const startedAt = performance.now();

  if (problem.isEasierProblem || problem.easierProblemStatus === 'verified') {
    return {
      problem,
      durationMs: 0,
      skipped: true,
    };
  }

  // 1. If an unverified warm-up is already saved, try re-verifying it first with 0 AI calls
  const savedEp = problem.savedUnverifiedEasier;
  if (
    problem.easierProblemStatus === 'unverified' &&
    savedEp?.functionName &&
    savedEp?.referenceSolution &&
    savedEp?.bruteForceSolution &&
    savedEp?.inputGenerator
  ) {
    onProgress?.('Re-verifying saved warm-up in browser Web Worker (no AI call)...');
    const recheck = await verifyBundle({
      functionName: savedEp.functionName,
      params: savedEp.params || [],
      returnType: savedEp.returnType || '',
      constraints: savedEp.constraints || [],
      statement: savedEp.statement || '',
      examples: savedEp.examples || [],
      anyOrder: Boolean(savedEp.anyOrder),
      referenceSolution: savedEp.referenceSolution,
      bruteForceSolution: savedEp.bruteForceSolution,
      inputGenerator: savedEp.inputGenerator,
    });

    if (recheck.verificationStatus === 'verified') {
      onProgress?.('Saving verified warm-up...');
      const fresh = await saveStage3Easier(problem.slug, savedEp, recheck);
      const durationMs = Math.round(performance.now() - startedAt);
      console.log(
        `[Stage 3] Re-verified saved warm-up without AI for "${problem.slug}" in ${formatSeconds(durationMs)}`
      );
      return {
        problem: fresh,
        durationMs,
        skipped: false,
        reverifiedWithoutAi: true,
      };
    }
    onProgress?.('Saved warm-up still failed verification — generating a new one...');
  }

  // 2. Otherwise generate a new warm-up with Gemini and verify it in the Web Worker
  onProgress?.('Creating warm-up problem...');
  const data = await postAiWithProgress(
    '/api/ai/stage3-easier',
    {
      problem: {
        title: problem.title,
        statement: problem.statement,
        concepts: problem.concepts || [],
        params: problem.params || [],
        returnType: problem.returnType || '',
        isEasierProblem: Boolean(problem.isEasierProblem),
      },
    },
    { onProgress }
  );

  const ep = data.easierProblem;

  onProgress?.('Verifying warm-up problem in browser Web Worker...');
  const verification = await verifyBundle({
    functionName: ep.functionName,
    params: ep.params || [],
    returnType: ep.returnType || '',
    constraints: ep.constraints || [],
    statement: ep.statement || '',
    examples: ep.examples || [],
    anyOrder: Boolean(ep.anyOrder),
    referenceSolution: ep.referenceSolution,
    bruteForceSolution: ep.bruteForceSolution,
    inputGenerator: ep.inputGenerator,
  });

  onProgress?.('Saving warm-up problem...');
  const fresh = await saveStage3Easier(problem.slug, ep, verification);
  const durationMs = Math.round(performance.now() - startedAt);
  console.log(
    `[Stage 3] Hidden warm-up (${fresh.easierProblemStatus}) finished for "${problem.slug}" in ${formatSeconds(durationMs)}`
  );

  return {
    problem: fresh,
    durationMs,
    skipped: false,
    reverifiedWithoutAi: false,
  };
}
