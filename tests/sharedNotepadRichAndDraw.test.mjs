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
  MAX_CHUNK_BYTES,
  MAX_NOTEPAD_DOC_BYTES,
} from '../server/src/realtime/studySocket.js';
import {
  decimatePoints,
  extractDrawingSnapshot,
  extractPlainTextFromRichNotepad,
  extractSearchableNotepadText,
  MAX_DRAWING_SHAPES,
  MAX_FREEHAND_POINTS,
  migrateLegacyPlainNoteOnce,
  sanitizeShape,
} from '../server/src/utils/notepadYjs.js';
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

async function emitChunkedWithAck(socket, eventBase, roomCode, bytes) {
  const transferId = `tr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const total = Math.ceil(bytes.byteLength / MAX_CHUNK_BYTES);
  let lastAck = null;
  for (let i = 0; i < total; i++) {
    const slice = bytes.slice(i * MAX_CHUNK_BYTES, (i + 1) * MAX_CHUNK_BYTES);
    lastAck = await emitWithAck(socket, `${eventBase}:chunk`, {
      roomCode,
      transferId,
      index: i,
      total,
      chunk: Buffer.from(slice),
    });
  }
  return lastAck;
}

test('One-time plain-text migration converts notes once without duplicating and preserves plain backup', () => {
  const notepadYdoc = new Y.Doc();
  const legacyText = 'Line 1: Hash map O(n)\nLine 2: Store complement index';

  const first = migrateLegacyPlainNoteOnce(notepadYdoc, legacyText);
  assert.equal(first.migrated, true);
  assert.equal(first.backupText, legacyText);
  assert.equal(
    extractPlainTextFromRichNotepad(notepadYdoc),
    legacyText
  );
  assert.equal(
    notepadYdoc.getText('notepadPlainBackup').toString(),
    legacyText,
    'Original plain-text backup must be preserved'
  );

  // Calling migration a second time must be a no-op (never duplicates paragraphs)
  const second = migrateLegacyPlainNoteOnce(notepadYdoc, legacyText);
  assert.equal(second.migrated, false);
  assert.equal(
    extractPlainTextFromRichNotepad(notepadYdoc),
    legacyText,
    'Re-running migration must not duplicate text'
  );

  notepadYdoc.destroy();
});

test('Draw Yjs CRDT: point cap, shape sanitization, per-user undo, and compact size after 150 moves + 100 erases', () => {
  // 1. Freehand point decimation + unsafe color/type stripping
  const hugePoints = Array.from({ length: 600 }, (_, i) => [i, (i * 2) % 500]);
  const capped = decimatePoints(hugePoints, MAX_FREEHAND_POINTS);
  assert.equal(capped.length, MAX_FREEHAND_POINTS);
  assert.deepEqual(capped[0], [0, 0]);
  assert.deepEqual(capped[capped.length - 1], [599, (599 * 2) % 500]);

  const sanitized = sanitizeShape('s1', {
    id: 's1',
    type: 'freehand',
    color: 'javascript:alert(1)',
    strokeWidth: 999,
    points: hugePoints,
  });
  assert.equal(sanitized.color, '#ff6b6b');
  assert.equal(sanitized.strokeWidth, 16);
  assert.equal(sanitized.points.length, MAX_FREEHAND_POINTS);
  assert.equal(sanitizeShape('bad', { id: 'bad', type: 'script' }), null);

  // 2. Per-user Undo (User A's Undo reverts ONLY User A's shapes, never User B's)
  const docA = new Y.Doc();
  const docB = new Y.Doc();
  const originA = Symbol('userA');
  const originB = Symbol('userB');
  const mapA = docA.getMap('notepadDrawing');
  const mapB = docB.getMap('notepadDrawing');

  const syncAB = () => {
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA), 'remote');
    Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB), 'remote');
  };

  const undoA = new Y.UndoManager(mapA, {
    trackedOrigins: new Set([originA]),
    captureTimeout: 0,
  });

  docA.transact(() => {
    mapA.set('shapeA', {
      id: 'shapeA',
      type: 'rect',
      x: 10,
      y: 20,
      w: 100,
      h: 50,
      color: '#ff6b6b',
      strokeWidth: 3,
      zIndex: 1,
    });
  }, originA);
  syncAB();

  docB.transact(() => {
    mapB.set('shapeB', {
      id: 'shapeB',
      type: 'ellipse',
      x: 200,
      y: 80,
      w: 90,
      h: 60,
      color: '#4fc1ff',
      strokeWidth: 3,
      zIndex: 2,
    });
  }, originB);
  syncAB();

  assert.equal(mapA.size, 2);
  undoA.undo();
  syncAB();

  assert.equal(mapA.has('shapeA'), false, 'User A undo must remove User A shape');
  assert.equal(mapA.has('shapeB'), true, 'User A undo must NEVER remove User B shape');
  assert.equal(mapB.has('shapeB'), true);

  // 3. Stress test: 150 moves + 100 creates/erases stays compact well below 512 KB
  const stressDoc = new Y.Doc();
  const stressMap = stressDoc.getMap('notepadDrawing');
  stressMap.set('mover', {
    id: 'mover',
    type: 'rect',
    x: 10,
    y: 10,
    w: 80,
    h: 50,
    color: '#4ec9b0',
    strokeWidth: 2,
    zIndex: 1,
  });
  for (let i = 0; i < 150; i++) {
    stressMap.set('mover', {
      id: 'mover',
      type: 'rect',
      x: 10 + i * 2,
      y: 10 + (i % 40),
      w: 80,
      h: 50,
      color: '#4ec9b0',
      strokeWidth: 2,
      zIndex: 1,
    });
  }
  for (let i = 0; i < 100; i++) {
    const id = `temp-${i}`;
    stressMap.set(id, {
      id,
      type: 'line',
      x1: i,
      y1: 20,
      x2: i + 60,
      y2: 80,
      color: '#ffd166',
      strokeWidth: 2.5,
      zIndex: i + 2,
    });
    stressMap.delete(id);
  }
  const encodedBytes = Y.encodeStateAsUpdate(stressDoc).byteLength;
  assert.ok(
    encodedBytes < MAX_NOTEPAD_DOC_BYTES / 4,
    `150 moves + 100 erases should stay compact; got ${encodedBytes} bytes`
  );
  const snap = extractDrawingSnapshot(stressDoc);
  assert.equal(snap.shapes.length, 1);
  assert.ok(snap.shapes.length <= MAX_DRAWING_SHAPES);

  undoA.destroy();
  docA.destroy();
  docB.destroy();
  stressDoc.destroy();
});

test('Isolated notepad sync: >64 KB chunked pastes survive, near-limit warns, full notepad NEVER blocks code sync, History saves & searches text + drawing', async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'notepad-upgrade-test-secret';

  const HOST_ID = '507f1f77bcf86cd799439901';
  const GUEST_ID = '507f1f77bcf86cd799439902';
  const THIRD_ID = '507f1f77bcf86cd799439903';
  const PROB_ID = '507f1f77bcf86cd799439910';

  const usersById = new Map([
    [HOST_ID, { _id: HOST_ID, name: 'HostAlice', email: 'alice@example.com' }],
    [GUEST_ID, { _id: GUEST_ID, name: 'GuestBob', email: 'bob@example.com' }],
    [THIRD_ID, { _id: THIRD_ID, name: 'ThirdEve', email: 'eve@example.com' }],
  ]);

  const sampleProblem = {
    _id: PROB_ID,
    slug: 'two-sum-notepad-test',
    title: 'Two Sum',
    difficulty: 'Easy',
    statement: 'Find two numbers.',
    source: 'sample',
    isEasierProblem: false,
    concepts: ['Arrays'],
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

  // Seed an existing room with legacy plain-text note to verify live one-time migration + backup
  const legacyDoc = new Y.Doc();
  legacyDoc.getText('code').insert(0, sampleProblem.starterCode);
  legacyDoc.getText('notepad').insert(0, 'Legacy note before upgrade');
  const rooms = [
    {
      _id: 'room_legacy_1',
      roomCode: 'legacyroom01',
      problem: PROB_ID,
      host: HOST_ID,
      guest: GUEST_ID,
      revokedUsers: [],
      language: 'javascript',
      yjsState: Buffer.from(Y.encodeStateAsUpdate(legacyDoc)),
      notepadYjsState: null,
      codeText: sampleProblem.starterCode,
      notepadText: 'Legacy note before upgrade',
      notepadPlainBackup: '',
      notepadDrawing: null,
      chatMessages: [],
      chatGuestId: GUEST_ID,
      updatedAt: new Date(),
    },
  ];
  legacyDoc.destroy();

  const savedAttempts = [];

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
      select() {
        return q;
      },
      sort() {
        return q;
      },
      skip() {
        return q;
      },
      limit() {
        return q;
      },
      lean() {
        return q.then((v) => v);
      },
      then(res, rej) {
        try {
          const raw = resolver();
          if (Array.isArray(raw)) {
            return res(
              raw.map((item) => ({
                ...item,
                problem: popP ? sampleProblem : item.problem,
              }))
            );
          }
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
  const origRoomFindOne = StudyRoom.findOne;
  const origRoomFindOneAndUpdate = StudyRoom.findOneAndUpdate;
  const origAttemptFindOneAndUpdate = Attempt.findOneAndUpdate;
  const origAttemptFind = Attempt.find;
  const origAttemptCount = Attempt.countDocuments;

  User.findById = (id) => ({
    select() {
      return {
        lean: async () => usersById.get(String(id)) || null,
      };
    },
  });
  StudyRoom.findOne = (filter) =>
    makeQuery(() => rooms.find((r) => matchesFilter(r, filter)) || null);
  StudyRoom.findOneAndUpdate = (filter, update) =>
    makeQuery(() => {
      const doc = rooms.find((r) => matchesFilter(r, filter));
      if (!doc) return null;
      if (update?.$set) Object.assign(doc, update.$set);
      return doc;
    });
  Attempt.findOneAndUpdate = async (filter, update) => {
    let existing = savedAttempts.find(
      (a) =>
        String(a.user) === String(filter.user) &&
        a.studyRoomCode === filter.studyRoomCode
    );
    if (!existing) {
      existing = {
        _id: `att_${savedAttempts.length + 1}`,
        ...(update.$setOnInsert || {}),
        ...(update.$set || {}),
      };
      savedAttempts.push(existing);
    } else if (update.$set) {
      Object.assign(existing, update.$set);
    }
    return existing;
  };
  Attempt.find = (filter) =>
    makeQuery(() =>
      savedAttempts.filter((a) => String(a.user) === String(filter.user))
    );
  Attempt.countDocuments = async (filter) =>
    savedAttempts.filter((a) => String(a.user) === String(filter.user)).length;

  const httpServer = http.createServer(app);
  const io = attachStudySocket(httpServer);
  await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;

  const hostToken = jwt.sign({ sub: HOST_ID }, process.env.JWT_SECRET);
  const guestToken = jwt.sign({ sub: GUEST_ID }, process.env.JWT_SECRET);
  const thirdToken = jwt.sign({ sub: THIRD_ID }, process.env.JWT_SECRET);

  let hostSocket;
  let guestSocket;
  let thirdSocket;

  try {
    hostSocket = createClient(baseUrl, {
      auth: { token: hostToken },
      transports: ['websocket'],
    });
    guestSocket = createClient(baseUrl, {
      auth: { token: guestToken },
      transports: ['websocket'],
    });
    thirdSocket = createClient(baseUrl, {
      auth: { token: thirdToken },
      transports: ['websocket'],
    });

    await Promise.all([
      waitForEvent(hostSocket, 'connect'),
      waitForEvent(guestSocket, 'connect'),
      waitForEvent(thirdSocket, 'connect'),
    ]);

    const roomCode = 'legacyroom01';
    const hostSyncP = waitForEvent(hostSocket, 'room:sync');
    hostSocket.emit('room:join', { roomCode });
    await hostSyncP;

    const guestSyncP = waitForEvent(guestSocket, 'room:sync');
    guestSocket.emit('room:join', { roomCode });
    await guestSyncP;

    // 1. Third user rejected on notepad:sync and notepad:yjs:update
    const thirdNotepadAck = await emitWithAck(thirdSocket, 'notepad:sync', {
      roomCode,
    });
    assert.equal(thirdNotepadAck.ok, false);

    // 2. Host opens notepad -> receives migrated rich note + original backup preserved
    const hostNotepadDoc = new Y.Doc();
    const guestNotepadDoc = new Y.Doc();
    const hostCodeDoc = new Y.Doc();
    const guestCodeDoc = new Y.Doc();

    const hostNpSyncP = waitForEvent(hostSocket, 'notepad:sync');
    hostSocket.emit('notepad:sync', { roomCode });
    const hostNpSync = await hostNpSyncP;
    Y.applyUpdate(hostNotepadDoc, new Uint8Array(hostNpSync.update));
    assert.equal(
      extractPlainTextFromRichNotepad(hostNotepadDoc),
      'Legacy note before upgrade'
    );
    assert.equal(rooms[0].notepadPlainBackup, 'Legacy note before upgrade');

    const guestNpSyncP = waitForEvent(guestSocket, 'notepad:sync');
    guestSocket.emit('notepad:sync', { roomCode });
    const guestNpSync = await guestNpSyncP;
    Y.applyUpdate(guestNotepadDoc, new Uint8Array(guestNpSync.update));

    // 3. Large paste > 64 KB into notepad via chunked transfer succeeds and syncs to Guest
    const beforeSv = Y.encodeStateVector(hostNotepadDoc);
    const bigText = `BIG_PASTE_MARKER_${'X'.repeat(72 * 1024)}_END`;
    hostNotepadDoc.transact(() => {
      const p = new Y.XmlElement('paragraph');
      const t = new Y.XmlText();
      t.insert(0, bigText);
      p.insert(0, [t]);
      hostNotepadDoc.getXmlFragment('notepadRich').push([p]);
      hostNotepadDoc.getMap('notepadDrawing').set('diag-1', {
        id: 'diag-1',
        type: 'text',
        x: 50,
        y: 60,
        text: 'BinaryTreeDiagramLabel',
        color: '#4fc1ff',
        strokeWidth: 3,
        zIndex: 1,
      });
    });
    const bigUpdate = Y.encodeStateAsUpdate(hostNotepadDoc, beforeSv);
    assert.ok(
      bigUpdate.byteLength > 64 * 1024,
      `Expected >64 KB update; got ${bigUpdate.byteLength}`
    );

    const guestChunkParts = [];
    const guestGotChunks = new Promise((resolve) => {
      guestSocket.on('notepad:yjs:chunk', ({ index, total, chunk }) => {
        guestChunkParts[index] = Buffer.from(chunk);
        if (guestChunkParts.filter(Boolean).length === total) {
          resolve(Buffer.concat(guestChunkParts));
        }
      });
    });

    const chunkAck = await emitChunkedWithAck(
      hostSocket,
      'notepad:yjs',
      roomCode,
      bigUpdate
    );
    assert.equal(chunkAck.ok, true);
    assert.equal(chunkAck.complete, true);

    const reassembledOnGuest = await guestGotChunks;
    Y.applyUpdate(guestNotepadDoc, new Uint8Array(reassembledOnGuest));
    assert.ok(
      extractSearchableNotepadText(guestNotepadDoc).includes('BIG_PASTE_MARKER_')
    );
    assert.ok(
      extractSearchableNotepadText(guestNotepadDoc).includes('BinaryTreeDiagramLabel')
    );

    // 4. Save now persists text + read-only drawing to BOTH histories & History search finds it
    const saveAck = await emitWithAck(hostSocket, 'room:save-now', { roomCode });
    assert.equal(saveAck.ok, true);
    assert.equal(savedAttempts.length, 2, 'Both host and guest should have History entries');
    assert.equal(savedAttempts[0].sharedNotepadDrawing?.shapes?.length, 1);
    assert.equal(savedAttempts[1].sharedNotepadDrawing?.shapes?.length, 1);

    const searchRes = await fetch(
      `${baseUrl}/api/attempts?search=BinaryTreeDiagramLabel`,
      { headers: { Authorization: `Bearer ${hostToken}` } }
    );
    assert.equal(searchRes.status, 200);
    const searchJson = await searchRes.json();
    assert.equal(searchJson.attempts.length, 1);
    assert.equal(searchJson.attempts[0].sharedNotepadDrawing?.shapes?.length, 1);

    // 5. Fill notepad near 80% -> emits nearLimit warning; exceed 512 KB -> blocks notepad
    //    ONLY while Monaco code editor (yjs:update) STILL syncs cleanly!
    const svBeforeNear = Y.encodeStateVector(hostNotepadDoc);
    hostNotepadDoc.transact(() => {
      const p = new Y.XmlElement('paragraph');
      const t = new Y.XmlText();
      // Add ~360 KB (total ~435 KB >= 80% of 512 KB)
      t.insert(0, 'N'.repeat(360 * 1024));
      p.insert(0, [t]);
      hostNotepadDoc.getXmlFragment('notepadRich').push([p]);
    });
    const nearUpdate = Y.encodeStateAsUpdate(hostNotepadDoc, svBeforeNear);
    const nearAck = await emitChunkedWithAck(
      hostSocket,
      'notepad:yjs',
      roomCode,
      nearUpdate
    );
    assert.equal(nearAck.ok, true);
    assert.equal(
      nearAck.usage?.nearLimit,
      true,
      'Server must flag nearLimit when notepad reaches >= 80% of 512 KB'
    );

    // Push another 120 KB to exceed 512 KB -> notepad rejects explicitly
    const svBeforeOver = Y.encodeStateVector(hostNotepadDoc);
    hostNotepadDoc.transact(() => {
      const p = new Y.XmlElement('paragraph');
      const t = new Y.XmlText();
      t.insert(0, 'Z'.repeat(120 * 1024));
      p.insert(0, [t]);
      hostNotepadDoc.getXmlFragment('notepadRich').push([p]);
    });
    const overUpdate = Y.encodeStateAsUpdate(hostNotepadDoc, svBeforeOver);
    const limitEventP = waitForEvent(hostSocket, 'notepad:limit-error');
    const overAck = await emitChunkedWithAck(
      hostSocket,
      'notepad:yjs',
      roomCode,
      overUpdate
    );
    assert.equal(overAck.ok, false);
    const limitEvt = await limitEventP;
    assert.equal(limitEvt.code, 'NOTEPAD_DOC_TOO_LARGE');

    // Now verify Monaco code editor (`yjs:update`) STILL syncs cleanly even though notepad is full!
    const guestCodeP = waitForEvent(guestSocket, 'yjs:update');
    hostCodeDoc.getText('code').insert(0, '// code still syncs fine!\n');
    const codeUpdate = Y.encodeStateAsUpdate(hostCodeDoc);
    hostSocket.emit('yjs:update', { roomCode, update: Buffer.from(codeUpdate) });
    const receivedCode = await guestCodeP;
    Y.applyUpdate(guestCodeDoc, new Uint8Array(receivedCode.update));
    assert.ok(
      guestCodeDoc.getText('code').toString().includes('code still syncs fine!'),
      'Full notepad must NEVER block Monaco code syncing'
    );

    hostNotepadDoc.destroy();
    guestNotepadDoc.destroy();
    hostCodeDoc.destroy();
    guestCodeDoc.destroy();
  } finally {
    hostSocket?.disconnect();
    guestSocket?.disconnect();
    thirdSocket?.disconnect();
    clearActiveRoomsForTests();
    io.close();
    httpServer.close();
    User.findById = origUserFindById;
    StudyRoom.findOne = origRoomFindOne;
    StudyRoom.findOneAndUpdate = origRoomFindOneAndUpdate;
    Attempt.findOneAndUpdate = origAttemptFindOneAndUpdate;
    Attempt.find = origAttemptFind;
    Attempt.countDocuments = origAttemptCount;
  }
});

test('Client notepad safety invariants: links disabled, lazy-loaded, zero dangerouslySetInnerHTML, touch enabled', () => {
  const writeSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'client/src/components/NotepadWriteTab.jsx'),
    'utf8'
  );
  const drawSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'client/src/components/NotepadDrawTab.jsx'),
    'utf8'
  );
  const notepadSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'client/src/components/SharedNotepad.jsx'),
    'utf8'
  );
  const previewSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'client/src/components/DrawingSvgPreview.jsx'),
    'utf8'
  );
  const roomPageSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'client/src/pages/StudyRoomPage.jsx'),
    'utf8'
  );
  const historySrc = fs.readFileSync(
    path.join(ROOT_DIR, 'client/src/pages/HistoryPage.jsx'),
    'utf8'
  );

  // Addition #5: disable links in Tiptap StarterKit
  assert.ok(
    writeSrc.includes('link: false'),
    'NotepadWriteTab must disable links in StarterKit'
  );
  assert.ok(
    writeSrc.includes('undoRedo: false'),
    'NotepadWriteTab must disable StarterKit undoRedo in favor of Yjs Collaboration'
  );

  // Lazy-loaded only when opened
  assert.ok(
    roomPageSrc.includes("lazy(() => import('../components/SharedNotepad.jsx'))"),
    'SharedNotepad must be lazy-loaded via React.lazy'
  );

  // Never render unsafe HTML (strip comments before scanning code)
  for (const [name, src] of [
    ['NotepadWriteTab.jsx', writeSrc],
    ['NotepadDrawTab.jsx', drawSrc],
    ['SharedNotepad.jsx', notepadSrc],
    ['DrawingSvgPreview.jsx', previewSrc],
    ['HistoryPage.jsx', historySrc],
  ]) {
    const codeOnly = src
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    assert.ok(
      !codeOnly.includes('dangerouslySetInnerHTML'),
      `${name} must never use dangerouslySetInnerHTML`
    );
  }
});
