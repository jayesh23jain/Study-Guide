import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import app from '../server/src/app.js';
import { getRtcConfig } from '../server/src/utils/rtcConfig.js';
import {
  attachStudySocket,
  clearActiveRoomsForTests,
  CHAT_RATE_MAX,
  MAX_CHAT_TEXT_LEN,
  SIGNAL_RATE_MAX,
} from '../server/src/realtime/studySocket.js';
import User from '../server/src/models/User.js';
import Problem from '../server/src/models/Problem.js';
import StudyRoom from '../server/src/models/StudyRoom.js';
import Attempt from '../server/src/models/Attempt.js';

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

function waitForEvent(socket, event, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timed out waiting for "${event}"`)),
      timeoutMs
    );
    socket.once(event, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

function emitWithAck(socket, event, payload, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timed out waiting for ack on "${event}"`)),
      timeoutMs
    );
    socket.emit(event, payload, (ack) => {
      clearTimeout(timer);
      resolve(ack);
    });
  });
}

test('Permissions-Policy & CSP allow camera/mic ONLY on main app shell and stay locked on all sandboxes', async () => {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // Main app route (SPA shell) allows self camera & mic, keeps strict CSP without unsafe-eval
    const pageRes = await fetch(`${baseUrl}/study/sample-room`);
    const pagePolicy = pageRes.headers.get('permissions-policy') || '';
    assert.equal(
      pagePolicy,
      'camera=(self), microphone=(self), geolocation=()'
    );
    const pageCsp = pageRes.headers.get('content-security-policy') || '';
    assert.ok(pageCsp.includes("media-src 'self' blob:"));
    assert.ok(!pageCsp.includes('unsafe-eval'));

    // API route stays locked down
    const apiRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(
      apiRes.headers.get('permissions-policy'),
      'camera=(), microphone=(), geolocation=()'
    );

    // All 6 code-execution sandboxes stay strictly camera=(), microphone=(), connect-src 'none'
    const sandboxPaths = [
      '/sandbox.html',
      '/cpp-compile-sandbox.html',
      '/cpp-exec-sandbox.html',
      '/java-compile-sandbox.html',
      '/java-exec-sandbox.html',
      '/python-exec-sandbox.html',
    ];
    for (const p of sandboxPaths) {
      const res = await fetch(`${baseUrl}${p}`);
      assert.equal(
        res.headers.get('permissions-policy'),
        'camera=(), microphone=(), geolocation=()',
        `${p} must never grant camera or microphone permissions`
      );
      const csp = res.headers.get('content-security-policy') || '';
      assert.ok(
        csp.includes("connect-src 'none'"),
        `${p} must keep connect-src 'none'`
      );
    }

    // Vite dev config mirrors the same split
    const viteCfg = fs.readFileSync(
      path.join(ROOT_DIR, 'client/vite.config.js'),
      'utf8'
    );
    assert.ok(
      viteCfg.includes("'camera=(self), microphone=(self), geolocation=()'"),
      'Vite dev middleware should allow camera/mic on main shell'
    );
    assert.ok(
      viteCfg.includes("'camera=(), microphone=(), geolocation=()'"),
      'Vite dev middleware must keep sandboxes blocked from camera/mic'
    );
  } finally {
    server.close();
  }
});

test('getRtcConfig defaults to STUN and reads optional TURN settings from env vars', () => {
  const defaultCfg = getRtcConfig({});
  assert.equal(defaultCfg.hasTurn, false);
  assert.equal(defaultCfg.iceServers.length, 1);
  assert.ok(
    defaultCfg.iceServers[0].urls.some((u) => u.startsWith('stun:')),
    'Default config should provide STUN servers'
  );

  const withTurn = getRtcConfig({
    TURN_URLS: 'turn:turn.example.com:3478, turns:turn.example.com:5349',
    TURN_USERNAME: 'demo-user',
    TURN_CREDENTIAL: 'demo-pass',
  });
  assert.equal(withTurn.hasTurn, true);
  assert.equal(withTurn.iceServers.length, 2);
  assert.deepEqual(withTurn.iceServers[1], {
    urls: ['turn:turn.example.com:3478', 'turns:turn.example.com:5349'],
    username: 'demo-user',
    credential: 'demo-pass',
  });
});

