import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import app from '../server/src/app.js';
import Problem from '../server/src/models/Problem.js';
import Attempt from '../server/src/models/Attempt.js';
import ReviewItem from '../server/src/models/ReviewItem.js';
import DailyActivity from '../server/src/models/DailyActivity.js';
import User from '../server/src/models/User.js';
import {
  addDaysToDateKey,
  advanceReviewOnPassSafe,
  computeReviewOnPass,
  computeReviewOnStruggle,
  recordDailyActivitySafe,
  resolveLocalDateKey,
  scheduleReviewOnStruggleSafe,
} from '../server/src/utils/spacedRepetition.js';
import {
  computeDailyStreak,
  computeProgressBreakdown,
} from '../server/src/utils/progressStats.js';
import {
  estimateArgsSize,
  findSmallerFailingCase,
  isInputTooLargeForDryRun,
} from '../client/src/utils/dryRunSubmitHelper.js';
import {
  clearRevisionCodeDraft,
  readRevisionCodeDraft,
  saveRevisionCodeDraft,
} from '../client/src/utils/revisionDraftStorage.js';

const requireFromServer = createRequire(
  new URL('../server/package.json', import.meta.url)
);
const jwt = requireFromServer('jsonwebtoken');

test('Spaced repetition (fake clock): 1 -> 3 -> 7 -> done, early pass does not advance, failing restarts at 1 day', () => {
  const fakeClock = (iso) => new Date(iso);

  // Day 0 (2026-12-28): fail Submit -> Stage 0, due +1 day (2026-12-29)
  let review = computeReviewOnStruggle({
    todayDateKey: '2026-12-28',
    trigger: 'failed_submit',
    now: fakeClock('2026-12-28T10:00:00Z'),
  });
  assert.equal(review.stage, 0);
  assert.equal(review.status, 'active');
  assert.equal(review.dueDateKey, '2026-12-29');

  // Same day BEFORE due date -> passing must NOT advance stage
  const earlyPass = computeReviewOnPass(review, {
    todayDateKey: '2026-12-28',
    now: fakeClock('2026-12-28T18:00:00Z'),
  });
  assert.equal(earlyPass.changed, false);

  // Day 1 (2026-12-29, ON due date): passing moves Stage 0 -> Stage 1 (due +3 days = 2027-01-01)
  const pass1 = computeReviewOnPass(review, {
    todayDateKey: '2026-12-29',
    now: fakeClock('2026-12-29T09:00:00Z'),
  });
  assert.equal(pass1.changed, true);
  assert.equal(pass1.completed, false);
  assert.equal(pass1.nextStage, 1);
  assert.equal(pass1.nextIntervalDays, 3);
  assert.equal(pass1.update.dueDateKey, '2027-01-01');
  review = { ...review, ...pass1.update };

  // Day 3 (2026-12-31, BEFORE due date): passing must NOT advance
  const earlyPass2 = computeReviewOnPass(review, {
    todayDateKey: '2026-12-31',
    now: fakeClock('2026-12-31T12:00:00Z'),
  });
  assert.equal(earlyPass2.changed, false);

  // Day 5 (2027-01-02, AFTER due date): passing moves Stage 1 -> Stage 2 (due +7 days = 2027-01-09)
  const pass2 = computeReviewOnPass(review, {
    todayDateKey: '2027-01-02',
    now: fakeClock('2027-01-02T11:00:00Z'),
  });
  assert.equal(pass2.changed, true);
  assert.equal(pass2.completed, false);
  assert.equal(pass2.nextStage, 2);
  assert.equal(pass2.nextIntervalDays, 7);
  assert.equal(pass2.update.dueDateKey, '2027-01-09');
  review = { ...review, ...pass2.update };

  // Day 12 (2027-01-09, ON due date): passing Stage 2 marks status = 'done'
  const pass3 = computeReviewOnPass(review, {
    todayDateKey: '2027-01-09',
    now: fakeClock('2027-01-09T15:00:00Z'),
  });
  assert.equal(pass3.changed, true);
  assert.equal(pass3.completed, true);
  assert.equal(pass3.update.status, 'done');
  assert.ok(pass3.update.completedAt instanceof Date);
  review = { ...review, ...pass3.update };

  // Passing again after 'done' is a no-op
  const afterDone = computeReviewOnPass(review, {
    todayDateKey: '2027-01-15',
    now: fakeClock('2027-01-15T10:00:00Z'),
  });
  assert.equal(afterDone.changed, false);

  // Failing again (even after 'done' or at Stage 1/2) restarts at Stage 0 (+1 day)
  const restarted = computeReviewOnStruggle({
    todayDateKey: '2027-01-16',
    trigger: 'failed_submit',
    now: fakeClock('2027-01-16T10:00:00Z'),
  });
  assert.equal(restarted.stage, 0);
  assert.equal(restarted.status, 'active');
  assert.equal(restarted.dueDateKey, '2027-01-17');
  assert.equal(restarted.completedAt, null);

  // Local date resolution honors user's timezone (±1 day around UTC) and rejects far-future dates
  const fakeUtcNow = new Date('2026-12-28T20:00:00Z'); // 2026-12-29 in UTC+5:30!
  assert.equal(
    resolveLocalDateKey({ headers: { 'x-local-date': '2026-12-29' } }, fakeUtcNow),
    '2026-12-29'
  );
  assert.equal(
    resolveLocalDateKey({ headers: { 'x-local-date': '2030-01-01' } }, fakeUtcNow),
    '2026-12-28'
  );
  assert.equal(addDaysToDateKey('2026-12-31', 1), '2027-01-01');
});

