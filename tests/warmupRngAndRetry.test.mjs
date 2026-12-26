import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  createRng,
  generateTierInput,
} from '../client/src/utils/testTierPlanner.js';

test('createRng supports both rng() and rng.int(min, max) deterministically', () => {
  const rngA = createRng(12345);
  const rngB = createRng(12345);

  assert.equal(typeof rngA, 'function');
  assert.equal(typeof rngA.int, 'function');
  assert.equal(typeof rngA.float, 'function');
  assert.equal(typeof rngA.bool, 'function');
  assert.equal(typeof rngA.pick, 'function');
  assert.equal(typeof rngA.string, 'function');

  // Same seed produces identical sequences
  for (let i = 0; i < 50; i++) {
    const fA = rngA();
    const fB = rngB();
    assert.equal(fA, fB);
    assert.ok(fA >= 0 && fA < 1);

    const nA = rngA.int(-10, 10);
    const nB = rngB.int(-10, 10);
    assert.equal(nA, nB);
    assert.ok(Number.isInteger(nA) && nA >= -10 && nA <= 10);
  }

  assert.equal(rngA.int(5, 5), 5);
  assert.ok(['a', 'b', 'c'].includes(rngA.pick(['a', 'b', 'c'])));
  assert.equal(rngA.string(6, 'ab').length, 6);
});

test('verifyTests.worker verifies a warm-up inputGenerator that calls rng.int()', async () => {
  // Execute the real verifyTests.worker.js module with a minimal worker `self` harness
  const messages = [];
  const prevSelf = globalThis.self;
  globalThis.self = {
    postMessage(msg) {
      messages.push(msg);
    },
  };

  try {
    await import('../client/src/workers/verifyTests.worker.js');
    assert.equal(typeof globalThis.self.onmessage, 'function');

    globalThis.self.onmessage({
      data: {
        mode: 'full',
        functionName: 'sumArray',
        params: [{ name: 'nums', type: 'int[]' }],
        constraints: [
          { param: 'nums', description: '1 <= nums.length <= 20', minLength: 1, maxLength: 20, min: -10, max: 10 },
        ],
        examples: [
          { input: { nums: [1, 2, 3] }, expected: 6 },
          { input: { nums: [-2, 5] }, expected: 3 },
        ],
        anyOrder: false,
        referenceSolution: 'function sumArray(nums) { return nums.reduce((a, b) => a + b, 0); }',
        bruteForceSolution: 'function sumArray(nums) { let s = 0; for (let i = 0; i < nums.length; i++) s += nums[i]; return s; }',
        // Uses rng.int(...) — previously threw "rng.int is not a function"
        inputGenerator: `function generateInput(rng) {
          const len = rng.int(1, 8);
          const nums = [];
          for (let i = 0; i < len; i++) nums.push(rng.int(-10, 10));
          return { nums };
        }`,
      },
    });

    assert.equal(messages.length, 1);
    const result = messages[0];
    assert.equal(result.verificationStatus, 'verified', `Expected verified, got note: ${result.verificationNote}`);
    assert.ok(result.tests.length >= 2);
  } finally {
    globalThis.self = prevSelf;
  }
});

test('generateTierInput works with an inputGenerator calling rng.int()', () => {
  const genFn = (rng) => {
    const len = rng.int(2, 5);
    const nums = Array.from({ length: len }, () => rng.int(0, 9));
    return { nums };
  };

  const out = generateTierInput({
    seed: 99,
    params: [{ name: 'nums', type: 'int[]' }],
    constraints: [{ param: 'nums', minLength: 1, maxLength: 10, min: 0, max: 9 }],
    inputGeneratorFn: genFn,
    options: { tier: 'small', valueMode: 'random' },
  });

  assert.equal(out.ok, true);
  assert.ok(Array.isArray(out.input.nums));
  assert.ok(out.input.nums.length >= 2 && out.input.nums.length <= 5);
});

