import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import app from '../server/src/app.js';
import {
  attachStudySocket,
  clearActiveRoomsForTests,
} from '../server/src/realtime/studySocket.js';
import User from '../server/src/models/User.js';
import Problem from '../server/src/models/Problem.js';
import StudyRoom from '../server/src/models/StudyRoom.js';
import Attempt from '../server/src/models/Attempt.js';

const requireFromServer = createRequire(
  new URL('../server/package.json', import.meta.url)
);
const requireFromClient = createRequire(
  new URL('../client/package.json', import.meta.url)
);
const jwt = requireFromServer('jsonwebtoken');
const { io: createClient } = requireFromClient('socket.io-client');
const Y = await import('../server/node_modules/yjs/dist/yjs.mjs');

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

test('Study room: removed guest can rejoin via a new link while the old link stays invalid (both Remove+NewLink and Remove->NewLink flows)', async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'study-rejoin-test-secret';

  const HOST_ID = '507f1f77bcf86cd799439301';
  const GUEST_ID = '507f1f77bcf86cd799439302';
  const THIRD_ID = '507f1f77bcf86cd799439303';
  const PROB_ID = '507f1f77bcf86cd799439310';

  const usersById = new Map([
    [HOST_ID, { _id: HOST_ID, name: 'HostAlice', email: 'alice@example.com' }],
    [GUEST_ID, { _id: GUEST_ID, name: 'GuestBob', email: 'bob@example.com' }],
    [THIRD_ID, { _id: THIRD_ID, name: 'ThirdEve', email: 'eve@example.com' }],
  ]);

  const sampleProblem = {
    _id: PROB_ID,
    slug: 'two-sum-rejoin-test',
    title: 'Two Sum',
    difficulty: 'Easy',
    statement: 'Find two numbers.',
    source: 'sample',
    isEasierProblem: false,
    functionName: 'twoSum',
    params: [{ name: 'nums', type: 'int[]' }],
    returnType: 'int[]',
    starterCode: 'function twoSum(nums) {\n  // code\n}\n',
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
          const out = { ...raw, revokedUsers: [...(raw.revokedUsers || [])] };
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

  // Save original Mongoose methods so we restore them cleanly after the test
  const origUserFindById = User.findById;
  const origProblemFindOne = Problem.findOne;
  const origRoomExists = StudyRoom.exists;
  const origRoomCreate = StudyRoom.create;
  const origRoomFindOne = StudyRoom.findOne;
  const origRoomFindOneAndUpdate = StudyRoom.findOneAndUpdate;
  const origAttemptUpdateMany = Attempt.updateMany;
  const origAttemptFindOneAndUpdate = Attempt.findOneAndUpdate;

  User.findById = (id) => ({
    select() {
      return this;
    },
    lean: async () => usersById.get(String(id)) || null,
  });
  Problem.findOne = (filter) => ({
    lean: async () => (filter.slug === sampleProblem.slug ? sampleProblem : null),
  });
  StudyRoom.exists = async (filter) =>
    rooms.some((r) => matchesFilter(r, filter)) ? { _id: 'exists' } : null;
  StudyRoom.create = async (doc) => {
    const rec = {
      _id: `507f1f77bcf86cd7994399${String(idSeq++).padStart(2, '0')}`,
      ...doc,
      revokedUsers: [...(doc.revokedUsers || [])],
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    rooms.push(rec);
    return rec;
  };
  StudyRoom.findOne = (filter) =>
    makeQuery(() => rooms.find((r) => matchesFilter(r, filter)) || null);
  StudyRoom.findOneAndUpdate = (filter, update = {}) =>
    makeQuery(() => {
      const rec = rooms.find((r) => matchesFilter(r, filter));
      if (!rec) return null;
      if (update.$set) {
        Object.assign(rec, update.$set);
        if (Array.isArray(update.$set.revokedUsers)) {
          rec.revokedUsers = [...update.$set.revokedUsers];
        }
      }
      if (update.$addToSet?.revokedUsers) {
        const toAdd = String(update.$addToSet.revokedUsers);
        if (!rec.revokedUsers.some((id) => String(id) === toAdd)) {
          rec.revokedUsers.push(toAdd);
        }
      }
      rec.updatedAt = new Date();
      return rec;
    });
  Attempt.updateMany = async () => ({ modifiedCount: 0 });
  Attempt.findOneAndUpdate = async () => ({});

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const io = attachStudySocket(server);

  const hostToken = jwt.sign({ sub: HOST_ID }, process.env.JWT_SECRET);
  const guestToken = jwt.sign({ sub: GUEST_ID }, process.env.JWT_SECRET);
  const thirdToken = jwt.sign({ sub: THIRD_ID }, process.env.JWT_SECRET);

  const sockets = [];
  const connectAndJoin = async (token, code, ydoc) => {
    const sock = createClient(baseUrl, { auth: { token }, reconnection: false });
    sockets.push(sock);
    await waitForEvent(sock, 'connect');
    const syncP = waitForEvent(sock, 'room:sync');
    sock.emit('room:join', {
      roomCode: code,
      stateVector: Array.from(Y.encodeStateVector(ydoc)),
    });
    const sync = await syncP;
    if (sync.update) Y.applyUpdate(ydoc, new Uint8Array(sync.update), 'remote');
    return sock;
  };

  try {
    // 1. Host creates room CODE_1 and both Host & Guest join via REST + Socket.IO
    const createRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${hostToken}`,
      },
      body: JSON.stringify({ problemSlug: sampleProblem.slug }),
    });
    assert.equal(createRes.status, 201);
    const code1 = (await createRes.json()).room.roomCode;

    const guestGet1 = await fetch(`${baseUrl}/api/rooms/${code1}`, {
      headers: { Authorization: `Bearer ${guestToken}` },
    });
    assert.equal(guestGet1.status, 200);

    const hostDoc = new Y.Doc();
    const guestDoc1 = new Y.Doc();
    const hostSocket = await connectAndJoin(hostToken, code1, hostDoc);
    const guestSocket1 = await connectAndJoin(guestToken, code1, guestDoc1);

    // 2. FLOW A (2-step): Host clicks "Remove guest" (same link) -> guest kicked & blocked on CODE_1
    const kicked1P = waitForEvent(guestSocket1, 'room:kicked');
    const removeOnlyRes = await fetch(`${baseUrl}/api/rooms/${code1}/remove-guest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${hostToken}`,
      },
      body: JSON.stringify({ rotateLink: false }),
    });
    assert.equal(removeOnlyRes.status, 200);
    await kicked1P;

    const blockedOldSameLink = await fetch(`${baseUrl}/api/rooms/${code1}`, {
      headers: { Authorization: `Bearer ${guestToken}` },
    });
    assert.equal(blockedOldSameLink.status, 403);
    assert.equal((await blockedOldSameLink.json()).code, 'ROOM_REVOKED');

    // 3. Host now clicks "New link" (CODE_1 -> CODE_2)
    const rotatedEvent1P = waitForEvent(hostSocket, 'room:link-rotated');
    const newLinkRes = await fetch(`${baseUrl}/api/rooms/${code1}/rotate-link`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${hostToken}`,
      },
      body: JSON.stringify({ rotateLink: true }),
    });
    assert.equal(newLinkRes.status, 200);
    const code2 = (await newLinkRes.json()).roomCode;
    assert.notEqual(code2, code1);
    assert.equal((await rotatedEvent1P).roomCode, code2);

    // Old link CODE_1 stays invalid (404 on REST AND room:error on Socket.IO)
    const oldCode1Rest = await fetch(`${baseUrl}/api/rooms/${code1}`, {
      headers: { Authorization: `Bearer ${guestToken}` },
    });
    assert.equal(oldCode1Rest.status, 404);
    assert.equal((await oldCode1Rest.json()).error, 'This link is no longer valid.');

    const oldSock = createClient(baseUrl, { auth: { token: guestToken }, reconnection: false });
    sockets.push(oldSock);
    await waitForEvent(oldSock, 'connect');
    const oldJoinErr = await new Promise((resolve) => {
      oldSock.emit('room:join', { roomCode: code1 }, resolve);
    });
    assert.equal(oldJoinErr.error, 'This link is no longer valid.');

    // Previously removed guest CAN rejoin via CODE_2 over BOTH REST and live Socket.IO!
    const rejoin2Rest = await fetch(`${baseUrl}/api/rooms/${code2}`, {
      headers: { Authorization: `Bearer ${guestToken}` },
    });
    assert.equal(rejoin2Rest.status, 200);
    assert.equal((await rejoin2Rest.json()).room.role, 'guest');

    const guestDoc2 = new Y.Doc();
    const guestSocket2 = await connectAndJoin(guestToken, code2, guestDoc2);

    // Verify live Yjs sync between Host and rejoined Guest on CODE_2
    const hostGotEdit2 = waitForEvent(hostSocket, 'yjs:update');
    guestDoc2.on('update', (u, origin) => {
      if (origin !== 'remote') guestSocket2.emit('yjs:update', { roomCode: code2, update: u });
    });
    guestDoc2.getText('code').insert(guestDoc2.getText('code').length, '// rejoined-after-remove-then-new-link\n');
    const upd2 = await hostGotEdit2;
    Y.applyUpdate(hostDoc, new Uint8Array(upd2.update), 'remote');
    assert.ok(hostDoc.getText('code').toString().includes('// rejoined-after-remove-then-new-link'));

    // 3rd user still rejected on CODE_2 (2-person limit intact)
    const thirdOnCode2 = await fetch(`${baseUrl}/api/rooms/${code2}`, {
      headers: { Authorization: `Bearer ${thirdToken}` },
    });
    assert.equal(thirdOnCode2.status, 403);
    assert.equal((await thirdOnCode2.json()).code, 'ROOM_FULL');

    // 4. FLOW B (1-step): Host clicks "Remove & new link" (CODE_2 -> CODE_3)
    const kicked2P = waitForEvent(guestSocket2, 'room:kicked');
    const rotatedEvent2P = waitForEvent(hostSocket, 'room:link-rotated');
    const removeAndRotateRes = await fetch(`${baseUrl}/api/rooms/${code2}/rotate-link`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${hostToken}`,
      },
      body: JSON.stringify({ rotateLink: true }),
    });
    assert.equal(removeAndRotateRes.status, 200);
    const code3 = (await removeAndRotateRes.json()).roomCode;
    assert.notEqual(code3, code2);
    await kicked2P;
    assert.equal((await rotatedEvent2P).roomCode, code3);

    // CODE_2 is now invalid
    const oldCode2Rest = await fetch(`${baseUrl}/api/rooms/${code2}`, {
      headers: { Authorization: `Bearer ${guestToken}` },
    });
    assert.equal(oldCode2Rest.status, 404);
    assert.equal((await oldCode2Rest.json()).error, 'This link is no longer valid.');

    // Removed guest rejoins CODE_3 over REST + Socket.IO and syncs live edits!
    const rejoin3Rest = await fetch(`${baseUrl}/api/rooms/${code3}`, {
      headers: { Authorization: `Bearer ${guestToken}` },
    });
    assert.equal(rejoin3Rest.status, 200);

    const guestDoc3 = new Y.Doc();
    const guestSocket3 = await connectAndJoin(guestToken, code3, guestDoc3);
    const hostGotEdit3 = waitForEvent(hostSocket, 'yjs:update');
    guestDoc3.on('update', (u, origin) => {
      if (origin !== 'remote') guestSocket3.emit('yjs:update', { roomCode: code3, update: u });
    });
    guestDoc3.getText('code').insert(guestDoc3.getText('code').length, '// rejoined-after-remove-and-new-link\n');
    const upd3 = await hostGotEdit3;
    Y.applyUpdate(hostDoc, new Uint8Array(upd3.update), 'remote');
    assert.ok(hostDoc.getText('code').toString().includes('// rejoined-after-remove-and-new-link'));
  } finally {
    for (const s of sockets) s.disconnect();
    clearActiveRoomsForTests();
    io.close();
    server.close();
    User.findById = origUserFindById;
    Problem.findOne = origProblemFindOne;
    StudyRoom.exists = origRoomExists;
    StudyRoom.create = origRoomCreate;
    StudyRoom.findOne = origRoomFindOne;
    StudyRoom.findOneAndUpdate = origRoomFindOneAndUpdate;
    Attempt.updateMany = origAttemptUpdateMany;
    Attempt.findOneAndUpdate = origAttemptFindOneAndUpdate;
  }
});