test('Study room call signaling & plain-text chat: auth, no auto-answer, ICE bursts, rate limits, refresh persistence, and immediate teardown on remove guest', async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'study-call-chat-secret';

  const HOST_ID = '507f1f77bcf86cd799439801';
  const GUEST1_ID = '507f1f77bcf86cd799439802';
  const GUEST2_ID = '507f1f77bcf86cd799439803';
  const PROB_ID = '507f1f77bcf86cd799439810';

  const usersById = new Map([
    [HOST_ID, { _id: HOST_ID, name: 'HostAlice', email: 'alice@example.com' }],
    [GUEST1_ID, { _id: GUEST1_ID, name: 'GuestBob', email: 'bob@example.com' }],
    [GUEST2_ID, { _id: GUEST2_ID, name: 'GuestCara', email: 'cara@example.com' }],
  ]);

  const sampleProblem = {
    _id: PROB_ID,
    slug: 'two-sum-call-chat',
    title: 'Two Sum',
    difficulty: 'Easy',
    statement: 'Find two numbers.',
    source: 'sample',
    isEasierProblem: false,
    functionName: 'twoSum',
    params: [{ name: 'nums', type: 'int[]' }],
    returnType: 'int[]',
    starterCode: 'function twoSum(nums) {\n  return [];\n}\n',
    constraints: [],
    tests: [],
    seedTests: [],
    tierWarnings: [],
    referenceSolution: '',
    inputGenerator: '',
    anyOrder: false,
    verificationStatus: 'verified',
    verificationNote: '',
  };

  const rooms = [];
  let idSeq = 1;

  function matchesFilter(doc, filter = {}) {
    for (const [key, cond] of Object.entries(filter)) {
      const val = doc[key];
      if (cond && typeof cond === 'object' && '$ne' in cond) {
        if (Array.isArray(val)) {
          if (val.some((v) => String(v) === String(cond.$ne))) return false;
        } else if (String(val) === String(cond.$ne)) {
          return false;
        }
      } else if (cond === null) {
        if (val !== null && val !== undefined) return false;
      } else if (String(val) !== String(cond)) {
        return false;
      }
    }
    return true;
  }

  function applyMongoUpdate(doc, update = {}) {
    if (update.$set) {
      for (const [k, v] of Object.entries(update.$set)) {
        doc[k] = Array.isArray(v) ? [...v] : v;
      }
    }
    if (update.$addToSet) {
      for (const [k, v] of Object.entries(update.$addToSet)) {
        if (!Array.isArray(doc[k])) doc[k] = [];
        if (!doc[k].some((x) => String(x) === String(v))) {
          doc[k].push(v);
        }
      }
    }
    if (update.$push) {
      for (const [k, spec] of Object.entries(update.$push)) {
        if (!Array.isArray(doc[k])) doc[k] = [];
        if (spec && typeof spec === 'object' && Array.isArray(spec.$each)) {
          doc[k].push(...spec.$each);
          if (typeof spec.$slice === 'number' && spec.$slice < 0) {
            doc[k] = doc[k].slice(spec.$slice);
          }
        } else {
          doc[k].push(spec);
        }
      }
    }
    doc.updatedAt = new Date();
  }

  function makeQuery(resolver) {
    let popP = false;
    let popH = false;
    let popG = false;
    const q = {
      populate(field) {
        if (field === 'problem') popP = true;
        if (field === 'host') popH = true;
        if (field === 'guest') popG = true;
        return q;
      },
      lean() {
        return q.then((v) => v);
      },
      then(res, rej) {
        try {
          const raw = resolver();
          if (!raw) return res(null);
          const out = {
            ...raw,
            revokedUsers: [...(raw.revokedUsers || [])],
            chatMessages: [...(raw.chatMessages || [])],
          };
          if (popP) out.problem = sampleProblem;
          if (popH) out.host = usersById.get(String(raw.host));
          if (popG) out.guest = raw.guest ? usersById.get(String(raw.guest)) : null;
          return res(out);
        } catch (err) {
          return rej(err);
        }
      },
    };
    return q;
  }

  const origUserFindById = User.findById;
  const origProblemFindOne = Problem.findOne;
  const origRoomExists = StudyRoom.exists;
  const origRoomCreate = StudyRoom.create;
  const origRoomFindOne = StudyRoom.findOne;
  const origRoomFindOneAndUpdate = StudyRoom.findOneAndUpdate;
  const origRoomUpdateOne = StudyRoom.updateOne;
  const origAttemptUpdateMany = Attempt.updateMany;
  const origAttemptFindOneAndUpdate = Attempt.findOneAndUpdate;

  User.findById = (id) => ({
    select() {
      return {
        lean: async () => usersById.get(String(id)) || null,
      };
    },
  });
  Problem.findOne = (filter) => ({
    lean: async () =>
      filter.slug === sampleProblem.slug ? sampleProblem : null,
  });
  StudyRoom.exists = async (filter) =>
    rooms.some((r) => matchesFilter(r, filter)) ? { _id: 'exists' } : null;
  StudyRoom.create = async (doc) => {
    const created = {
      _id: `room_${idSeq++}`,
      roomCode: doc.roomCode,
      problem: doc.problem,
      host: doc.host,
      guest: doc.guest ?? null,
      revokedUsers: doc.revokedUsers || [],
      language: doc.language || 'javascript',
      yjsState: doc.yjsState || null,
      codeText: doc.codeText || '',
      notepadText: doc.notepadText || '',
      chatMessages: doc.chatMessages || [],
      chatGuestId: doc.chatGuestId ?? null,
      updatedAt: new Date(),
    };
    rooms.push(created);
    return created;
  };
  StudyRoom.findOne = (filter) =>
    makeQuery(() => rooms.find((r) => matchesFilter(r, filter)) || null);
  StudyRoom.findOneAndUpdate = (filter, update) =>
    makeQuery(() => {
      const doc = rooms.find((r) => matchesFilter(r, filter));
      if (!doc) return null;
      applyMongoUpdate(doc, update);
      return doc;
    });
  StudyRoom.updateOne = async (filter, update) => {
    const doc = rooms.find((r) => matchesFilter(r, filter));
    if (doc) applyMongoUpdate(doc, update);
    return { modifiedCount: doc ? 1 : 0 };
  };
  Attempt.updateMany = async () => ({ modifiedCount: 0 });
  Attempt.findOneAndUpdate = async () => null;

  const httpServer = http.createServer(app);
  const io = attachStudySocket(httpServer);
  await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;

  const hostToken = jwt.sign({ sub: HOST_ID }, process.env.JWT_SECRET);
  const guest1Token = jwt.sign({ sub: GUEST1_ID }, process.env.JWT_SECRET);
  const guest2Token = jwt.sign({ sub: GUEST2_ID }, process.env.JWT_SECRET);

  let hostSocket;
  let guest1Socket;
  let guest1RejoinSocket;
  let intruderSocket;
  let guest2Socket;

  try {
    // 1. Host creates room & fetches room payload (includes rtcConfig)
    const createRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${hostToken}`,
      },
      body: JSON.stringify({ problemSlug: sampleProblem.slug }),
    });
    assert.equal(createRes.status, 201);
    const createdBody = await createRes.json();
    const roomCode = createdBody.room.roomCode;

    // Unauthenticated caller cannot read room or rtcConfig
    const unauthRoom = await fetch(`${baseUrl}/api/rooms/${roomCode}`);
    assert.equal(unauthRoom.status, 401);

    const hostGetRes = await fetch(`${baseUrl}/api/rooms/${roomCode}`, {
      headers: { Authorization: `Bearer ${hostToken}` },
    });
    assert.equal(hostGetRes.status, 200);
    const hostRoomBody = await hostGetRes.json();
    assert.ok(Array.isArray(hostRoomBody.rtcConfig?.iceServers));

    // 2. Host & Guest 1 connect via Socket.IO
    hostSocket = createClient(baseUrl, {
      auth: { token: hostToken },
      transports: ['websocket'],
    });
    guest1Socket = createClient(baseUrl, {
      auth: { token: guest1Token },
      transports: ['websocket'],
    });

    await Promise.all([
      waitForEvent(hostSocket, 'connect'),
      waitForEvent(guest1Socket, 'connect'),
    ]);

    const hostSyncP = waitForEvent(hostSocket, 'room:sync');
    hostSocket.emit('room:join', { roomCode });
    const hostSync = await hostSyncP;
    assert.deepEqual(hostSync.callPeers, []);
    assert.deepEqual(hostSync.chatMessages, []);

    const g1SyncP = waitForEvent(guest1Socket, 'room:sync');
    guest1Socket.emit('room:join', { roomCode });
    await g1SyncP;

    // 3. Third user (Guest 2) cannot join full room or send signals/chat
    intruderSocket = createClient(baseUrl, {
      auth: { token: guest2Token },
      transports: ['websocket'],
    });
    await waitForEvent(intruderSocket, 'connect');
    const intruderJoinAck = await emitWithAck(intruderSocket, 'room:join', {
      roomCode,
    });
    assert.equal(intruderJoinAck.code, 'ROOM_FULL');
    const intruderCallAck = await emitWithAck(intruderSocket, 'call:join', {
      roomCode,
    });
    assert.equal(intruderCallAck.ok, false);
    const intruderSignalAck = await emitWithAck(intruderSocket, 'webrtc:signal', {
      roomCode,
      type: 'offer',
      sdp: { type: 'offer', sdp: 'v=0' },
    });
    assert.equal(intruderSignalAck.ok, false);
    const intruderChatAck = await emitWithAck(intruderSocket, 'chat:send', {
      roomCode,
      text: 'intruder message',
    });
    assert.equal(intruderChatAck.ok, false);

    // 4. Addition #1: No auto-answer / no signal relay until BOTH click Join
    let unexpectedSignalCount = 0;
    guest1Socket.on('webrtc:signal', () => {
      unexpectedSignalCount += 1;
    });

    const hostJoinCallAck = await emitWithAck(hostSocket, 'call:join', {
      roomCode,
      micOn: false,
      camOn: false,
    });
    assert.equal(hostJoinCallAck.ok, true);
    assert.equal(hostJoinCallAck.peers.length, 1);

    // Host sends an offer BEFORE Guest 1 clicked Join -> must NOT be relayed to Guest 1
    const preJoinSignalAck = await emitWithAck(hostSocket, 'webrtc:signal', {
      roomCode,
      type: 'offer',
      sdp: { type: 'offer', sdp: 'v=0\r\ns=prejoin' },
    });
    assert.equal(preJoinSignalAck.ok, true);
    assert.equal(preJoinSignalAck.relayed, false);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(
      unexpectedSignalCount,
      0,
      'Guest must NEVER receive WebRTC signals before clicking Join'
    );
    guest1Socket.removeAllListeners('webrtc:signal');

    // 5. Guest 1 explicitly clicks Join -> offer, answer, and normal burst of 40 ICE candidates relay
    const g1JoinCallAck = await emitWithAck(guest1Socket, 'call:join', {
      roomCode,
      micOn: false,
      camOn: false,
    });
    assert.equal(g1JoinCallAck.ok, true);
    assert.equal(g1JoinCallAck.peers.length, 2);

    const g1OfferP = waitForEvent(guest1Socket, 'webrtc:signal');
    const offerAck = await emitWithAck(hostSocket, 'webrtc:signal', {
      roomCode,
      type: 'offer',
      sdp: { type: 'offer', sdp: 'v=0\r\ns=real-offer' },
    });
    assert.equal(offerAck.ok, true);
    assert.equal(offerAck.relayed, true);
    const receivedOffer = await g1OfferP;
    assert.equal(receivedOffer.type, 'offer');
    assert.equal(receivedOffer.sdp.sdp, 'v=0\r\ns=real-offer');

    // Normal burst of 40 ICE candidates must succeed with zero drops
    let receivedIce = 0;
    const all40Ice = new Promise((resolve) => {
      guest1Socket.on('webrtc:signal', (sig) => {
        if (sig.type === 'ice') {
          receivedIce += 1;
          if (receivedIce === 40) resolve();
        }
      });
    });
    for (let i = 0; i < 40; i++) {
      const ack = await emitWithAck(hostSocket, 'webrtc:signal', {
        roomCode,
        type: 'ice',
        candidate: {
          candidate: `candidate:${i} 1 udp 2122260223 192.0.2.1 ${5000 + i} typ host`,
          sdpMid: '0',
          sdpMLineIndex: 0,
        },
      });
      assert.equal(ack.ok, true, `ICE candidate #${i} should be allowed`);
      assert.equal(ack.relayed, true);
    }
    await all40Ice;
    assert.equal(receivedIce, 40);

    // 6. Addition #2: Exceeding SIGNAL_RATE_MAX never drops silently (emits webrtc:error + ack)
    let hitRateLimitAck = null;
    let rateLimitEvent = null;
    hostSocket.once('webrtc:error', (e) => {
      rateLimitEvent = e;
    });
    for (let i = 0; i < SIGNAL_RATE_MAX + 5; i++) {
      const ack = await emitWithAck(hostSocket, 'webrtc:signal', {
        roomCode,
        type: 'ice',
        candidate: {
          candidate: `candidate:burst-${i} 1 udp 1 192.0.2.1 6000 typ host`,
          sdpMid: '0',
          sdpMLineIndex: 0,
        },
      });
      if (!ack.ok && ack.code === 'RATE_LIMITED') {
        hitRateLimitAck = ack;
        break;
      }
    }
    assert.ok(hitRateLimitAck, 'Exceeding SIGNAL_RATE_MAX must return RATE_LIMITED ack');
    assert.ok(hitRateLimitAck.retryAfterMs > 0);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(
      rateLimitEvent?.code,
      'RATE_LIMITED',
      'Exceeding SIGNAL_RATE_MAX must emit webrtc:error instead of dropping silently'
    );

    // 7. Plain-text chat: validation, persistence across refresh, and rate limit
    const emptyChatAck = await emitWithAck(guest1Socket, 'chat:send', {
      roomCode,
      text: '   \x00\x07  ',
    });
    assert.equal(emptyChatAck.ok, false);
    assert.equal(emptyChatAck.code, 'EMPTY_MESSAGE');

    const longChatAck = await emitWithAck(guest1Socket, 'chat:send', {
      roomCode,
      text: 'a'.repeat(MAX_CHAT_TEXT_LEN + 1),
    });
    assert.equal(longChatAck.ok, false);
    assert.equal(longChatAck.code, 'MESSAGE_TOO_LONG');

    const hostMsgP = waitForEvent(hostSocket, 'chat:message');
    const validChatAck = await emitWithAck(guest1Socket, 'chat:send', {
      roomCode,
      text: '<script>alert(1)</script> try hash map',
    });
    assert.equal(validChatAck.ok, true);
    const deliveredMsg = await hostMsgP;
    assert.equal(
      deliveredMsg.message.text,
      '<script>alert(1)</script> try hash map'
    );

    // Simulate Guest 1 refreshing the page -> chat history is preserved
    guest1Socket.disconnect();
    await new Promise((r) => setTimeout(r, 80));

    guest1RejoinSocket = createClient(baseUrl, {
      auth: { token: guest1Token },
      transports: ['websocket'],
    });
    await waitForEvent(guest1RejoinSocket, 'connect');
    const rejoinSyncP = waitForEvent(guest1RejoinSocket, 'room:sync');
    guest1RejoinSocket.emit('room:join', { roomCode });
    const rejoinSync = await rejoinSyncP;
    assert.equal(rejoinSync.chatMessages.length, 1);
    assert.equal(
      rejoinSync.chatMessages[0].text,
      '<script>alert(1)</script> try hash map'
    );

    // Chat rate limit triggers cleanly after CHAT_RATE_MAX messages in 10s
    let hitChatRateLimit = null;
    for (let i = 0; i < CHAT_RATE_MAX + 3; i++) {
      const ack = await emitWithAck(guest1RejoinSocket, 'chat:send', {
        roomCode,
        text: `msg #${i}`,
      });
      if (!ack.ok && ack.code === 'RATE_LIMITED') {
        hitChatRateLimit = ack;
        break;
      }
    }
    assert.ok(hitChatRateLimit, 'Chat rate limit should enforce CHAT_RATE_MAX');

    // 8. Removing guest + rotating link ends call & clears chat immediately on BOTH sides
    await emitWithAck(guest1RejoinSocket, 'call:join', { roomCode });

    const hostCallEndedP = waitForEvent(hostSocket, 'call:ended');
    const hostChatClearedP = waitForEvent(hostSocket, 'chat:cleared');
    const g1KickedP = waitForEvent(guest1RejoinSocket, 'room:kicked');
    const g1CallEndedP = waitForEvent(guest1RejoinSocket, 'call:ended');

    const removeRes = await fetch(`${baseUrl}/api/rooms/${roomCode}/rotate-link`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${hostToken}`,
      },
      body: JSON.stringify({ rotateLink: true }),
    });
    assert.equal(removeRes.status, 200);
    const { roomCode: newRoomCode } = await removeRes.json();

    await Promise.all([
      hostCallEndedP,
      hostChatClearedP,
      g1KickedP,
      g1CallEndedP,
    ]);

    // Kicked Guest 1 can no longer send signals or chat messages
    const kickedChatAck = await emitWithAck(guest1RejoinSocket, 'chat:send', {
      roomCode,
      text: 'still here?',
    });
    assert.equal(kickedChatAck.ok, false);
    const kickedSigAck = await emitWithAck(guest1RejoinSocket, 'webrtc:signal', {
      roomCode,
      type: 'offer',
      sdp: { type: 'offer', sdp: 'v=0' },
    });
    assert.equal(kickedSigAck.ok, false);

    // 9. New guest (Guest 2) joins the new link -> sees ZERO old chat messages!
    guest2Socket = createClient(baseUrl, {
      auth: { token: guest2Token },
      transports: ['websocket'],
    });
    await waitForEvent(guest2Socket, 'connect');
    const g2SyncP = waitForEvent(guest2Socket, 'room:sync');
    guest2Socket.emit('room:join', { roomCode: newRoomCode });
    const g2Sync = await g2SyncP;
    assert.deepEqual(
      g2Sync.chatMessages,
      [],
      'A new guest must NEVER see old chat messages'
    );
    assert.deepEqual(g2Sync.callPeers, []);
  } finally {
    hostSocket?.disconnect();
    guest1Socket?.disconnect();
    guest1RejoinSocket?.disconnect();
    intruderSocket?.disconnect();
    guest2Socket?.disconnect();
    clearActiveRoomsForTests();
    io.close();
    httpServer.close();
    User.findById = origUserFindById;
    Problem.findOne = origProblemFindOne;
    StudyRoom.exists = origRoomExists;
    StudyRoom.create = origRoomCreate;
    StudyRoom.findOne = origRoomFindOne;
    StudyRoom.findOneAndUpdate = origRoomFindOneAndUpdate;
    StudyRoom.updateOne = origRoomUpdateOne;
    Attempt.updateMany = origAttemptUpdateMany;
    Attempt.findOneAndUpdate = origAttemptFindOneAndUpdate;
  }
});

test('Client call & chat UI invariants: no auto-answer, host self-closes call, IP disclosure, plain-text rendering', () => {
  const hookSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'client/src/hooks/useStudyCall.js'),
    'utf8'
  );
  const dockSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'client/src/components/StudyCallDock.jsx'),
    'utf8'
  );
  const chatSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'client/src/components/StudyChatPanel.jsx'),
    'utf8'
  );
  const pageSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'client/src/pages/StudyRoomPage.jsx'),
    'utf8'
  );

  // Addition #1: never answer or process WebRTC signals unless inCallRef.current is true
  assert.ok(
    hookSrc.includes('if (!inCallRef.current) return;'),
    'useStudyCall must ignore incoming WebRTC signals until Join is clicked'
  );
  // Stop hardware tracks on pagehide/unmount
  assert.ok(hookSrc.includes("addEventListener('pagehide'"));
  assert.ok(hookSrc.includes('.stop()'));

  // Addition #3: host closes call locally in handleRemoveGuest without relying on guest
  assert.ok(
    pageSrc.includes('call.endCallLocal('),
    'StudyRoomPage must close the host call directly inside handleRemoveGuest'
  );

  // Addition #4: UI states that a direct call can reveal IP address + nothing recorded
  assert.ok(
    dockSrc.includes('can reveal your IP address'),
    'StudyCallDock must tell users that a direct call can reveal their IP address'
  );
  assert.ok(
    dockSrc.includes('Nothing is recorded or stored'),
    'StudyCallDock must state that nothing is recorded or stored'
  );

  // Single audio element (all <video> tags muted -> zero echo across minimise/restore)
  const dockCodeOnly = dockSrc
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  const audioTagCount = (dockCodeOnly.match(/<audio\b/g) || []).length;
  assert.equal(audioTagCount, 1, 'Remote audio must play from exactly one <audio> element');
  assert.ok(
    dockSrc.includes('muted') && dockSrc.includes('Your cam is ON'),
    'Video tiles must stay muted and minimised pill must warn when local camera is ON'
  );

  // Floating video avoids BOTH Run/Submit buttons AND Chat input/Send footer
  assert.ok(
    pageSrc.includes('data-floating-avoid="run-submit"'),
    'Run/Submit toolbar must be marked for floating video avoidance'
  );
  assert.ok(
    chatSrc.includes('data-floating-avoid="chat-form"'),
    'Chat input/Send form must be marked for floating video avoidance'
  );

  // Reconnecting shows in words, not only as a dot
  assert.ok(
    pageSrc.includes('Reconnecting...'),
    'Header must display Reconnecting in words when disconnected'
  );

  // Chat renders plain text only (never dangerouslySetInnerHTML)
  assert.ok(
    !chatSrc.includes('dangerouslySetInnerHTML'),
    'StudyChatPanel must render plain text only'
  );
});