test('Daily streak (fake clock) uses local dates, never invents past streaks, and Progress weak topics require >= 3 attempted', () => {
  // 1. Existing attempts WITHOUT DailyActivity -> streak MUST be 0 (never invented!)
  const noActivityStreak = computeDailyStreak([], '2026-12-28');
  assert.equal(noActivityStreak.current, 0);
  assert.equal(noActivityStreak.longest, 0);
  assert.equal(noActivityStreak.activeToday, false);

  // 2. Consecutive local calendar days build streak
  const streak3 = computeDailyStreak(
    ['2026-12-26', '2026-12-27', '2026-12-28'],
    '2026-12-28'
  );
  assert.equal(streak3.current, 3);
  assert.equal(streak3.longest, 3);
  assert.equal(streak3.activeToday, true);

  // 3. Next morning (2026-12-29) before first action -> grace window preserves current=3, activeToday=false
  const nextMorning = computeDailyStreak(
    ['2026-12-26', '2026-12-27', '2026-12-28'],
    '2026-12-29'
  );
  assert.equal(nextMorning.current, 3);
  assert.equal(nextMorning.activeToday, false);

  // 4. Missing full day (now 2026-12-30) -> current drops to 0, longest stays 3
  const missedDay = computeDailyStreak(
    ['2026-12-26', '2026-12-27', '2026-12-28'],
    '2026-12-30'
  );
  assert.equal(missedDay.current, 0);
  assert.equal(missedDay.longest, 3);

  // 5. Progress breakdown: deduplicates multiple attempts, skips warm-ups & study rooms,
  //    and weakTopics STRICTLY requires >= 3 attempted
  const attempts = [
    // 2 attempts on same Arrays/Easy problem (one failed, one passed) -> 1 solved / 1 attempted
    {
      status: 'failed',
      problem: { _id: 'p1', slug: 'p1', difficulty: 'Easy', concepts: ['Arrays', 'DP'], isEasierProblem: false },
    },
    {
      status: 'passed',
      problem: { _id: 'p1', slug: 'p1', difficulty: 'Easy', concepts: ['Arrays', 'DP'], isEasierProblem: false },
    },
    // 2 more failed DP problems -> DP has 1/3 solved (33%, >= 3 attempted -> WEAK TOPIC!)
    {
      status: 'failed',
      problem: { _id: 'p2', slug: 'p2', difficulty: 'Medium', concepts: ['DP'], isEasierProblem: false },
    },
    {
      status: 'failed',
      problem: { _id: 'p3', slug: 'p3', difficulty: 'Hard', concepts: ['DP', 'Graphs'], isEasierProblem: false },
    },
    // Graphs has only 2 attempted (0/2 = 0% solved, < 3 attempted -> MUST NOT be in weakTopics!)
    {
      status: 'failed',
      problem: { _id: 'p4', slug: 'p4', difficulty: 'Medium', concepts: ['Graphs'], isEasierProblem: false },
    },
    // Warm-up & study-room rows must be ignored
    {
      status: 'passed',
      problem: { _id: 'w1', slug: 'w1', difficulty: 'Easy', concepts: ['Graphs'], isEasierProblem: true },
    },
    {
      status: 'failed',
      studyRoomCode: 'room123',
      problem: { _id: 'p5', slug: 'p5', difficulty: 'Easy', concepts: ['Graphs'], isEasierProblem: false },
    },
  ];

  const stats = computeProgressBreakdown(attempts);
  assert.equal(stats.summary.totalAttempted, 4);
  assert.equal(stats.summary.totalSolved, 1);

  const easy = stats.byDifficulty.find((d) => d.difficulty === 'Easy');
  const med = stats.byDifficulty.find((d) => d.difficulty === 'Medium');
  const hard = stats.byDifficulty.find((d) => d.difficulty === 'Hard');
  assert.deepEqual({ s: easy.solved, a: easy.attempted }, { s: 1, a: 1 });
  assert.deepEqual({ s: med.solved, a: med.attempted }, { s: 0, a: 2 });
  assert.deepEqual({ s: hard.solved, a: hard.attempted }, { s: 0, a: 1 });

  // Only DP has >= 3 attempted and < 70% solve rate; Graphs (0/2) MUST be excluded
  assert.equal(stats.weakTopics.length, 1);
  assert.equal(stats.weakTopics[0].concept, 'DP');
  assert.equal(stats.weakTopics[0].attempted, 3);
  assert.equal(stats.weakTopics[0].solved, 1);
});

