import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import app from '../server/src/app.js';
import Problem from '../server/src/models/Problem.js';
import Attempt from '../server/src/models/Attempt.js';
import StudyRoom from '../server/src/models/StudyRoom.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const requireFromServer = createRequire(
  new URL('../server/package.json', import.meta.url)
);
const jwt = requireFromServer('jsonwebtoken');

function hasSchemaIndex(model, expectedSpec) {
  const indexes = model.schema.indexes();
  const target = JSON.stringify(expectedSpec);
  return indexes.some(([spec]) => JSON.stringify(spec) === target);
}

test('Problem, Attempt, and StudyRoom declare all required Group 3 database indexes', () => {
  assert.ok(
    hasSchemaIndex(Problem, {
      isEasierProblem: 1,
      source: 1,
      owner: 1,
      createdAt: -1,
    }),
    'Problem should index { isEasierProblem: 1, source: 1, owner: 1, createdAt: -1 }'
  );
  assert.ok(
    hasSchemaIndex(Problem, { easierProblem: 1 }),
    'Problem should index { easierProblem: 1 }'
  );

  assert.ok(
    hasSchemaIndex(Attempt, { user: 1, problem: 1, isActive: 1 }),
    'Attempt should keep { user: 1, problem: 1, isActive: 1 }'
  );
  assert.ok(
    hasSchemaIndex(Attempt, { user: 1, date: -1 }),
    'Attempt should keep { user: 1, date: -1 }'
  );
  assert.ok(
    hasSchemaIndex(Attempt, { user: 1, studyRoomCode: 1 }),
    'Attempt should index { user: 1, studyRoomCode: 1 }'
  );
  assert.ok(
    hasSchemaIndex(Attempt, { user: 1, status: 1, date: -1 }),
    'Attempt should index { user: 1, status: 1, date: -1 }'
  );

  assert.ok(
    hasSchemaIndex(StudyRoom, { host: 1, updatedAt: -1 }),
    'StudyRoom should index { host: 1, updatedAt: -1 }'
  );
  assert.ok(
    hasSchemaIndex(StudyRoom, { guest: 1, updatedAt: -1 }),
    'StudyRoom should index { guest: 1, updatedAt: -1 }'
  );
});

