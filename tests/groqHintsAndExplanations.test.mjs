import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import app from '../server/src/app.js';
import User from '../server/src/models/User.js';
import Problem from '../server/src/models/Problem.js';
import Attempt from '../server/src/models/Attempt.js';
import {
  DEFAULT_GROQ_MODEL,
  GROQ_CHAT_COMPLETIONS_URL,
  buildGroqReasoningParams,
  callGroqChat,
  parseGroqDurationSeconds,
} from '../server/src/services/groqClient.js';
import { DEFAULT_AI_HELP_DAILY_LIMIT } from '../server/src/utils/aiHelpQuota.js';
import { generateHint } from '../server/src/controllers/hintController.js';

const requireFromServer = createRequire(
  new URL('../server/package.json', import.meta.url)
);
const jwt = requireFromServer('jsonwebtoken');

test('Groq defaults & request payload follow Groq docs (reasoning vs non-reasoning)', async () => {
  assert.equal(DEFAULT_GROQ_MODEL, 'openai/gpt-oss-120b');
  assert.equal(DEFAULT_AI_HELP_DAILY_LIMIT, 10);

  // Reasoning model (openai/gpt-oss-120b): reasoning_effort + reasoning_format, NEVER include_reasoning
  const rParams = buildGroqReasoningParams('openai/gpt-oss-120b');
  assert.equal(rParams.reasoning_effort, 'low');
  assert.equal(rParams.reasoning_format, 'hidden');
  assert.equal('include_reasoning' in rParams, false);

  // Non-reasoning model: omit reasoning_* completely
  assert.deepEqual(buildGroqReasoningParams('llama-3.1-8b-instant'), {});

  // Verify real request shape built by callGroqChat
  const prevKey = process.env.GROQ_API_KEY;
  const prevModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = 'gsk_test_dummy_key_12345';
  process.env.GROQ_MODEL = 'openai/gpt-oss-120b';

  let capturedUrl = '';
  let capturedHeaders = null;
  let capturedBody = null;
  try {
    const res = await callGroqChat({
      systemPrompt: 'You are a tutor.',
      userPrompt: 'Explain why my loop misses the last index.',
      jsonMode: true,
      fetchImpl: async (url, init) => {
        capturedUrl = url;
        capturedHeaders = init.headers;
        capturedBody = JSON.parse(init.body);
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            choices: [
              {
                message: {
                  content: '<think>hidden thought</think>{"idea":"ok"}',
                },
              },
            ],
          }),
        };
      },
    });

    assert.equal(capturedUrl, GROQ_CHAT_COMPLETIONS_URL);
    assert.equal(capturedHeaders.Authorization, 'Bearer gsk_test_dummy_key_12345');
    assert.equal(capturedBody.model, 'openai/gpt-oss-120b');
    assert.equal(capturedBody.reasoning_effort, 'low');
    assert.equal(capturedBody.reasoning_format, 'hidden');
    assert.equal('include_reasoning' in capturedBody, false);
    assert.deepEqual(capturedBody.response_format, { type: 'json_object' });
    assert.ok(capturedBody.max_completion_tokens >= 1800);
    assert.equal(res.content, '{"idea":"ok"}');
  } finally {
    if (prevKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevKey;
    if (prevModel === undefined) delete process.env.GROQ_MODEL;
    else process.env.GROQ_MODEL = prevModel;
  }
});

