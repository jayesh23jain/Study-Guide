import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import app from '../server/src/app.js';
import {
  attachStudySocket,
  clearActiveRoomsForTests,
} from '../server/src/realtime/studySocket.js';
import { callGroqChat } from '../server/src/services/groqClient.js';
import { callGeminiJson } from '../server/src/services/aiClient.js';
import User from '../server/src/models/User.js';
import Problem from '../server/src/models/Problem.js';
import Attempt from '../server/src/models/Attempt.js';
import StudyRoom from '../server/src/models/StudyRoom.js';
import {
  DEFAULT_PARTNER_COLOR,
  buildRemoteCursorCss,
  isValidClientId,
  sanitizeCursorColor,
} from '../client/src/utils/cursorCss.js';
import {
  authFetch,
  getStoredToken,
  registerSessionExpiredHandler,
  setStoredToken,
} from '../client/src/utils/authFetch.js';

const requireFromServer = createRequire(
  new URL('../server/package.json', import.meta.url)
);
const requireFromClient = createRequire(
  new URL('../client/package.json', import.meta.url)
);
const jwt = requireFromServer('jsonwebtoken');
const { io: createClient } = requireFromClient('socket.io-client');
const Y = await import('../server/node_modules/yjs/dist/yjs.mjs');

test('Upstream Groq and Gemini invalid-key errors return 502 (never 401) and authFetch never logs user out', async () => {
  const prevGroq = process.env.GROQ_API_KEY;
  const prevGem = process.env.GEMINI_API_KEY;
  const prevFetch = globalThis.fetch;
  const prevStorage = globalThis.localStorage;

  process.env.GROQ_API_KEY = 'gsk_bad_key';
  process.env.GEMINI_API_KEY = 'bad_gemini_key';

  try {
    // 1. Groq upstream 401 -> 502 GROQ_AUTH_ERROR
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
              error: { code: 'invalid_api_key', message: 'Invalid API Key' },
            }),
          }),
        }),
      (err) => {
        assert.equal(err.status, 502);
        assert.equal(err.code, 'GROQ_AUTH_ERROR');
        return true;
      }
    );

    // 2. Gemini upstream 401 -> 502 INVALID_API_KEY
    globalThis.fetch = async () => ({
      ok: false,
      status: 401,
      headers: new Headers(),
      json: async () => ({
        error: { status: 'UNAUTHENTICATED', message: 'API key not valid.' },
      }),
    });
    await assert.rejects(
      () =>
        callGeminiJson({
          systemPrompt: 'sys',
          userPrompt: 'usr',
          retryDelaysMs: [0],
        }),
      (err) => {
        assert.equal(err.status, 502);
        assert.equal(err.code, 'INVALID_API_KEY');
        return true;
      }
    );

    // 3. authFetch keeps JWT intact on upstream 502/AI error codes, but logs out on TOKEN_EXPIRED 401
    const store = new Map();
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    let expiredEvents = 0;
    registerSessionExpiredHandler(() => {
      expiredEvents += 1;
    });
    setStoredToken('my-valid-user-jwt');

    // Upstream 502 GROQ_AUTH_ERROR -> must NOT log user out
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({ error: 'Invalid Groq key', code: 'GROQ_AUTH_ERROR' }),
        { status: 502, headers: { 'Content-Type': 'application/json' } }
      );
    await authFetch('/api/hints', { method: 'POST' });
    assert.equal(expiredEvents, 0);
    assert.equal(getStoredToken(), 'my-valid-user-jwt');

    // Defense-in-depth: even a 401 with INVALID_API_KEY must NOT log user out
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({ error: 'Invalid Gemini key', code: 'INVALID_API_KEY' }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      );
    await authFetch('/api/ai/stage1-signature', { method: 'POST' });
    assert.equal(expiredEvents, 0);
    assert.equal(getStoredToken(), 'my-valid-user-jwt');

    // Real user session expiry 401 TOKEN_EXPIRED -> DOES log user out
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({ error: 'Session expired', code: 'TOKEN_EXPIRED' }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      );
    await authFetch('/api/attempts', { method: 'GET' });
    assert.equal(expiredEvents, 1);
    assert.equal(getStoredToken(), '');
  } finally {
    globalThis.fetch = prevFetch;
    globalThis.localStorage = prevStorage;
    if (prevGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevGroq;
    if (prevGem === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGem;
  }
});