test('Retry re-verifies an already-saved unverified warm-up with 0 AI calls, and falls back to AI only if re-verification still fails', async () => {
  // Stub Worker + fetch + localStorage so we can test runStage3 directly in Node
  const fetchCalls = [];
  let workerMode = 'pass';

  class FakeWorker {
    postMessage(payload) {
      queueMicrotask(() => {
        if (workerMode === 'fail-saved-then-pass-ai' && payload.functionName === 'brokenSaved') {
          this.onmessage?.({
            data: {
              verificationStatus: 'unverified',
              verificationNote: 'Still mismatched',
              tests: [],
              seedTests: [],
              tierWarnings: [],
            },
          });
        } else {
          this.onmessage?.({
            data: {
              verificationStatus: 'verified',
              verificationNote: '',
              tests: payload.examples || [],
              seedTests: [],
              tierWarnings: [],
            },
          });
        }
      });
    }
    terminate() {}
  }

  const prevWorker = globalThis.Worker;
  const prevFetch = globalThis.fetch;
  const prevWindow = globalThis.window;

  globalThis.Worker = FakeWorker;
  globalThis.window = {
    localStorage: {
      getItem: () => 'fake-jwt',
      setItem() {},
      removeItem() {},
    },
    dispatchEvent() {},
  };
  globalThis.fetch = async (url, init = {}) => {
    fetchCalls.push({ url: String(url), method: init.method || 'GET' });
    if (String(url).includes('/api/ai/stage3-easier')) {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({
          easierProblem: {
            title: 'Fresh AI Warm-up',
            statement: 'Sum two numbers.',
            concepts: ['Math'],
            functionName: 'freshAdd',
            params: [{ name: 'a', type: 'int' }, { name: 'b', type: 'int' }],
            returnType: 'int',
            constraints: [],
            examples: [{ input: { a: 1, b: 2 }, expected: 3 }],
            referenceSolution: 'function freshAdd(a, b) { return a + b; }',
            bruteForceSolution: 'function freshAdd(a, b) { return a + b; }',
            inputGenerator: 'function generateInput(rng) { return { a: rng.int(0, 5), b: rng.int(0, 5) }; }',
          },
        }),
      };
    }
    if (String(url).includes('/generated-tests')) {
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    // GET /api/problems/:slug reload
    return {
      ok: true,
      status: 200,
      json: async () => ({
        problem: {
          slug: 'parent-prob',
          easierProblemStatus: 'verified',
          easierProblemSlug: 'parent-prob-warmup',
          easierProblemTitle: 'Warm-up',
        },
      }),
    };
  };

  try {
    const { runStage3 } = await import('../client/src/utils/generateTestsFlow.js');

    // Case A: Already-saved unverified warm-up passes local re-verification -> 0 AI calls!
    fetchCalls.length = 0;
    workerMode = 'pass';
    const resNoAi = await runStage3({
      slug: 'parent-prob',
      title: 'Parent Problem',
      statement: 'Solve it.',
      source: 'user',
      isEasierProblem: false,
      easierProblemStatus: 'unverified',
      savedUnverifiedEasier: {
        title: 'Saved Warm-up',
        statement: 'Sum array',
        functionName: 'sumArray',
        params: [{ name: 'nums', type: 'int[]' }],
        examples: [{ input: { nums: [1, 2] }, expected: 3 }],
        referenceSolution: 'function sumArray(nums) { return nums.reduce((a, b) => a + b, 0); }',
        bruteForceSolution: 'function sumArray(nums) { return nums.reduce((a, b) => a + b, 0); }',
        inputGenerator: 'function generateInput(rng) { return { nums: [rng.int(1, 5)] }; }',
      },
    });

    assert.equal(resNoAi.reverifiedWithoutAi, true);
    assert.equal(
      fetchCalls.filter((c) => c.url.includes('/api/ai/stage3-easier')).length,
      0,
      'Must NOT call AI when saved unverified warm-up verifies locally'
    );
    assert.equal(
      fetchCalls.filter((c) => c.url.includes('/generated-tests')).length,
      1,
      'Must save the locally re-verified warm-up'
    );

    // Case B: Saved unverified warm-up STILL fails -> falls back to 1 AI call
    fetchCalls.length = 0;
    workerMode = 'fail-saved-then-pass-ai';
    const resFallback = await runStage3({
      slug: 'parent-prob',
      title: 'Parent Problem',
      statement: 'Solve it.',
      source: 'user',
      isEasierProblem: false,
      easierProblemStatus: 'unverified',
      savedUnverifiedEasier: {
        title: 'Broken Saved Warm-up',
        statement: 'Broken',
        functionName: 'brokenSaved',
        params: [{ name: 'nums', type: 'int[]' }],
        examples: [{ input: { nums: [1] }, expected: 1 }],
        referenceSolution: 'function brokenSaved(nums) { return 0; }',
        bruteForceSolution: 'function brokenSaved(nums) { return 1; }',
        inputGenerator: 'function generateInput(rng) { return { nums: [rng.int(1, 5)] }; }',
      },
    });

    assert.equal(resFallback.reverifiedWithoutAi, false);
    assert.equal(
      fetchCalls.filter((c) => c.url.includes('/api/ai/stage3-easier')).length,
      1,
      'Must call AI once when saved warm-up still fails verification'
    );
  } finally {
    globalThis.Worker = prevWorker;
    globalThis.fetch = prevFetch;
    globalThis.window = prevWindow;
  }
});

test('ProblemDetailPage renders only ONE warm-up error banner (no leftover Phase 2B duplicate)', () => {
  const src = fs.readFileSync(
    new URL('../client/src/pages/ProblemDetailPage.jsx', import.meta.url),
    'utf8'
  );
  assert.ok(
    !src.includes('Hidden warm-up problem unverified'),
    'Duplicate Phase 2B warm-up unverified banner must be removed'
  );
  const easierErrorAlerts = src.match(/easierError \|\| problem\.easierProblemNote/g) || [];
  assert.equal(
    easierErrorAlerts.length,
    1,
    'ProblemDetailPage must render exactly one warm-up error banner'
  );
});
