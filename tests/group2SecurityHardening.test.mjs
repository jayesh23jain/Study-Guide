import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import app from '../server/src/app.js';
import {
  attachStudySocket,
  clearActiveRoomsForTests,
} from '../server/src/realtime/studySocket.js';
import {
  attemptWriteRateLimiter,
  geminiRateLimiter,
  problemWriteRateLimiter,
  roomRateLimiter,
} from '../server/src/middleware/rateLimit.js';
import User from '../server/src/models/User.js';
import Problem from '../server/src/models/Problem.js';
import StudyRoom from '../server/src/models/StudyRoom.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const requireFromServer = createRequire(
  new URL('../server/package.json', import.meta.url)
);
const requireFromClient = createRequire(
  new URL('../client/package.json', import.meta.url)
);
const jwt = requireFromServer('jsonwebtoken');
const { io: createClient } = requireFromClient('socket.io-client');
const Y = await import('../server/node_modules/yjs/dist/yjs.mjs');

test('Security headers protect main app without unsafe-eval, and isolate /sandbox.html policy', async () => {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // Main app / API headers
    const apiRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(apiRes.status, 200);
    assert.equal(apiRes.headers.get('x-powered-by'), null);
    assert.equal(apiRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(apiRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(
      apiRes.headers.get('referrer-policy'),
      'strict-origin-when-cross-origin'
    );
    assert.equal(apiRes.headers.get('cross-origin-opener-policy'), 'same-origin');

    const mainCsp = apiRes.headers.get('content-security-policy') || '';
    assert.ok(mainCsp.includes("default-src 'self'"), 'Main CSP should set default-src self');
    assert.ok(
      !mainCsp.includes('unsafe-eval'),
      `Main app CSP must NEVER include unsafe-eval; got: ${mainCsp}`
    );
    assert.ok(
      !mainCsp.includes('jsdelivr'),
      `Main app CSP should not allow cdn.jsdelivr.net now that Monaco is self-hosted; got: ${mainCsp}`
    );
    assert.ok(mainCsp.includes("frame-src 'self'"), 'Main CSP should allow framing /sandbox.html');
    assert.ok(mainCsp.includes("frame-ancestors 'none'"), 'Main CSP should block framing');

    // /sandbox.html headers (even when static client isn't served, middleware runs on path)
    const sbRes = await fetch(`${baseUrl}/sandbox.html`);
    assert.equal(sbRes.headers.get('x-frame-options'), 'SAMEORIGIN');
    const sbCsp = sbRes.headers.get('content-security-policy') || '';
    assert.ok(sbCsp.includes("connect-src 'none'"), 'Sandbox CSP must block all network');
    assert.ok(sbCsp.includes('worker-src blob:'), 'Sandbox CSP must allow Blob Workers');
    assert.ok(sbCsp.includes("frame-ancestors 'self'"), 'Sandbox CSP must allow self framing');

    // Static architecture invariants: opaque origin (no allow-same-origin),
    // dryRun.worker.js never executes user code, and no unsandboxed fallback.
    const bridgeSrc = fs.readFileSync(
      path.join(ROOT_DIR, 'client/src/utils/sandboxBridge.js'),
      'utf8'
    );
    assert.ok(
      bridgeSrc.includes("setAttribute('sandbox', 'allow-scripts')"),
      'Sandbox iframe must set sandbox="allow-scripts"'
    );
    assert.ok(
      !bridgeSrc.includes('allow-same-origin') ||
        bridgeSrc.includes('NEVER allow-same-origin') ||
        bridgeSrc.includes('NO `allow-same-origin`'),
      'Sandbox iframe must never enable allow-same-origin'
    );
    assert.ok(
      !bridgeSrc.includes("'allow-scripts allow-same-origin'"),
      'Sandbox iframe must never combine allow-scripts with allow-same-origin'
    );

    const dryRunWorkerSrc = fs.readFileSync(
      path.join(ROOT_DIR, 'client/src/workers/dryRun.worker.js'),
      'utf8'
    );
    const dryRunCodeOnly = dryRunWorkerSrc
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    assert.ok(
      !/\bnew\s+Function\s*\(/.test(dryRunCodeOnly),
      'dryRun.worker.js must only instrument code, never execute user code'
    );
  } finally {
    server.close();
  }
});

test('CORS blocks untrusted origins and honors NODE_ENV / CLIENT_ORIGIN', async () => {
  const prevOrigin = process.env.CLIENT_ORIGIN;
  const prevEnv = process.env.NODE_ENV;

  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    delete process.env.CLIENT_ORIGIN;
    process.env.NODE_ENV = 'development';

    // Untrusted origin must NOT be reflected
    const evilRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(evilRes.headers.get('access-control-allow-origin'), null);

    // Vite dev server origin is allowed in development
    const devRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    assert.equal(
      devRes.headers.get('access-control-allow-origin'),
      'http://localhost:5173'
    );

    // In production with no CLIENT_ORIGIN, cross-origin dev origin is blocked too
    process.env.NODE_ENV = 'production';
    const prodDevRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    assert.equal(prodDevRes.headers.get('access-control-allow-origin'), null);

    // Configured CLIENT_ORIGIN allows exact match only
    process.env.CLIENT_ORIGIN = 'https://study.example.com';
    const allowedProd = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://study.example.com' },
    });
    assert.equal(
      allowedProd.headers.get('access-control-allow-origin'),
      'https://study.example.com'
    );
    const blockedProd = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(blockedProd.headers.get('access-control-allow-origin'), null);
  } finally {
    server.close();
    if (prevOrigin === undefined) delete process.env.CLIENT_ORIGIN;
    else process.env.CLIENT_ORIGIN = prevOrigin;
    if (prevEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv;
  }
});

