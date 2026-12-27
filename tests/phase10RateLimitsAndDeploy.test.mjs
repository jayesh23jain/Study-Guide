import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRateLimiter } from '../server/src/middleware/rateLimit.js';
import {
  DEFAULT_GEMINI_DAILY_LIMIT,
  DEFAULT_GEMINI_TOTAL_DAILY_LIMIT,
  getGeminiQuotaStatus,
  refundGeminiQuota,
  reserveGeminiQuota,
} from '../server/src/utils/geminiQuota.js';
import { ensureMissingSamplesSeeded } from '../server/src/utils/seedSamples.js';
import {
  EASIER_SAMPLE_PROBLEMS,
  MAIN_SAMPLE_PROBLEMS,
} from '../server/src/data/sampleProblems.js';

test('Burst rate limiter returns 429 with Retry-After once max requests are exceeded', () => {
  const limiter = createRateLimiter({
    windowMs: 60_000,
    max: 3,
    keyPrefix: 'test-rl',
    message: 'Too many login attempts.',
  });

  const runOnce = (ip = '1.2.3.4') => {
    let nextCalled = false;
    let statusCode = 200;
    let body = null;
    const headers = {};
    limiter(
      { ip },
      {
        setHeader(k, v) {
          headers[k] = v;
        },
        status(code) {
          statusCode = code;
          return this;
        },
        json(payload) {
          body = payload;
          return this;
        },
      },
      () => {
        nextCalled = true;
      }
    );
    return { nextCalled, statusCode, body, headers };
  };

  assert.equal(runOnce().nextCalled, true);
  assert.equal(runOnce().nextCalled, true);
  assert.equal(runOnce().nextCalled, true);

  const blocked = runOnce();
  assert.equal(blocked.nextCalled, false);
  assert.equal(blocked.statusCode, 429);
  assert.equal(blocked.body.code, 'RATE_LIMITED');
  assert.ok(Number(blocked.headers['Retry-After']) >= 1);

  // Different IP is tracked separately
  assert.equal(runOnce('5.6.7.8').nextCalled, true);
});