test('Dry run helper allows >120 items to be traced (relying on 500-step limit), skips only very large inputs, and picks smallest failing test', () => {
  const smallFail = {
    label: 'Example 2',
    passed: false,
    isLargeSeed: false,
    args: [[1, 2, 3, 4], 5],
    inputSizeEstimate: estimateArgsSize([[1, 2, 3, 4], 5]),
  };
  const medium250Fail = {
    label: 'Medium 250',
    passed: false,
    isLargeSeed: false,
    args: [Array.from({ length: 250 }, (_, i) => i), 10],
    inputSizeEstimate: 250,
  };
  const hugeSeedFail = {
    label: 'Max length',
    passed: false,
    isLargeSeed: true,
    args: null,
    inputSizeEstimate: 100000,
  };

  // Must NOT block 250 items up front (relies on 500-step trace limit)
  assert.equal(isInputTooLargeForDryRun(smallFail), false);
  assert.equal(isInputTooLargeForDryRun(medium250Fail), false);
  // Only very large inputs (>= 5,000 or huge seed without args) skip up front
  assert.equal(isInputTooLargeForDryRun(hugeSeedFail), true);

  // Smaller failing test lookup
  assert.equal(
    findSmallerFailingCase([hugeSeedFail, medium250Fail, smallFail], hugeSeedFail),
    smallFail
  );
  assert.equal(
    findSmallerFailingCase([hugeSeedFail, medium250Fail, smallFail], medium250Fail),
    smallFail
  );
  assert.equal(findSmallerFailingCase([hugeSeedFail], hugeSeedFail), null);
});