test('Partner cursor color and clientID validation blocks CSS injection', () => {
  assert.equal(sanitizeCursorColor('#ff6b6b'), '#ff6b6b');
  assert.equal(sanitizeCursorColor('#4FC1FF'), '#4FC1FF');
  assert.equal(
    sanitizeCursorColor('red; } body { display: none; } /*'),
    DEFAULT_PARTNER_COLOR
  );
  assert.equal(sanitizeCursorColor('#fff'), DEFAULT_PARTNER_COLOR);
  assert.equal(sanitizeCursorColor('url(https://evil.example)'), DEFAULT_PARTNER_COLOR);

  assert.equal(isValidClientId(0), true);
  assert.equal(isValidClientId(42), true);
  assert.equal(isValidClientId(-1), false);
  assert.equal(isValidClientId(1.5), false);
  assert.equal(isValidClientId('1} body{display:none'), false);

  const states = new Map([
    [1, { user: { name: 'Local', color: '#ff6b6b' } }],
    [2, { user: { name: 'Good', color: '#4fc1ff' } }],
    [3, { user: { name: 'EvilColor', color: 'red; } body { display:none } /*' } }],
    ['99} body{display:none', { user: { name: 'EvilId', color: '#112233' } }],
  ]);

  const css = buildRemoteCursorCss(states, 1);
  assert.ok(css.includes('.yRemoteSelection-2'));
  assert.ok(css.includes('.yRemoteSelection-3'));
  assert.ok(!css.includes('body { display:none }'));
  assert.ok(!css.includes('99}'));
});

test('POST /api/attempts/save ignores client-supplied hintsUsed (never 500s or unlocks easier offer)', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'group1-attempt-test-secret';

  const USER_ID = '507f1f77bcf86cd799439501';
  const PROB_ID = '507f1f77bcf86cd799439510';

  const problemDoc = {
    _id: PROB_ID,
    slug: 'two-sum-hints-guard',
    source: 'sample',
    isEasierProblem: false,
    starterCode: 'function twoSum() {}',
    tests: [{ input: {}, expected: 1, isExample: false }],
    seedTests: [],
  };
  let savedAttempt = null;

  const origProbFindOne = Problem.findOne;
  const origAttFindOne = Attempt.findOne;
  const origAttCreate = Attempt.create;

  Problem.findOne = async (f) => (f.slug === problemDoc.slug ? problemDoc : null);
  Attempt.findOne = () => ({
    sort: async () => savedAttempt,
    then: (res, rej) => Promise.resolve(savedAttempt).then(res, rej),
  });
  Attempt.create = async (doc) => {
    savedAttempt = {
      _id: '507f1f77bcf86cd799439520',
      ...doc,
      markModified() {},
      async save() {
        return this;
      },
    };
    return savedAttempt;
  };

  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const token = jwt.sign({ sub: USER_ID }, process.env.JWT_SECRET);

  try {
    // 1. Create attempt while sending forged hintsUsed: 999 -> must succeed with hintsUsed: 0
    const r1 = await fetch(`${baseUrl}/api/attempts/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        problemSlug: problemDoc.slug,
        code: 'function twoSum() { return []; }',
        hintsUsed: 999,
        easierOfferUnlocked: true,
      }),
    });
    assert.equal(r1.status, 200);
    const b1 = await r1.json();
    assert.equal(b1.attempt.hintsUsed, 0);
    assert.equal(b1.attempt.easierOfferUnlocked, false);

    // 2. Simulate server having recorded 1 real hint, then client sends hintsUsed: 3
    savedAttempt.hintsUsed = 1;
    const r2 = await fetch(`${baseUrl}/api/attempts/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        problemSlug: problemDoc.slug,
        code: 'function twoSum() { return [0,1]; }',
        hintsUsed: 3,
        easierOfferUnlocked: true,
      }),
    });
    assert.equal(r2.status, 200);
    const b2 = await r2.json();
    assert.equal(b2.attempt.hintsUsed, 1, 'Client must never overwrite server hintsUsed');
    assert.equal(b2.attempt.easierOfferUnlocked, false);
  } finally {
    server.close();
    Problem.findOne = origProbFindOne;
    Attempt.findOne = origAttFindOne;
    Attempt.create = origAttCreate;
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
});