test('Gemini daily quota enforces GEMINI_DAILY_LIMIT=6 per user AND GEMINI_TOTAL_DAILY_LIMIT=18 app-wide, with rollback & refund', async () => {
  assert.equal(DEFAULT_GEMINI_DAILY_LIMIT, 6);
  assert.equal(DEFAULT_GEMINI_TOTAL_DAILY_LIMIT, 18);

  const prevUserLim = process.env.GEMINI_DAILY_LIMIT;
  const prevAppLim = process.env.GEMINI_TOTAL_DAILY_LIMIT;
  process.env.GEMINI_DAILY_LIMIT = '2';
  process.env.GEMINI_TOTAL_DAILY_LIMIT = '3';

  const users = new Map([
    ['u1', { _id: 'u1', geminiUsageDate: '', geminiUsageCount: 0 }],
    ['u2', { _id: 'u2', geminiUsageDate: '', geminiUsageCount: 0 }],
  ]);
  const appDocs = new Map(); // `${key}:${date}` -> { key, date, count }

  const FakeUser = {
    findById(id) {
      return {
        select() {
          return this;
        },
        lean: async () => (users.has(id) ? { ...users.get(id) } : null),
      };
    },
    findOneAndUpdate(filter, update = {}) {
      return {
        select() {
          return this;
        },
        lean: async () => {
          const u = users.get(filter._id);
          if (!u) return null;
          if (filter.geminiUsageDate?.$ne && u.geminiUsageDate === filter.geminiUsageDate.$ne) {
            return null;
          }
          if (typeof filter.geminiUsageDate === 'string' && u.geminiUsageDate !== filter.geminiUsageDate) {
            return null;
          }
          if (filter.geminiUsageCount?.$lt !== undefined && !(u.geminiUsageCount < filter.geminiUsageCount.$lt)) {
            return null;
          }
          if (filter.geminiUsageCount?.$gt !== undefined && !(u.geminiUsageCount > filter.geminiUsageCount.$gt)) {
            return null;
          }
          if (update.$set) Object.assign(u, update.$set);
          if (update.$inc?.geminiUsageCount) u.geminiUsageCount += update.$inc.geminiUsageCount;
          return { ...u };
        },
      };
    },
  };

  const FakeAppUsage = {
    findOne({ key, date }) {
      return {
        select() {
          return this;
        },
        lean: async () => appDocs.get(`${key}:${date}`) || null,
      };
    },
    async updateOne({ key, date }, update) {
      const mapKey = `${key}:${date}`;
      if (!appDocs.has(mapKey) && update.$setOnInsert) {
        appDocs.set(mapKey, { ...update.$setOnInsert });
      }
      return { acknowledged: true };
    },
    findOneAndUpdate(filter, update = {}) {
      return {
        select() {
          return this;
        },
        lean: async () => {
          const doc = appDocs.get(`${filter.key}:${filter.date}`);
          if (!doc) return null;
          if (filter.count?.$lt !== undefined && !(doc.count < filter.count.$lt)) return null;
          if (filter.count?.$gt !== undefined && !(doc.count > filter.count.$gt)) return null;
          if (update.$inc?.count) doc.count += update.$inc.count;
          return { ...doc };
        },
      };
    },
  };

  const opts = { now: new Date('2026-12-27T05:00:00Z'), UserModel: FakeUser, AppUsageModel: FakeAppUsage };

  try {
    // u1 uses 2 of 2 (app now 2 of 3)
    const r1 = await reserveGeminiQuota('u1', opts);
    assert.equal(r1.allowed, true);
    assert.equal(r1.quota.user.remaining, 1);
    assert.equal(r1.quota.app.remaining, 2);

    const r2 = await reserveGeminiQuota('u1', opts);
    assert.equal(r2.allowed, true);
    assert.equal(r2.quota.user.remaining, 0);
    assert.equal(r2.quota.app.remaining, 1);

    // u1's 3rd request blocked by per-user limit
    const r3 = await reserveGeminiQuota('u1', opts);
    assert.equal(r3.allowed, false);
    assert.equal(r3.scope, 'user');

    // u2 uses 1 of 2 (app now 3 of 3)
    const r4 = await reserveGeminiQuota('u2', opts);
    assert.equal(r4.allowed, true);
    assert.equal(r4.quota.user.remaining, 1);
    assert.equal(r4.quota.app.remaining, 0);

    // u2's 2nd request blocked by app-wide cap AND u2's user count is rolled back to 1!
    const r5 = await reserveGeminiQuota('u2', opts);
    assert.equal(r5.allowed, false);
    assert.equal(r5.scope, 'app');
    const afterRollback = await getGeminiQuotaStatus('u2', opts);
    assert.equal(afterRollback.user.used, 1, 'User quota must roll back when app cap blocks request');
    assert.equal(afterRollback.app.used, 3);

    // Refunding after a failed Gemini call decrements BOTH user and app counts
    await refundGeminiQuota('u2', opts);
    const afterRefund = await getGeminiQuotaStatus('u2', opts);
    assert.equal(afterRefund.user.used, 0);
    assert.equal(afterRefund.app.used, 2);
  } finally {
    if (prevUserLim === undefined) delete process.env.GEMINI_DAILY_LIMIT;
    else process.env.GEMINI_DAILY_LIMIT = prevUserLim;
    if (prevAppLim === undefined) delete process.env.GEMINI_TOTAL_DAILY_LIMIT;
    else process.env.GEMINI_TOTAL_DAILY_LIMIT = prevAppLim;
  }
});