test('Revision mode creates at most ONE new attempt per revision (survives refresh without duplicates) and preserves old code', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'group4-revision-secret';

  const USER_ID = '507f1f77bcf86cd799439951';
  const PROB_ID = '507f1f77bcf86cd799439960';

  const problemDoc = {
    _id: PROB_ID,
    slug: 'two-sum-revise-test',
    source: 'sample',
    isEasierProblem: false,
    starterCode: 'function twoSum() {}',
    tests: [{ input: {}, expected: 1, isExample: false }],
    seedTests: [],
  };

  // Start with an existing old attempt in History
  const attemptsDb = [
    {
      _id: '507f1f77bcf86cd799439970',
      user: USER_ID,
      problem: PROB_ID,
      code: 'function twoSum() { /* old saved code */ }',
      passedCode: '',
      status: 'failed',
      isActive: true,
      revisionKey: null,
      notes: 'old note',
      hintsUsed: 0,
      markModified() {},
      async save() {
        return this;
      },
    },
  ];
  let idCounter = 71;

  const origProbFindOne = Problem.findOne;
  const origAttFindOne = Attempt.findOne;
  const origAttUpdateMany = Attempt.updateMany;
  const origAttCreate = Attempt.create;
  const origReviewFindOne = ReviewItem.findOne;
  const origReviewFindOneAndUpdate = ReviewItem.findOneAndUpdate;
  const origActivityFindOneAndUpdate = DailyActivity.findOneAndUpdate;

  Problem.findOne = async (f) => (f.slug === problemDoc.slug ? problemDoc : null);
  Attempt.findOne = (filter) => {
    const findMatch = () =>
      attemptsDb.find((a) => {
        if (String(a.user) !== String(filter.user)) return false;
        if (String(a.problem) !== String(filter.problem)) return false;
        if (filter.revisionKey !== undefined && a.revisionKey !== filter.revisionKey) {
          return false;
        }
        if (filter.isActive !== undefined && a.isActive !== filter.isActive) return false;
        return true;
      }) || null;
    return {
      sort: async () => findMatch(),
      then: (res, rej) => Promise.resolve(findMatch()).then(res, rej),
    };
  };
  Attempt.updateMany = async (filter, update) => {
    for (const a of attemptsDb) {
      if (
        String(a.user) === String(filter.user) &&
        String(a.problem) === String(filter.problem) &&
        a.isActive === filter.isActive
      ) {
        Object.assign(a, update.$set);
      }
    }
    return { acknowledged: true };
  };
  Attempt.create = async (doc) => {
    const rec = {
      _id: `507f1f77bcf86cd7994399${idCounter++}`,
      ...doc,
      markModified() {},
      async save() {
        return this;
      },
    };
    attemptsDb.push(rec);
    return rec;
  };
  ReviewItem.findOne = () => ({ lean: async () => null });
  ReviewItem.findOneAndUpdate = async () => null;
  DailyActivity.findOneAndUpdate = async () => ({ actionsCount: 1 });

  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const token = jwt.sign({ sub: USER_ID }, process.env.JWT_SECRET);

  try {
    // 1. First revision save -> archives old attempt (keeping old code!) and creates ONE revision attempt
    const r1 = await fetch(`${baseUrl}/api/attempts/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        problemSlug: problemDoc.slug,
        revisionKey: '2026-12-29:s0',
        code: 'function twoSum() { /* revision v1 */ }',
      }),
    });
    assert.equal(r1.status, 200);
    const b1 = await r1.json();
    assert.equal(attemptsDb.length, 2, 'Should have 1 archived old attempt + 1 new revision attempt');
    assert.equal(attemptsDb[0].isActive, false);
    assert.equal(attemptsDb[0].code, 'function twoSum() { /* old saved code */ }');
    assert.equal(b1.attempt.revisionKey, '2026-12-29:s0');

    // 2. Refresh & save again with SAME revisionKey -> updates same attempt, ZERO duplicates!
    const r2 = await fetch(`${baseUrl}/api/attempts/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        problemSlug: problemDoc.slug,
        revisionKey: '2026-12-29:s0',
        code: 'function twoSum() { /* revision v2 after refresh */ }',
        status: 'passed',
      }),
    });
    assert.equal(r2.status, 200);
    const b2 = await r2.json();
    assert.equal(attemptsDb.length, 2, 'Must NEVER create a duplicate attempt for the same revision');
    assert.equal(b2.attempt._id, b1.attempt._id);
    assert.equal(b2.attempt.code, 'function twoSum() { /* revision v2 after refresh */ }');

    // 3. Unsaved revision draft storage scopes cleanly per userId + slug + revisionKey
    const prevStorage = globalThis.localStorage;
    const store = new Map();
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    try {
      const pA = { userId: 'u1', slug: 'two-sum', revisionKey: '2026-12-29:s0' };
      const pB = { userId: 'u2', slug: 'two-sum', revisionKey: '2026-12-29:s0' };
      saveRevisionCodeDraft(pA, 'draft code A');
      assert.equal(readRevisionCodeDraft(pA), 'draft code A');
      assert.equal(readRevisionCodeDraft(pB), null);
      clearRevisionCodeDraft(pA);
      assert.equal(readRevisionCodeDraft(pA), null);
    } finally {
      globalThis.localStorage = prevStorage;
    }
  } finally {
    server.close();
    Problem.findOne = origProbFindOne;
    Attempt.findOne = origAttFindOne;
    Attempt.updateMany = origAttUpdateMany;
    Attempt.create = origAttCreate;
    ReviewItem.findOne = origReviewFindOne;
    ReviewItem.findOneAndUpdate = origReviewFindOneAndUpdate;
    DailyActivity.findOneAndUpdate = origActivityFindOneAndUpdate;
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
});