test('DELETE /api/problems/:slug closes live StudyRoom sockets and deletes linked StudyRoom docs', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'group1-delete-room-secret';

  const HOST_ID = '507f1f77bcf86cd799439601';
  const GUEST_ID = '507f1f77bcf86cd799439602';
  const PROB_ID = '507f1f77bcf86cd799439610';
  const ROOM_CODE = 'room-closed-on-prob-delete';

  const usersById = new Map([
    [HOST_ID, { _id: HOST_ID, name: 'Host', email: 'h@example.com' }],
    [GUEST_ID, { _id: GUEST_ID, name: 'Guest', email: 'g@example.com' }],
  ]);
  const userProblem = {
    _id: PROB_ID,
    slug: 'private-delete-test',
    title: 'Private Delete Test',
    source: 'user',
    owner: HOST_ID,
    isEasierProblem: false,
    easierProblem: null,
    starterCode: 'function f() {}\n',
  };
  let roomsStore = [
    {
      _id: '507f1f77bcf86cd799439620',
      roomCode: ROOM_CODE,
      problem: PROB_ID,
      host: HOST_ID,
      guest: GUEST_ID,
      revokedUsers: [],
      yjsState: null,
      codeText: 'function f() {}\n',
      notepadText: '',
    },
  ];

  const origUserFindById = User.findById;
  const origProbFindOne = Problem.findOne;
  const origProbDeleteOne = Problem.deleteOne;
  const origAttDeleteMany = Attempt.deleteMany;
  const origRoomFind = StudyRoom.find;
  const origRoomFindOne = StudyRoom.findOne;
  const origRoomDeleteMany = StudyRoom.deleteMany;

  User.findById = (id) => ({
    select() { return this; },
    lean: async () => usersById.get(String(id)) || null,
  });
  Problem.findOne = async (f) => (f.slug === userProblem.slug ? userProblem : null);
  Problem.deleteOne = async () => ({ deletedCount: 1 });
  Attempt.deleteMany = async () => ({ deletedCount: 0 });
  StudyRoom.find = (filter) => ({
    select() { return this; },
    lean: async () => {
      const ids = (filter?.problem?.$in || []).map(String);
      return roomsStore.filter((r) => ids.includes(String(r.problem)));
    },
  });
  StudyRoom.findOne = (filter) => {
    const q = {
      populate() { return q; },
      then(res) {
        const rec = roomsStore.find((r) => r.roomCode === filter.roomCode);
        if (!rec) return res(null);
        return res({
          ...rec,
          problem: userProblem,
          host: usersById.get(HOST_ID),
          guest: usersById.get(GUEST_ID),
        });
      },
    };
    return q;
  };
  StudyRoom.deleteMany = async (filter) => {
    const ids = (filter?.problem?.$in || []).map(String);
    const before = roomsStore.length;
    roomsStore = roomsStore.filter((r) => !ids.includes(String(r.problem)));
    return { deletedCount: before - roomsStore.length };
  };

  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const io = attachStudySocket(server);
  const hostToken = jwt.sign({ sub: HOST_ID }, process.env.JWT_SECRET);
  const guestToken = jwt.sign({ sub: GUEST_ID }, process.env.JWT_SECRET);

  const guestSock = createClient(baseUrl, { auth: { token: guestToken }, reconnection: false });
  try {
    await new Promise((r) => guestSock.once('connect', r));
    const syncP = new Promise((r) => guestSock.once('room:sync', r));
    guestSock.emit('room:join', {
      roomCode: ROOM_CODE,
      stateVector: Array.from(Y.encodeStateVector(new Y.Doc())),
    });
    await syncP;

    const deletedEventP = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Timed out waiting for room:deleted')), 3000);
      guestSock.once('room:deleted', (payload) => {
        clearTimeout(t);
        resolve(payload);
      });
    });

    const delRes = await fetch(`${baseUrl}/api/problems/${userProblem.slug}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${hostToken}` },
    });
    assert.equal(delRes.status, 200);
    const delBody = await delRes.json();
    assert.equal(delBody.deleted, true);
    assert.equal(delBody.deletedRooms, 1);

    const closedPayload = await deletedEventP;
    assert.equal(closedPayload.roomCode, ROOM_CODE);
    assert.ok(closedPayload.reason.includes('deleted the problem'));
    assert.equal(roomsStore.length, 0, 'Linked StudyRoom must be deleted from DB');
  } finally {
    guestSock.disconnect();
    clearActiveRoomsForTests();
    io.close();
    server.close();
    User.findById = origUserFindById;
    Problem.findOne = origProbFindOne;
    Problem.deleteOne = origProbDeleteOne;
    Attempt.deleteMany = origAttDeleteMany;
    StudyRoom.find = origRoomFind;
    StudyRoom.findOne = origRoomFindOne;
    StudyRoom.deleteMany = origRoomDeleteMany;
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
});

test('GET /api/health never exposes raw internal MongoDB error details', async () => {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'degraded');
    assert.equal(body.database, 'disconnected');
    assert.equal(body.databaseError, 'Database unavailable');
    assert.ok(!String(body.databaseError).includes('mongodb'));
    assert.ok(!String(body.databaseError).includes('MONGO_URI'));
  } finally {
    server.close();
  }
});