test('Groq error mapping: 429 retry time, 401 wrong key (no leak), 404 unavailable/deprecated model', async () => {
  assert.equal(parseGroqDurationSeconds('7.66s'), 8);
  assert.equal(parseGroqDurationSeconds('2m59.56s'), 180);

  const prevKey = process.env.GROQ_API_KEY;
  const prevModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = 'gsk_secret_should_never_leak';
  process.env.GROQ_MODEL = 'llama-3.3-70b-versatile';

  try {
    // 1. 429 with retry-after header
    await assert.rejects(
      () =>
        callGroqChat({
          systemPrompt: 'sys',
          userPrompt: 'usr',
          fetchImpl: async () => ({
            ok: false,
            status: 429,
            headers: new Headers({ 'retry-after': '14' }),
            json: async () => ({
              error: { type: 'rate_limit_exceeded', message: 'Rate limit reached.' },
            }),
          }),
        }),
      (err) => {
        assert.equal(err.status, 429);
        assert.equal(err.code, 'GROQ_RATE_LIMIT');
        assert.equal(err.retryAfterSeconds, 14);
        assert.ok(err.message.includes('14 seconds'));
        return true;
      }
    );

    // 2. Upstream 401 wrong key — maps to 502 (never 401 so user stays logged in), never leaks key
    await assert.rejects(
      () =>
        callGroqChat({
          systemPrompt: 'sys',
          userPrompt: 'usr',
          fetchImpl: async () => ({
            ok: false,
            status: 401,
            headers: new Headers(),
            json: async () => ({
              error: {
                code: 'invalid_api_key',
                message: 'Invalid API Key: gsk_secret_should_never_leak',
              },
            }),
          }),
        }),
      (err) => {
        assert.equal(err.status, 502);
        assert.equal(err.code, 'GROQ_AUTH_ERROR');
        assert.ok(!err.message.includes('gsk_secret_should_never_leak'));
        return true;
      }
    );

    // 3. 404 deprecated/unavailable model
    await assert.rejects(
      () =>
        callGroqChat({
          systemPrompt: 'sys',
          userPrompt: 'usr',
          fetchImpl: async () => ({
            ok: false,
            status: 404,
            headers: new Headers(),
            json: async () => ({
              error: {
                code: 'model_not_found',
                message: 'The model llama-3.3-70b-versatile has been decommissioned.',
              },
            }),
          }),
        }),
      (err) => {
        assert.equal(err.status, 503);
        assert.equal(err.code, 'GROQ_MODEL_UNAVAILABLE');
        assert.ok(err.message.includes('unavailable or deprecated'));
        return true;
      }
    );
  } finally {
    if (prevKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevKey;
    if (prevModel === undefined) delete process.env.GROQ_MODEL;
    else process.env.GROQ_MODEL = prevModel;
  }
});

test('Daily quota, 429/auth/model refunds, saved explanation reuse, code filtering, and legacy saved hints/explanations', async () => {
  const prevSecret = process.env.JWT_SECRET;
  const prevKey = process.env.GROQ_API_KEY;
  const prevModel = process.env.GROQ_MODEL;
  const prevLimit = process.env.AI_HELP_DAILY_LIMIT;
  const prevFetch = globalThis.fetch;

  process.env.JWT_SECRET = 'groq-route-test-secret';
  process.env.GROQ_API_KEY = 'gsk_dummy_route_key';
  process.env.GROQ_MODEL = 'openai/gpt-oss-120b';
  process.env.AI_HELP_DAILY_LIMIT = '2';

  const USER_ID = '507f1f77bcf86cd799439401';
  const PROB_ID = '507f1f77bcf86cd799439410';
  const ATT_ID = '507f1f77bcf86cd799439420';

  const userDoc = {
    _id: USER_ID,
    name: 'Learner',
    email: 'learner@example.com',
    aiHelpUsageDate: '',
    aiHelpUsageCount: 0,
  };

  const problemDoc = {
    _id: PROB_ID,
    slug: 'two-sum',
    title: 'Two Sum',
    difficulty: 'Easy',
    statement: 'Return indices of two numbers that add up to target.',
    functionName: 'twoSum',
    params: [
      { name: 'nums', type: 'int[]' },
      { name: 'target', type: 'int' },
    ],
    returnType: 'int[]',
    constraints: [{ description: '2 <= nums.length <= 10^4' }],
    anyOrder: true,
    starterCode: 'function twoSum(nums, target) {\n}\n',
    source: 'sample',
    owner: null,
    // Must NEVER be queried or sent to Groq
    referenceSolution: 'SECRET_REFERENCE_SOLUTION_DO_NOT_SEND',
  };

  // Pre-seed an attempt with an OLD legacy 'ollama' hint and legacy 'ollama' explanation
  // to confirm old saved entries still load and save cleanly!
  const attemptDoc = {
    _id: ATT_ID,
    user: USER_ID,
    problem: PROB_ID,
    code: 'function twoSum(nums, target) { return []; }',
    passedCode: 'function twoSum(nums, target) { const m = new Map(); for (let i=0;i<nums.length;i++){const d=target-nums[i];if(m.has(d))return [m.get(d),i];m.set(nums[i],i);} }',
    status: 'passed',
    isActive: true,
    hintsUsed: 1,
    hints: [
      {
        level: 1,
        question: '',
        text: 'Old saved Level 1 hint still displays.',
        provider: 'ollama',
        model: 'qwen2.5-coder:7b',
        isRetry: false,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      },
    ],
    explanationViewed: false,
    explanation: {
      idea: 'Old saved explanation still displays.',
      steps: ['Scan the array once with a map.'],
      timeComplexity: 'O(n)',
      spaceComplexity: 'O(n)',
      explainedCode: 'function twoSum(nums, target) { const m = new Map(); for (let i=0;i<nums.length;i++){const d=target-nums[i];if(m.has(d))return [m.get(d),i];m.set(nums[i],i);} }',
      provider: 'ollama',
      model: 'qwen2.5-coder:7b',
      createdAt: new Date('2026-01-01T00:00:00Z'),
    },
    async save() {
      // Validate against real Mongoose Attempt schema so legacy enum compatibility is proven!
      const doc = new Attempt({
        user: this.user,
        problem: this.problem,
        code: this.code,
        passedCode: this.passedCode,
        status: this.status,
        hintsUsed: this.hintsUsed,
        hints: this.hints,
        explanationViewed: this.explanationViewed,
        explanation: this.explanation,
      });
      await doc.validate();
      return this;
    },
  };

  const origUserFindById = User.findById;
  const origUserFindOneAndUpdate = User.findOneAndUpdate;
  const origProbFindOne = Problem.findOne;
  const origAttFindOne = Attempt.findOne;

  let groqMode = 'ok-hint';
  let groqCalls = 0;
  let lastPromptSentToGroq = '';

  User.findById = (id) => ({
    select() {
      return this;
    },
    lean: async () => (String(id) === USER_ID ? { ...userDoc } : null),
  });
  User.findOneAndUpdate = (filter, update = {}) => ({
    select() {
      return this;
    },
    lean: async () => {
      if (String(filter._id) !== USER_ID) return null;
      if (filter.aiHelpUsageDate?.$ne && userDoc.aiHelpUsageDate === filter.aiHelpUsageDate.$ne) {
        return null;
      }
      if (typeof filter.aiHelpUsageDate === 'string' && userDoc.aiHelpUsageDate !== filter.aiHelpUsageDate) {
        return null;
      }
      if (filter.aiHelpUsageCount?.$lt !== undefined && !(userDoc.aiHelpUsageCount < filter.aiHelpUsageCount.$lt)) {
        return null;
      }
      if (filter.aiHelpUsageCount?.$gt !== undefined && !(userDoc.aiHelpUsageCount > filter.aiHelpUsageCount.$gt)) {
        return null;
      }
      if (update.$set) Object.assign(userDoc, update.$set);
      if (update.$inc?.aiHelpUsageCount) {
        userDoc.aiHelpUsageCount += update.$inc.aiHelpUsageCount;
      }
      return { ...userDoc };
    },
  });
  Problem.findOne = (filter) => {
    let selectedFields = '';
    return {
      select(fields) {
        selectedFields = String(fields || '');
        return this;
      },
      lean: async () => {
        if (filter.slug !== problemDoc.slug) return null;
        // Enforce that referenceSolution is NOT in the select allowlist
        assert.ok(!selectedFields.includes('referenceSolution'));
        const copy = { ...problemDoc };
        delete copy.referenceSolution;
        return copy;
      },
    };
  };
  Attempt.findOne = () => ({
    sort: async () => attemptDoc,
    then: (res, rej) => Promise.resolve(attemptDoc).then(res, rej),
  });

  // Intercept ONLY outgoing Groq API calls; pass localhost test server calls through to real fetch!
  globalThis.fetch = async (url, init) => {
    const strUrl = String(url);
    if (strUrl === GROQ_CHAT_COMPLETIONS_URL) {
      groqCalls += 1;
      lastPromptSentToGroq = String(init?.body || '');
      // Hard rule: never send referenceSolution to Groq
      assert.ok(!lastPromptSentToGroq.includes('SECRET_REFERENCE_SOLUTION'));

      if (groqMode === '429') {
        return {
          ok: false,
          status: 429,
          headers: new Headers({ 'retry-after': '22' }),
          json: async () => ({ error: { message: 'Rate limit reached' } }),
        };
      }
      if (groqMode === '401') {
        return {
          ok: false,
          status: 401,
          headers: new Headers(),
          json: async () => ({ error: { code: 'invalid_api_key', message: 'Bad key' } }),
        };
      }
      if (groqMode === 'ok-explanation') {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    idea: 'Uses a hash map to store seen numbers and their indices.',
                    steps: ['Walk the array once.', 'Look up the complement.', 'Return matching indices.'],
                    timeComplexity: 'O(n) single pass.',
                    spaceComplexity: 'O(n) for the map.',
                  }),
                },
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          choices: [
            {
              message: {
                content:
                  'Track each seen value and its position as you scan once, then check whether the needed complement was already seen earlier.',
              },
            },
          ],
        }),
      };
    }
    return prevFetch(url, init);
  };

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const token = jwt.sign({ sub: USER_ID }, process.env.JWT_SECRET);

  try {
    // 1. GET /api/hints/quota reports 2/2 remaining
    const q1 = await prevFetch(`${baseUrl}/api/hints/quota`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(q1.status, 200);
    assert.deepEqual((await q1.json()).quota.remaining, 2);

    // 2. Reusing saved legacy explanation does NOT call Groq and does NOT consume daily quota
    const reusedExp = await prevFetch(`${baseUrl}/api/explanations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ problemSlug: 'two-sum', regenerate: false }),
    });
    assert.equal(reusedExp.status, 200);
    const reusedBody = await reusedExp.json();
    assert.equal(reusedBody.reused, true);
    assert.equal(reusedBody.explanation.provider, 'ollama');
    assert.equal(reusedBody.quota.remaining, 2);
    assert.equal(groqCalls, 0);

    // 3. Groq 429 tells user when to retry, does NOT burn a hint level or daily quota, never falls back to Gemini
    groqMode = '429';
    const rlRes = await prevFetch(`${baseUrl}/api/hints`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ problemSlug: 'two-sum', level: 2, userCode: attemptDoc.code }),
    });
    assert.equal(rlRes.status, 429);
    const rlBody = await rlRes.json();
    assert.ok(rlBody.error.includes('22 seconds'));
    assert.equal(rlBody.quota.remaining, 2, '429 must not consume daily quota');
    assert.equal(attemptDoc.hintsUsed, 1, '429 must not consume a hint level');

    // 4. Wrong key (upstream 401 -> 502) shows clear message and does NOT burn hint level or daily quota
    groqMode = '401';
    const authErrRes = await prevFetch(`${baseUrl}/api/hints`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ problemSlug: 'two-sum', level: 2, userCode: attemptDoc.code }),
    });
    assert.equal(authErrRes.status, 502);
    const authErrBody = await authErrRes.json();
    assert.equal(authErrBody.quota.remaining, 2);
    assert.equal(attemptDoc.hintsUsed, 1);

    // 5. Successful Level 2 hint uses 1 daily quota (1/2 remaining) & keeps legacy Level 1 hint intact
    groqMode = 'ok-hint';
    const okHintRes = await prevFetch(`${baseUrl}/api/hints`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ problemSlug: 'two-sum', level: 2, userCode: attemptDoc.code }),
    });
    assert.equal(okHintRes.status, 200);
    const okHintBody = await okHintRes.json();
    assert.equal(okHintBody.provider, 'groq');
    assert.equal(okHintBody.hintsUsed, 2);
    assert.equal(okHintBody.hints.length, 2);
    assert.equal(okHintBody.hints[0].provider, 'ollama');
    assert.equal(okHintBody.hints[1].provider, 'groq');
    assert.equal(okHintBody.quota.remaining, 1);

    // 6. Regenerating explanation uses the 2nd daily quota (0/2 remaining)
    groqMode = 'ok-explanation';
    const regenRes = await prevFetch(`${baseUrl}/api/explanations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ problemSlug: 'two-sum', regenerate: true }),
    });
    assert.equal(regenRes.status, 200);
    const regenBody = await regenRes.json();
    assert.equal(regenBody.explanation.provider, 'groq');
    assert.equal(regenBody.quota.remaining, 0);

    // 7. Next AI help request blocked with 429 AI_HELP_DAILY_LIMIT_REACHED without calling Groq or burning Level 3
    const callsBeforeLimit = groqCalls;
    const blockedRes = await prevFetch(`${baseUrl}/api/hints`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ problemSlug: 'two-sum', level: 3, userCode: attemptDoc.code }),
    });
    assert.equal(blockedRes.status, 429);
    const blockedBody = await blockedRes.json();
    assert.equal(blockedBody.code, 'AI_HELP_DAILY_LIMIT_REACHED');
    assert.equal(groqCalls, callsBeforeLimit, 'Must not call Groq once daily limit is reached');
    assert.equal(attemptDoc.hintsUsed, 2, 'Daily limit error must not burn Level 3');

    // 8. Code filtering still strips full code even if Groq outputs a fenced code block
    const filtered = await generateHint({
      problem: problemDoc,
      level: 1,
      cleanCode: attemptDoc.code,
      callProvider: async () => ({
        content: 'Look at your loop bounds. ```js\nfunction twoSum(a,b){return [0,1];}\n``` What happens on the last element?',
        provider: 'groq',
        model: 'openai/gpt-oss-120b',
        durationMs: 10,
      }),
    });
    assert.ok(!filtered.text.includes('function twoSum'));
    assert.ok(!filtered.text.includes('```'));
  } finally {
    globalThis.fetch = prevFetch;
    server.close();
    User.findById = origUserFindById;
    User.findOneAndUpdate = origUserFindOneAndUpdate;
    Problem.findOne = origProbFindOne;
    Attempt.findOne = origAttFindOne;
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
    if (prevKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevKey;
    if (prevModel === undefined) delete process.env.GROQ_MODEL;
    else process.env.GROQ_MODEL = prevModel;
    if (prevLimit === undefined) delete process.env.AI_HELP_DAILY_LIMIT;
    else process.env.AI_HELP_DAILY_LIMIT = prevLimit;
  }
});