test('Body limits reject >256KB on normal routes while allowing multi-MB image/PDF upload and generated tests', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'group2-limits-secret';
  attemptWriteRateLimiter._resetForTests();
  problemWriteRateLimiter._resetForTests();
  geminiRateLimiter._resetForTests();
  roomRateLimiter._resetForTests();

  const USER_ID = '507f1f77bcf86cd799439701';
  const origProbFindOne = Problem.findOne;
  Problem.findOne = async () => null;

  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const token = jwt.sign({ sub: USER_ID }, process.env.JWT_SECRET);

  try {
    // 1. > 256KB body on /api/attempts/save -> 413 Payload Too Large
    const hugeAttempt = await fetch(`${baseUrl}/api/attempts/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        problemSlug: 'two-sum',
        code: 'x'.repeat(300 * 1024),
      }),
    });
    assert.equal(hugeAttempt.status, 413);

    // 2. 120KB code (under 256KB HTTP limit, over 100KB field cap) -> 400
    const overFieldCap = await fetch(`${baseUrl}/api/attempts/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        problemSlug: 'two-sum',
        code: 'a'.repeat(110 * 1024),
      }),
    });
    assert.equal(overFieldCap.status, 400);
    const overFieldBody = await overFieldCap.json();
    assert.match(overFieldBody.error, /100,000/);

    // 3. Oversized problem title (>200 chars) -> 400
    const longTitle = await fetch(`${baseUrl}/api/problems`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        title: 'T'.repeat(250),
        statement: 'Valid statement',
      }),
    });
    assert.equal(longTitle.status, 400);

    // 4. 600KB upload payload on /api/ai/extract-problem passes body parser (NOT 413!)
    //    (Using an unsupported mimeType so controller returns 400 immediately without calling Gemini.)
    const uploadRes = await fetch(`${baseUrl}/api/ai/extract-problem`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        rawText: '',
        fileBase64: 'A'.repeat(600 * 1024),
        mimeType: 'application/octet-stream',
      }),
    });
    assert.notEqual(
      uploadRes.status,
      413,
      'Image/PDF upload route must accept payloads above 256KB'
    );
    assert.equal(uploadRes.status, 400);

    // 5. 500KB payload on /api/problems/:slug/generated-tests passes body parser (NOT 413!)
    const genRes = await fetch(`${baseUrl}/api/problems/missing-slug/generated-tests`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        referenceSolution: 'b'.repeat(400 * 1024),
      }),
    });
    assert.notEqual(
      genRes.status,
      413,
      'generated-tests route must accept payloads up to 1MB'
    );
    assert.equal(genRes.status, 404);
  } finally {
    server.close();
    Problem.findOne = origProbFindOne;
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
});