test('GET /api/attempts strips heavy fields, paginates cleanly, and still finds old attempts via search', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'group3-history-test-secret';

  const USER_ID = '507f1f77bcf86cd799439901';
  const dataset = Array.from({ length: 30 }, (_, i) => ({
    _id: `507f1f77bcf86cd79943${String(2000 + i)}`,
    user: USER_ID,
    problem: {
      _id: `507f1f77bcf86cd79943${String(3000 + i)}`,
      slug: `prob-${i}`,
      title: i === 27 ? 'Ancient Kadane Challenge' : `Problem ${i}`,
      difficulty: i === 27 ? 'Hard' : 'Easy',
      source: 'sample',
      concepts: i === 27 ? ['Dynamic Programming'] : ['Arrays'],
    },
    code: 'function big() { return 1; }\n'.repeat(100),
    passedCode: 'function big() { return 1; }\n'.repeat(100),
    status: i % 2 === 0 ? 'passed' : 'failed',
    passedTests: 5,
    totalTests: 5,
    notes: i === 27 ? 'Remember negative prefix sum reset!' : `Note ${i}`,
    hintsUsed: 2,
    hints: [{ level: 1, text: 'Long hint text '.repeat(50) }],
    explanationViewed: true,
    explanation: { idea: 'Long explanation '.repeat(50), steps: ['s1'] },
    dryRunInput: i === 0 ? { rawInputs: { nums: '[1,2,3]' } } : null,
    studyRoomCode: null,
    studyPartnerName: '',
    sharedNotepad: '',
    isActive: i === 0,
    date: new Date(Date.now() - i * 10000).toISOString(),
  }));

  let lastSelectSpec = '';
  const origFind = Attempt.find;
  const origCount = Attempt.countDocuments;

  Attempt.find = (query = {}) => {
    let selectSpec = '';
    let skipN = 0;
    let limitN = null;
    const chain = {
      select(s) {
        selectSpec = s;
        lastSelectSpec = s;
        return chain;
      },
      populate() {
        return chain;
      },
      sort() {
        return chain;
      },
      skip(n) {
        skipN = n;
        return chain;
      },
      limit(n) {
        limitN = n;
        return chain;
      },
      async lean() {
        let rows = dataset.filter((d) => !query.status || d.status === query.status);
        if (skipN) rows = rows.slice(skipN);
        if (limitN != null) rows = rows.slice(0, limitN);
        const excludes = String(selectSpec)
          .split(/\s+/)
          .filter((t) => t.startsWith('-'))
          .map((t) => t.slice(1));
        return rows.map((r) => {
          const copy = { ...r };
          for (const ex of excludes) delete copy[ex];
          return copy;
        });
      },
    };
    return chain;
  };
  Attempt.countDocuments = async (query = {}) =>
    dataset.filter((d) => !query.status || d.status === query.status).length;

  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const token = jwt.sign({ sub: USER_ID }, process.env.JWT_SECRET);

  try {
    // Page 1 (default limit 20)
    const p1Res = await fetch(`${baseUrl}/api/attempts?page=1&limit=20`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(p1Res.status, 200);
    const p1 = await p1Res.json();

    assert.equal(p1.attempts.length, 20);
    assert.equal(p1.total, 30);
    assert.equal(p1.page, 1);
    assert.equal(p1.hasMore, true);
    assert.ok(lastSelectSpec.includes('-code'));
    assert.ok(lastSelectSpec.includes('-passedCode'));
    assert.ok(lastSelectSpec.includes('-hints'));
    assert.ok(lastSelectSpec.includes('-explanation'));

    // Heavy fields must NOT be present; hasDryRunInput boolean must be accurate
    const first = p1.attempts[0];
    assert.equal(first.code, undefined);
    assert.equal(first.passedCode, undefined);
    assert.equal(first.hints, undefined);
    assert.equal(first.explanation, undefined);
    assert.equal(first.dryRunInput, undefined);
    assert.equal(first.hasDryRunInput, true);
    assert.equal(p1.attempts[1].hasDryRunInput, false);

    // Page 2 ("Load more") returns the remaining 10 attempts
    const p2Res = await fetch(`${baseUrl}/api/attempts?page=2&limit=20`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(p2Res.status, 200);
    const p2 = await p2Res.json();
    assert.equal(p2.attempts.length, 10);
    assert.equal(p2.hasMore, false);

    // Search MUST still find attempt #27 (older than page 1!) by note text
    const searchRes = await fetch(
      `${baseUrl}/api/attempts?search=negative%20prefix&page=1&limit=20`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    assert.equal(searchRes.status, 200);
    const searchBody = await searchRes.json();
    assert.equal(searchBody.total, 1);
    assert.equal(searchBody.attempts.length, 1);
    assert.equal(searchBody.attempts[0].problem.title, 'Ancient Kadane Challenge');
    assert.equal(searchBody.attempts[0].code, undefined);
  } finally {
    server.close();
    Attempt.find = origFind;
    Attempt.countDocuments = origCount;
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
});

test('Unused files deleted; routes lazy-loaded; parallel load ignores stale replies; Auto-fill updates Gemini quota', () => {
  // 1. Unused files removed
  assert.equal(
    fs.existsSync(path.join(ROOT_DIR, 'client/src/components/Navbar.jsx')),
    false,
    'Unused Navbar.jsx must be deleted'
  );
  assert.equal(
    fs.existsSync(path.join(ROOT_DIR, 'client/src/workers/codeRunner.worker.js')),
    false,
    'Unused codeRunner.worker.js must be deleted'
  );

  // 2. App.jsx lazy-loads heavy pages
  const appSrc = fs.readFileSync(path.join(ROOT_DIR, 'client/src/App.jsx'), 'utf8');
  assert.ok(appSrc.includes('Suspense') && appSrc.includes('lazy('));
  assert.ok(appSrc.includes("lazy(() => import('./pages/ProblemDetailPage.jsx'))"));
  assert.ok(appSrc.includes("lazy(() => import('./pages/StudyRoomPage.jsx'))"));

  // 3. ProblemDetailPage loads problem + attempt + quota in parallel, applies attempt
  //    after problem, and guards stale replies with loadSeqRef
  const detailSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'client/src/pages/ProblemDetailPage.jsx'),
    'utf8'
  );
  assert.ok(detailSrc.includes('Promise.all(['), 'Should load problem, attempt, and quota in parallel');
  assert.ok(detailSrc.includes('loadSeqRef'), 'Should guard against late replies on problem switch');
  assert.ok(detailSrc.includes('isStaleLoad()'), 'Should abort stale state writes');

  // 4. AddProblemPage + ProblemForm wire onQuotaUpdate after Auto-fill
  const addSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'client/src/pages/AddProblemPage.jsx'),
    'utf8'
  );
  const formSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'client/src/components/ProblemForm.jsx'),
    'utf8'
  );
  assert.ok(addSrc.includes('onQuotaUpdate={setGeminiQuota}'));
  assert.ok(formSrc.includes('onQuotaUpdate?.(data.quota)'));
});