test('Ollama client, provider router, env settings, and UI messages are completely removed', () => {
  assert.equal(
    fs.existsSync(new URL('../server/src/services/ollamaClient.js', import.meta.url)),
    false,
    'ollamaClient.js must be deleted'
  );
  assert.equal(
    fs.existsSync(new URL('../server/src/services/hintProvider.js', import.meta.url)),
    false,
    'hintProvider.js must be deleted'
  );

  const envExample = fs.readFileSync(
    new URL('../server/.env.example', import.meta.url),
    'utf8'
  );
  assert.ok(!/ollama|HINT_PROVIDER|GEMINI_HINT_MODEL/i.test(envExample));
  assert.ok(envExample.includes('GROQ_API_KEY='));
  assert.ok(envExample.includes('GROQ_MODEL=openai/gpt-oss-120b'));
  assert.ok(envExample.includes('AI_HELP_DAILY_LIMIT=10'));

  const hintPanel = fs.readFileSync(
    new URL('../client/src/components/HintPanel.jsx', import.meta.url),
    'utf8'
  );
  const expPanel = fs.readFileSync(
    new URL('../client/src/components/ExplanationPanel.jsx', import.meta.url),
    'utf8'
  );
  assert.ok(!/ollama/i.test(hintPanel));
  assert.ok(!/ollama/i.test(expPanel));
  assert.ok(/sent to Groq/i.test(hintPanel));
  assert.ok(/sent to Groq/i.test(expPanel));
});