test('Socket.IO allows 300+ rapid yjs:updates, rejects oversized/flood updates with room:resync-needed (never silent drop)', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'group2-socket-limits-secret';

  const HOST_ID = '507f1f77bcf86cd799439801';
  const GUEST_ID = '507f1f77bcf86cd799439802';
  const PROB_ID = '507f1f77bcf86cd799439810';
  const ROOM_CODE = 'room-group2-yjs-limits';

  const usersById = new Map([
    [HOST_ID, { _id: HOST_ID, name: 'Host', email: 'h@example.com' }],
    [GUEST_ID, { _id: GUEST_ID, name: 'Guest', email: 'g@example.com' }],
  ]);
  const roomRecord = {
    _id: '507f1f77bcf86cd799439820',
    roomCode: ROOM_CODE,
    problem: { _id: PROB_ID, starterCode: '' },
    host: usersById.get(HOST_ID),
    guest: usersById.get(GUEST_ID),
    revokedUsers: [],
    yjsState: null,
    codeText: '',
    notepadText: '',
  };

  const origUserFindById = User.findById;
  const origRoomFindOne = StudyRoom.findOne;
  const origRoomFindOneAndUpdate = StudyRoom.findOneAndUpdate;

  User.findById = (id) => ({
    select() { return this; },
    lean: async () => usersById.get(String(id)) || null,
  });
  StudyRoom.findOne = (filter) => {
    const q = {
      populate() { return q; },
      then(res) {
        return res(filter.roomCode === ROOM_CODE ? roomRecord : null);
      },
    };
    return q;
  };
  StudyRoom.findOneAndUpdate = () => ({
    populate() { return this; },
    lean: async () => roomRecord,
  });

  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const io = attachStudySocket(server);

  const hostToken = jwt.sign({ sub: HOST_ID }, process.env.JWT_SECRET);
  const guestToken = jwt.sign({ sub: GUEST_ID }, process.env.JWT_SECRET);

  const hostSock = createClient(baseUrl, { auth: { token: hostToken }, reconnection: false });
  const guestSock = createClient(baseUrl, { auth: { token: guestToken }, reconnection: false });

  const hostDoc = new Y.Doc();
  const guestDoc = new Y.Doc();

  try {
    await Promise.all([
      new Promise((r) => hostSock.once('connect', r)),
      new Promise((r) => guestSock.once('connect', r)),
    ]);

    const joinAndSync = (sock, doc) =>
      new Promise((resolve) => {
        sock.once('room:sync', (payload) => {
          if (payload.update && payload.update.byteLength > 0) {
            Y.applyUpdate(doc, new Uint8Array(payload.update), 'remote');
          }
          resolve(payload);
        });
        sock.emit('room:join', {
          roomCode: ROOM_CODE,
          stateVector: Array.from(Y.encodeStateVector(doc)),
        });
      });

    guestSock.on('yjs:update', ({ update }) => {
      if (update) Y.applyUpdate(guestDoc, new Uint8Array(update), 'remote');
    });
    hostSock.on('yjs:update', ({ update }) => {
      if (update) Y.applyUpdate(hostDoc, new Uint8Array(update), 'remote');
    });

    await joinAndSync(hostSock, hostDoc);
    await joinAndSync(guestSock, guestDoc);

    const resyncEvents = [];
    hostSock.on('room:resync-needed', (ev) => resyncEvents.push(ev));

    // 1. Send 305 real incremental Yjs updates -> MUST ALL SUCCEED (limit >= 300 / 5s)
    const hostText = hostDoc.getText('code');
    hostDoc.on('update', (upd, origin) => {
      if (origin === 'remote') return;
      hostSock.emit('yjs:update', { roomCode: ROOM_CODE, update: upd });
    });

    for (let i = 0; i < 305; i++) {
      hostText.insert(hostText.length, 'a');
    }

    // Wait for guest to receive all 305 chars
    const deadline = Date.now() + 4000;
    while (guestDoc.getText('code').toString().length < 305 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }

    assert.equal(
      guestDoc.getText('code').toString().length,
      305,
      '305 rapid Yjs updates within 5s must all sync cleanly'
    );
    assert.equal(resyncEvents.length, 0, 'No rejection expected under 350/5s');

    // 2. Oversized single update (> 64KB) -> MUST emit room:resync-needed (never silently dropped)
    const oversizedP = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Expected room:resync-needed for oversized update')), 3000);
      hostSock.once('room:resync-needed', (payload) => {
        clearTimeout(t);
        resolve(payload);
      });
    });
    hostSock.emit('yjs:update', {
      roomCode: ROOM_CODE,
      update: Buffer.alloc(70 * 1024, 1),
    });
    const oversizedEv = await oversizedP;
    assert.equal(oversizedEv.code, 'YJS_UPDATE_TOO_LARGE');
    assert.ok(oversizedEv.reason.includes('64 KB'));

    // 3. Push past 350/5s burst limit -> MUST emit YJS_RATE_LIMITED with retryAfterMs
    const rateLimitP = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Expected room:resync-needed for rate limit')), 3000);
      const handler = (payload) => {
        if (payload.code === 'YJS_RATE_LIMITED') {
          clearTimeout(t);
          hostSock.off('room:resync-needed', handler);
          resolve(payload);
        }
      };
      hostSock.on('room:resync-needed', handler);
    });

    for (let i = 0; i < 60; i++) {
      hostText.insert(hostText.length, 'b');
    }

    const rlEv = await rateLimitP;
    assert.equal(rlEv.code, 'YJS_RATE_LIMITED');
    assert.ok(rlEv.retryAfterMs > 0);
  } finally {
    hostSock.disconnect();
    guestSock.disconnect();
    clearActiveRoomsForTests();
    io.close();
    server.close();
    User.findById = origUserFindById;
    StudyRoom.findOne = origRoomFindOne;
    StudyRoom.findOneAndUpdate = origRoomFindOneAndUpdate;
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
});