test('ensureMissingSamplesSeeded inserts ONLY missing samples and never modifies user or existing problems', async () => {
  const existingUserProb = {
    _id: 'user-prob-1',
    slug: 'my-private-problem',
    source: 'user',
    title: 'My Custom Problem',
  };
  const preExistingSample = {
    _id: 'sample-easier-1',
    slug: EASIER_SAMPLE_PROBLEMS[0].slug,
    source: 'sample',
    title: 'Original Seeded Title',
  };

  const store = [existingUserProb, preExistingSample];
  let createdCount = 0;

  const FakeProblem = {
    find(filter) {
      return {
        select() {
          return this;
        },
        lean: async () =>
          store.filter(
            (doc) =>
              doc.source === filter.source && filter.slug.$in.includes(doc.slug)
          ),
      };
    },
    async create(doc) {
      createdCount += 1;
      const saved = { _id: `created-${createdCount}`, ...doc };
      store.push(saved);
      return saved;
    },
  };

  const res1 = await ensureMissingSamplesSeeded({ ProblemModel: FakeProblem });
  assert.equal(res1.insertedEasier, EASIER_SAMPLE_PROBLEMS.length - 1);
  assert.equal(res1.insertedMain, MAIN_SAMPLE_PROBLEMS.length);
  // Existing sample and user problem untouched
  assert.equal(store[0].title, 'My Custom Problem');
  assert.equal(store[1].title, 'Original Seeded Title');

  // Running again inserts 0 records (fully idempotent)
  const res2 = await ensureMissingSamplesSeeded({ ProblemModel: FakeProblem });
  assert.equal(res2.insertedEasier, 0);
  assert.equal(res2.insertedMain, 0);
});

test('render.yaml keeps all secrets sync:false, sets required Groq & Gemini defaults, and build installs client devDeps under NODE_ENV=production', () => {
  const yaml = fs.readFileSync(
    new URL('../render.yaml', import.meta.url),
    'utf8'
  );
  for (const secretKey of [
    'MONGO_URI',
    'JWT_SECRET',
    'GEMINI_API_KEY',
    'GROQ_API_KEY',
  ]) {
    const re = new RegExp(`key:\\s*${secretKey}\\s*\\r?\\n\\s*sync:\\s*false`);
    assert.ok(re.test(yaml), `${secretKey} must be sync: false in render.yaml`);
  }
  assert.ok(yaml.includes('openai/gpt-oss-120b'));
  assert.ok(yaml.includes('GEMINI_DAILY_LIMIT'));
  assert.ok(yaml.includes('GEMINI_TOTAL_DAILY_LIMIT'));
  assert.ok(yaml.includes('AI_HELP_DAILY_LIMIT'));
  assert.ok(!/ollama/i.test(yaml));

  const rootPkg = JSON.parse(
    fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')
  );
  assert.ok(
    rootPkg.scripts.build.includes('--prefix client install --include=dev'),
    'Root build script must pass --include=dev for client so Vite installs under NODE_ENV=production'
  );
});

test('Production app.js serves built client/dist SPA and /sandbox.html with strict CSP while keeping /api/* 404s as JSON', async () => {
  const http = await import('node:http');
  const prevServe = process.env.SERVE_CLIENT_DIST;
  process.env.SERVE_CLIENT_DIST = 'true';
  try {
    // Dynamic import with query string to evaluate app.js with SERVE_CLIENT_DIST=true
    const { default: prodApp } = await import(
      `../server/src/app.js?prodcheck=${Date.now()}`
    );
    const server = http.createServer(prodApp);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
      const spaRes = await fetch(`http://127.0.0.1:${port}/problems/two-sum`);
      assert.equal(spaRes.status, 200);
      assert.equal(spaRes.headers.get('x-frame-options'), 'DENY');
      const spaCsp = spaRes.headers.get('content-security-policy') || '';
      assert.ok(!spaCsp.includes('unsafe-eval'));
      const html = await spaRes.text();
      assert.ok(html.includes('<!doctype html>') || html.includes('<div id="root">'));

      const sbRes = await fetch(`http://127.0.0.1:${port}/sandbox.html`);
      assert.equal(sbRes.status, 200);
      assert.equal(sbRes.headers.get('x-frame-options'), 'SAMEORIGIN');
      const sbCsp = sbRes.headers.get('content-security-policy') || '';
      assert.ok(sbCsp.includes("connect-src 'none'"));
      const sbHtml = await sbRes.text();
      assert.ok(sbHtml.includes('sandbox:ready'));

      const api404 = await fetch(`http://127.0.0.1:${port}/api/does-not-exist`);
      assert.equal(api404.status, 404);
      const body = await api404.json();
      assert.ok(body.error.includes('Route not found'));
    } finally {
      server.close();
    }
  } finally {
    if (prevServe === undefined) delete process.env.SERVE_CLIENT_DIST;
    else process.env.SERVE_CLIENT_DIST = prevServe;
  }
});