test('Fault tolerance: if ReviewItem or DailyActivity DB writes fail, Save, Submit, and Hints still succeed', async () => {
  // 1. Unit-level safe wrapper verification
  const failingReviewModel = {
    findOne: () => ({ lean: async () => { throw new Error('Review DB down'); } }),
    findOneAndUpdate: async () => { throw new Error('Review DB down'); },
  };
  const failingActivityModel = {
    findOneAndUpdate: async () => { throw new Error('Activity DB down'); },
  };

  assert.equal(
    await scheduleReviewOnStruggleSafe({
      userId: 'u1',
      problemId: 'p1',
      todayDateKey: '2026-12-28',
      ReviewModel: failingReviewModel,
    }),
    null
  );
  const advRes = await advanceReviewOnPassSafe({
    userId: 'u1',
    problemId: 'p1',
    todayDateKey: '2026-12-29',
    ReviewModel: failingReviewModel,
  });
  assert.equal(advRes.changed, false);
  assert.equal(
    await recordDailyActivitySafe({
      userId: 'u1',
      dateKey: '2026-12-28',
      ActivityModel: failingActivityModel,
    }),
    null
  );

  // 2. End-to-end HTTP check: POST /api/attempts/save (failed Submit) and POST /api/hints
  //    both still return HTTP 200 even when ReviewItem + DailyActivity throw!
  const prevSecret = process.env.JWT_SECRET;
  const prevGroq = process.env.GROQ_API_KEY;
  const prevFetch = globalThis.fetch;
  process.env.JWT_SECRET = 'group4-fault-tolerance-secret';
  process.env.GROQ_API_KEY = 'gsk_test_fault_tolerance';

  const USER_ID = '507f1f77bcf86cd799439981';
  const PROB_ID = '507f1f77bcf86cd799439982';
  const problemDoc = {
    _id: PROB_ID,
    slug: 'fault-tolerant-prob',
    title: 'Fault Tolerant Prob',
    statement: 'Return sum.',
    source: 'sample',
    isEasierProblem: false,
    starterCode: 'function solve() {}',
    tests: [{ input: {}, expected: 1, isExample: false }],
    seedTests: [],
    constraints: [],
  };
  let savedAttempt = null;

  const origProbFindOne = Problem.findOne;
  const origAttFindOne = Attempt.findOne;
  const origAttCreate = Attempt.create;
  const origReviewUpdate = ReviewItem.findOneAndUpdate;
  const origReviewFindOne = ReviewItem.findOne;
  const origActUpdate = DailyActivity.findOneAndUpdate;
  const origUserFindById = User.findById;
  const origUserUpdate = User.findOneAndUpdate;

  Problem.findOne = (f) => ({
    select() { return this; },
    lean: async () => (f.slug === problemDoc.slug ? problemDoc : null),
    then: (res, rej) =>
      Promise.resolve(f.slug === problemDoc.slug ? problemDoc : null).then(res, rej),
  });
  Attempt.findOne = () => ({
    sort: async () => savedAttempt,
    then: (res, rej) => Promise.resolve(savedAttempt).then(res, rej),
  });
  Attempt.create = async (doc) => {
    savedAttempt = {
      _id: '507f1f77bcf86cd799439983',
      ...doc,
      markModified() {},
      async save() { return this; },
    };
    return savedAttempt;
  };
  ReviewItem.findOneAndUpdate = async () => {
    throw new Error('Simulated ReviewItem outage');
  };
  ReviewItem.findOne = () => ({
    lean: async () => {
      throw new Error('Simulated ReviewItem outage');
    },
  });
  DailyActivity.findOneAndUpdate = async () => {
    throw new Error('Simulated DailyActivity outage');
  };
  const fakeUserRec = { _id: USER_ID, aiHelpUsageDate: '', aiHelpUsageCount: 0 };
  User.findById = () => ({
    select() { return this; },
    lean: async () => ({ ...fakeUserRec }),
  });
  User.findOneAndUpdate = (_f, u = {}) => ({
    select() { return this; },
    lean: async () => {
      if (u.$set) Object.assign(fakeUserRec, u.$set);
      if (u.$inc?.aiHelpUsageCount) fakeUserRec.aiHelpUsageCount += u.$inc.aiHelpUsageCount;
      return { ...fakeUserRec };
    },
  });

  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const token = jwt.sign({ sub: USER_ID }, process.env.JWT_SECRET);

  try {
    // Failed Submit save must still return 200
    const saveRes = await fetch(`${baseUrl}/api/attempts/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        problemSlug: problemDoc.slug,
        code: 'function solve() { return 0; }',
        status: 'failed',
        passedTests: 0,
        totalTests: 5,
      }),
    });
    assert.equal(saveRes.status, 200);
    const saveBody = await saveRes.json();
    assert.equal(saveBody.attempt.status, 'failed');

    // Hint request must still return 200 (stubbing Groq fetch)
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('groq.com')) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content:
                    'Notice that your function always returns a constant instead of checking the input values. What changes when you inspect each element?',
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return prevFetch(url, init);
    };

    const hintRes = await fetch(`${baseUrl}/api/hints`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        problemSlug: problemDoc.slug,
        level: 1,
        userCode: 'function solve() { return 0; }',
      }),
    });
    assert.equal(hintRes.status, 200);
    const hintBody = await hintRes.json();
    assert.equal(hintBody.hintsUsed, 1);
    assert.ok(hintBody.hint.text.length > 10);
  } finally {
    globalThis.fetch = prevFetch;
    server.close();
    Problem.findOne = origProbFindOne;
    Attempt.findOne = origAttFindOne;
    Attempt.create = origAttCreate;
    ReviewItem.findOneAndUpdate = origReviewUpdate;
    ReviewItem.findOne = origReviewFindOne;
    DailyActivity.findOneAndUpdate = origActUpdate;
    User.findById = origUserFindById;
    User.findOneAndUpdate = origUserUpdate;
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
    if (prevGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevGroq;
  }
});
