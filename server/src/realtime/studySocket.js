import crypto from 'crypto';
import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import * as Y from 'yjs';
import User from '../models/User.js';
import StudyRoom from '../models/StudyRoom.js';
import Attempt from '../models/Attempt.js';
import { createCorsOriginChecker } from '../utils/corsConfig.js';
import {
  extractDrawingSnapshot,
  extractSearchableNotepadText,
  migrateLegacyPlainNoteOnce,
} from '../utils/notepadYjs.js';

const HOST_COLOR = '#ff6b6b';
const GUEST_COLOR = '#4fc1ff';
const SAVE_DEBOUNCE_MS = 800;

// Socket.IO payload and burst rate limits
const MAX_HTTP_BUFFER_SIZE = 256 * 1024; // 256 KB max Socket.IO frame
const MAX_YJS_UPDATE_BYTES = 64 * 1024; // 64 KB max single Yjs update frame (larger edits use chunking)
export const MAX_CHUNK_BYTES = 48 * 1024; // 48 KB per chunk for >64 KB pastes / offline diffs
const MAX_CHUNKS_PER_TRANSFER = 16;
export const MAX_ROOM_DOC_BYTES = 256 * 1024; // 256 KB max code Y.Doc state
export const MAX_NOTEPAD_DOC_BYTES = 512 * 1024; // 512 KB max isolated notepad Y.Doc state
export const NOTEPAD_WARN_RATIO = 0.8; // Warn users at >= 80% of notepad limit
const MAX_AWARENESS_UPDATE_BYTES = 16 * 1024; // 16 KB max awareness update (cursors + live draw preview)
const YJS_RATE_WINDOW_MS = 5000;
const YJS_RATE_MAX = 350; // >= 300 per 5 seconds so fast typing never hits false limits
const AWARENESS_RATE_WINDOW_MS = 5000;
const AWARENESS_RATE_MAX = 150;
const CONTROL_RATE_WINDOW_MS = 10000;
const CONTROL_RATE_MAX = 30;

// WebRTC call signaling limits (generous enough for normal bursts of ICE candidates)
export const SIGNAL_RATE_WINDOW_MS = 10000;
export const SIGNAL_RATE_MAX = 150;
const MAX_SIGNAL_PAYLOAD_BYTES = 32 * 1024; // 32 KB max single SDP / ICE payload
const ALLOWED_SIGNAL_TYPES = new Set(['offer', 'answer', 'ice']);

// Plain-text room chat limits
export const MAX_CHAT_TEXT_LEN = 500;
export const MAX_CHAT_HISTORY = 200;
export const CHAT_RATE_WINDOW_MS = 10000;
export const CHAT_RATE_MAX = 15;

const ALLOWED_ROOM_LANGUAGES = new Set(['javascript', 'cpp', 'java', 'python']);

function createSocketRateLimiter() {
  const buckets = new Map();
  return function checkLimit(eventName, max, windowMs) {
    const now = Date.now();
    let bucket = buckets.get(eventName);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(eventName, bucket);
    }
    bucket.count += 1;
    if (bucket.count > max) {
      return {
        allowed: false,
        retryAfterMs: Math.max(150, bucket.resetAt - now),
      };
    }
    return { allowed: true, retryAfterMs: 0 };
  };
}

// In-memory active room map: roomCode -> {
//   roomId, problemId, hostId, guestId, hostName, guestName,
//   ydoc, clients: Map<socketId, { socket, userId, name, role, color, awarenessClientId }>,
//   notepadOpen, lastRunStatus, saveTimer
// }
const activeRooms = new Map();
let ioInstance = null;

function toUint8Array(data) {
  if (!data) return null;
  if (data instanceof Uint8Array) return data;
  if (Buffer.isBuffer(data)) return new Uint8Array(data);
  if (Array.isArray(data)) return new Uint8Array(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return null;
}

/**
 * Normalizes any CRLF ("\r\n") or stray CR ("\r") inside a Y.Text to LF ("\n")
 * in-place as a normal Yjs CRDT transaction so:
 * - Zero text is ever lost in already-saved rooms
 * - Open/reconnecting windows receive the cleanup delta cleanly via Yjs sync
 * Returns true if any "\r" characters were removed/normalized.
 */
export function normalizeYTextToLF(ytext) {
  const str = ytext.toString();
  if (!str.includes('\r')) return false;

  ytext.doc.transact(() => {
    // Scan right-to-left so earlier indices stay valid as we delete/replace
    for (let i = str.length - 1; i >= 0; i--) {
      if (str[i] === '\r') {
        if (str[i + 1] === '\n') {
          // "\r\n" -> delete the "\r" leaving "\n"
          ytext.delete(i, 1);
        } else {
          // Lone "\r" -> replace with "\n"
          ytext.delete(i, 1);
          ytext.insert(i, '\n');
        }
      }
    }
  }, 'eol-normalize');

  return true;
}

export function normalizeRoomDocToLF(ydoc) {
  const codeFixed = normalizeYTextToLF(ydoc.getText('code'));
  const noteFixed = normalizeYTextToLF(ydoc.getText('notepad'));
  return codeFixed || noteFixed;
}

/**
 * Saves the room's shared notepad & shared code snapshot to BOTH participants'
 * History as dedicated study-session Attempt entries (isActive: false).
 * Hard rule: NEVER modifies either user's solo active attempt or marks a solo
 * attempt as "passed" from the study room.
 */
export async function syncRoomHistoryForParticipants(
  roomDoc,
  { codeText, notepadText, notepadDrawing = null }
) {
  const cleanNotepad = String(notepadText || '');
  const cleanCode = String(codeText || '');
  const hasDrawing = Boolean(notepadDrawing?.shapes?.length > 0);

  // Avoid cluttering History until at least one person writes or draws in the shared notepad
  if (!cleanNotepad.trim() && !hasDrawing) return;

  const hostUser = roomDoc.host?.name
    ? roomDoc.host
    : await User.findById(roomDoc.host).select('name').lean();
  const guestUser = roomDoc.guest
    ? roomDoc.guest?.name
      ? roomDoc.guest
      : await User.findById(roomDoc.guest).select('name').lean()
    : null;

  const participants = [];
  if (hostUser) {
    participants.push({
      userId: hostUser._id,
      partnerName: guestUser?.name || '',
    });
  }
  if (guestUser) {
    participants.push({
      userId: guestUser._id,
      partnerName: hostUser?.name || '',
    });
  }

  const now = new Date();
  for (const p of participants) {
    await Attempt.findOneAndUpdate(
      {
        user: p.userId,
        studyRoomCode: roomDoc.roomCode,
      },
      {
        $set: {
          problem: roomDoc.problem?._id || roomDoc.problem,
          language: roomDoc.language || 'javascript',
          code: cleanCode,
          sharedNotepad: cleanNotepad,
          sharedNotepadDrawing: hasDrawing ? notepadDrawing : null,
          studyPartnerName: p.partnerName,
          date: now,
        },
        $setOnInsert: {
          user: p.userId,
          studyRoomCode: roomDoc.roomCode,
          status: 'in_progress',
          isActive: false,
          notes: '',
          hintsUsed: 0,
        },
      },
      { upsert: true, returnDocument: 'after' }
    );
  }
}

function buildNotepadUsage(bytes) {
  const safeBytes = Math.max(0, Number(bytes) || 0);
  const ratio = Math.min(1, safeBytes / MAX_NOTEPAD_DOC_BYTES);
  return {
    bytes: safeBytes,
    maxBytes: MAX_NOTEPAD_DOC_BYTES,
    ratio: Math.round(ratio * 1000) / 1000,
    percent: Math.min(100, Math.round(ratio * 100)),
    nearLimit: ratio >= NOTEPAD_WARN_RATIO,
    atLimit: safeBytes >= MAX_NOTEPAD_DOC_BYTES,
  };
}

function emitPossiblyChunked(target, eventBase, roomCode, bytes) {
  const buf = Buffer.from(bytes);
  if (buf.byteLength <= MAX_CHUNK_BYTES) {
    target.emit(`${eventBase}:update`, { roomCode, update: buf });
    return;
  }
  const transferId = crypto.randomUUID();
  const total = Math.ceil(buf.byteLength / MAX_CHUNK_BYTES);
  for (let i = 0; i < total; i++) {
    const slice = buf.subarray(i * MAX_CHUNK_BYTES, (i + 1) * MAX_CHUNK_BYTES);
    target.emit(`${eventBase}:chunk`, {
      roomCode,
      transferId,
      index: i,
      total,
      chunk: slice,
    });
  }
}

async function persistActiveRoom(roomCode) {
  const entry = activeRooms.get(roomCode);
  if (!entry) return;

  if (entry.saveTimer) {
    clearTimeout(entry.saveTimer);
    entry.saveTimer = null;
  }

  const stateBuffer = Buffer.from(Y.encodeStateAsUpdate(entry.ydoc));
  entry.approxDocBytes = stateBuffer.byteLength;
  const notepadStateBuffer = Buffer.from(Y.encodeStateAsUpdate(entry.notepadYdoc));
  entry.approxNotepadBytes = notepadStateBuffer.byteLength;

  const codeText = entry.ydoc.getText('code').toString();
  const legacyPlain = entry.ydoc.getText('notepad').toString();
  const notepadText = extractSearchableNotepadText(entry.notepadYdoc, legacyPlain);
  const notepadDrawing = extractDrawingSnapshot(entry.notepadYdoc);
  const notepadPlainBackup =
    entry.notepadPlainBackup ||
    entry.notepadYdoc.getText('notepadPlainBackup').toString() ||
    '';

  const updated = await StudyRoom.findOneAndUpdate(
    { _id: entry.roomId },
    {
      $set: {
        language: entry.language || 'javascript',
        yjsState: stateBuffer,
        notepadYjsState: notepadStateBuffer,
        codeText,
        notepadText,
        notepadPlainBackup,
        notepadDrawing,
        lastSyncedAt: new Date(),
      },
    },
    { returnDocument: 'after' }
  )
    .populate('host', 'name')
    .populate('guest', 'name')
    .lean();

  if (updated) {
    await syncRoomHistoryForParticipants(updated, {
      codeText,
      notepadText,
      notepadDrawing,
    });
    if (ioInstance) {
      ioInstance.to(roomCode).emit('room:saved', {
        savedAt: new Date().toISOString(),
        hasNotepad: Boolean(notepadText.trim() || notepadDrawing?.shapes?.length),
      });
    }
  }
}

function scheduleRoomPersist(roomCode) {
  const entry = activeRooms.get(roomCode);
  if (!entry) return;

  if (entry.saveTimer) {
    clearTimeout(entry.saveTimer);
  }
  entry.saveTimer = setTimeout(() => {
    persistActiveRoom(roomCode).catch((err) => {
      console.error(`[StudyRoom] Failed to persist room ${roomCode}:`, err.message);
    });
  }, SAVE_DEBOUNCE_MS);
}

export async function flushRoomToDb(roomCode) {
  await persistActiveRoom(roomCode);
}

function buildParticipantsList(entry) {
  const seen = new Map();
  for (const client of entry.clients.values()) {
    seen.set(client.userId, {
      userId: client.userId,
      name: client.name,
      role: client.role,
      color: client.color,
    });
  }
  return Array.from(seen.values());
}

function buildCallPeersList(entry) {
  const list = [];
  for (const peer of entry.callPeers.values()) {
    list.push({
      userId: peer.userId,
      name: peer.name,
      role: peer.role,
      color: peer.color,
      micOn: Boolean(peer.micOn),
      camOn: Boolean(peer.camOn),
    });
  }
  return list;
}

function normalizeChatMessageRecord(msg) {
  return {
    id: String(msg.id || crypto.randomUUID()),
    senderId: String(msg.senderId || ''),
    senderName: String(msg.senderName || 'User').slice(0, 80),
    senderColor: String(msg.senderColor || HOST_COLOR).slice(0, 20),
    text: String(msg.text || '').slice(0, MAX_CHAT_TEXT_LEN),
    createdAt: msg.createdAt
      ? new Date(msg.createdAt).toISOString()
      : new Date().toISOString(),
  };
}

function sanitizePlainChatText(raw) {
  if (typeof raw !== 'string') return '';
  // Normalize CRLF/CR to LF and strip ASCII control characters (except \n)
  const normalized = raw.replace(/\r\n|\r/g, '\n');
  let cleaned = '';
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    if (code === 10 || (code >= 32 && code !== 127)) {
      cleaned += normalized[i];
    }
  }
  return cleaned.trim();
}

function getAuthorizedRoomClient(entry, socket) {
  if (!entry || !socket) return null;
  const client = entry.clients.get(socket.id);
  if (!client) return null;
  if (client.role === 'host' && client.userId === entry.hostId) {
    return client;
  }
  if (client.role === 'guest' && entry.guestId && client.userId === entry.guestId) {
    return client;
  }
  return null;
}

async function getOrLoadActiveRoom(roomDoc) {
  let entry = activeRooms.get(roomDoc.roomCode);
  if (entry) {
    entry.hostId = String(roomDoc.host._id || roomDoc.host);
    entry.guestId = roomDoc.guest ? String(roomDoc.guest._id || roomDoc.guest) : null;
    entry.hostName = roomDoc.host?.name || entry.hostName || 'Host';
    entry.guestName = roomDoc.guest?.name || entry.guestName || '';
    if (roomDoc.chatGuestId !== undefined) {
      entry.chatGuestId = roomDoc.chatGuestId ? String(roomDoc.chatGuestId) : null;
    }
    return entry;
  }

  const ydoc = new Y.Doc();
  if (roomDoc.yjsState && roomDoc.yjsState.length > 0) {
    Y.applyUpdate(ydoc, new Uint8Array(roomDoc.yjsState));
  } else {
    const starter = String(
      roomDoc.codeText || roomDoc.problem?.starterCode || ''
    ).replace(/\r\n|\r/g, '\n');
    if (starter) {
      ydoc.getText('code').insert(0, starter);
    }
    const savedNote = String(roomDoc.notepadText || '').replace(/\r\n|\r/g, '\n');
    if (savedNote) {
      ydoc.getText('notepad').insert(0, savedNote);
    }
  }

  // Fix already-saved rooms containing CRLF without losing any text
  const normalizedExisting = normalizeRoomDocToLF(ydoc);

  // Separate Y.Doc for Shared Notepad (Write + Draw) so notepad growth NEVER blocks code sync
  const notepadYdoc = new Y.Doc();
  if (roomDoc.notepadYjsState && roomDoc.notepadYjsState.length > 0) {
    Y.applyUpdate(notepadYdoc, new Uint8Array(roomDoc.notepadYjsState));
  }

  // One-time migration of legacy plain-text notes -> Tiptap paragraphs, preserving backup
  const legacyPlainText =
    ydoc.getText('notepad').toString() || String(roomDoc.notepadText || '');
  const migration = migrateLegacyPlainNoteOnce(notepadYdoc, legacyPlainText);
  const notepadPlainBackup =
    String(roomDoc.notepadPlainBackup || '') ||
    migration.backupText ||
    notepadYdoc.getText('notepadPlainBackup').toString() ||
    '';

  const initialChat = Array.isArray(roomDoc.chatMessages)
    ? roomDoc.chatMessages.slice(-MAX_CHAT_HISTORY).map(normalizeChatMessageRecord)
    : [];

  entry = {
    roomId: roomDoc._id,
    problemId: roomDoc.problem?._id || roomDoc.problem,
    hostId: String(roomDoc.host._id || roomDoc.host),
    guestId: roomDoc.guest ? String(roomDoc.guest._id || roomDoc.guest) : null,
    hostName: roomDoc.host?.name || 'Host',
    guestName: roomDoc.guest?.name || '',
    ydoc,
    notepadYdoc,
    notepadPlainBackup,
    language: roomDoc.language || 'javascript',
    approxDocBytes: Y.encodeStateAsUpdate(ydoc).byteLength,
    approxNotepadBytes: Y.encodeStateAsUpdate(notepadYdoc).byteLength,
    clients: new Map(),
    // Active WebRTC call members (ephemeral, strictly <= 2 entries, never persisted)
    callPeers: new Map(),
    chatMessages: initialChat,
    chatGuestId: roomDoc.chatGuestId ? String(roomDoc.chatGuestId) : null,
    notepadOpen: false,
    lastRunStatus: null,
    saveTimer: null,
  };
  activeRooms.set(roomDoc.roomCode, entry);

  if (normalizedExisting || migration.migrated) {
    // Persist the cleaned LF yjsState / migrated notepad immediately so MongoDB is healed
    persistActiveRoom(roomDoc.roomCode).catch((err) => {
      console.error(`[StudyRoom] Failed to save migrated room ${roomDoc.roomCode}:`, err.message);
    });
  }

  return entry;
}

/**
 * Clears in-memory chat messages and notifies any currently connected member.
 */
export function clearActiveRoomChat(roomCode, reason = 'Chat cleared.') {
  const entry = activeRooms.get(roomCode);
  if (!entry) return;
  entry.chatMessages = [];
  entry.chatGuestId = null;
  if (ioInstance) {
    ioInstance.to(roomCode).emit('chat:cleared', { roomCode, reason });
  }
}

/**
 * Immediately revokes a removed guest's live socket access to the room,
 * ends any active call on both sides, and wipes the room chat.
 */
export function kickGuestFromRoom(roomCode, guestUserId, reason = 'You were removed from this study room by the host.') {
  const entry = activeRooms.get(roomCode);
  if (!entry) return;

  const targetId = String(guestUserId);
  entry.guestId = null;
  entry.guestName = '';
  entry.chatMessages = [];
  entry.chatGuestId = null;
  entry.callPeers.clear();

  const removedAwarenessIds = [];
  for (const [socketId, client] of Array.from(entry.clients.entries())) {
    if (client.userId === targetId) {
      if (client.awarenessClientId != null) {
        removedAwarenessIds.push(client.awarenessClientId);
      }
      client.socket.emit('call:ended', {
        roomCode,
        reason,
      });
      client.socket.emit('room:kicked', { roomCode, reason });
      client.socket.leave(roomCode);
      client.socket.data.roomCode = null;
      entry.clients.delete(socketId);
    }
  }

  if (ioInstance) {
    if (removedAwarenessIds.length > 0) {
      ioInstance.to(roomCode).emit('awareness:remove', {
        clientIds: removedAwarenessIds,
      });
    }
    ioInstance.to(roomCode).emit('call:ended', {
      roomCode,
      reason: 'Guest removed — call ended.',
    });
    ioInstance.to(roomCode).emit('call:state', {
      peers: [],
    });
    ioInstance.to(roomCode).emit('chat:cleared', {
      roomCode,
      reason: 'Guest removed — chat cleared.',
    });
    ioInstance.to(roomCode).emit('room:presence', {
      participants: buildParticipantsList(entry),
      guest: null,
    });
  }
}

/**
 * Migrates an active in-memory room synchronously when the host rotates to a
 * brand-new room link, ensuring zero race window for the guest joining the new code.
 */
export async function migrateActiveRoomCode(oldCode, newCode) {
  const entry = activeRooms.get(oldCode);
  if (!entry) return;

  entry.guestId = null;
  entry.guestName = '';
  entry.chatMessages = [];
  entry.chatGuestId = null;
  entry.callPeers.clear();
  activeRooms.delete(oldCode);
  activeRooms.set(newCode, entry);

  for (const client of entry.clients.values()) {
    client.socket.leave(oldCode);
    client.socket.join(newCode);
    client.socket.data.roomCode = newCode;
    client.socket.emit('call:ended', {
      roomCode: newCode,
      reason: 'Room link rotated — call ended.',
    });
    client.socket.emit('call:state', { peers: [] });
    client.socket.emit('chat:cleared', {
      roomCode: newCode,
      reason: 'Room link rotated — chat cleared.',
    });
    client.socket.emit('room:link-rotated', { roomCode: newCode });
  }
}

/**
 * Immediately closes an active room when deleted by the host:
 * cancels any pending debounced save, notifies connected participants,
 * ends any active call, removes them from the room, and destroys the Y.Doc.
 */
export function closeAndDeleteActiveRoom(
  roomCode,
  reason = 'This study room was deleted by the host.'
) {
  const entry = activeRooms.get(roomCode);
  if (!entry) return;

  if (entry.saveTimer) {
    clearTimeout(entry.saveTimer);
    entry.saveTimer = null;
  }

  entry.callPeers.clear();
  entry.chatMessages = [];
  entry.chatGuestId = null;

  for (const client of entry.clients.values()) {
    client.socket.emit('call:ended', { roomCode, reason });
    if (client.role !== 'host') {
      client.socket.emit('room:deleted', { roomCode, reason });
    }
    client.socket.leave(roomCode);
    client.socket.data.roomCode = null;
  }

  entry.clients.clear();
  entry.ydoc.destroy();
  entry.notepadYdoc?.destroy();
  activeRooms.delete(roomCode);
}

export function clearActiveRoomsForTests() {
  for (const entry of activeRooms.values()) {
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.ydoc.destroy();
    entry.notepadYdoc?.destroy();
  }
  activeRooms.clear();
}

/**
 * Attaches Socket.IO to the HTTP server with JWT authentication and Yjs sync.
 */
export function attachStudySocket(httpServer) {
  const io = new Server(httpServer, {
    maxHttpBufferSize: MAX_HTTP_BUFFER_SIZE,
    cors: {
      origin: createCorsOriginChecker(),
      credentials: true,
    },
  });
  ioInstance = io;

  // Authenticate every Socket.IO connection with the same JWT secret as REST routes
  io.use(async (socket, next) => {
    try {
      const token =
        socket.handshake.auth?.token ||
        (socket.handshake.headers?.authorization?.startsWith('Bearer ')
          ? socket.handshake.headers.authorization.slice(7).trim()
          : '');

      if (!token) {
        return next(new Error('Authentication required to join a study room.'));
      }

      const secret = process.env.JWT_SECRET;
      if (!secret) {
        return next(new Error('JWT_SECRET is not configured on the server.'));
      }

      const decoded = jwt.verify(token, secret);
      const user = await User.findById(decoded.sub).select('_id name email').lean();
      if (!user) {
        return next(new Error('Invalid session. Please log in again.'));
      }

      socket.data.user = {
        _id: String(user._id),
        name: user.name,
      };
      next();
    } catch {
      next(new Error('Session expired or invalid token. Please log in again.'));
    }
  });

  io.on('connection', (socket) => {
    const user = socket.data.user;
    const checkSocketLimit = createSocketRateLimiter();
    // Per-socket chunk reassembly buffer for >64 KB pastes / offline diffs
    const pendingTransfers = new Map();

    function cleanupExpiredTransfers() {
      const now = Date.now();
      for (const [id, tr] of pendingTransfers.entries()) {
        if (now - tr.startedAt > 15000) {
          pendingTransfers.delete(id);
        }
      }
    }

    function applyCodeYjsBytes(code, entry, bytes) {
      const approxNext = (entry.approxDocBytes || 0) + bytes.byteLength;
      if (approxNext > MAX_ROOM_DOC_BYTES) {
        const exactCurrent = Y.encodeStateAsUpdate(entry.ydoc).byteLength;
        entry.approxDocBytes = exactCurrent;
        if (exactCurrent + bytes.byteLength > MAX_ROOM_DOC_BYTES) {
          socket.emit('room:resync-needed', {
            roomCode: code,
            code: 'ROOM_DOC_TOO_LARGE',
            reason:
              'Study room code reached the 256 KB document limit — resyncing with the room.',
            retryAfterMs: 0,
          });
          return false;
        }
      }

      try {
        Y.applyUpdate(entry.ydoc, bytes, socket.id);
        entry.approxDocBytes = Y.encodeStateAsUpdate(entry.ydoc).byteLength;
        emitPossiblyChunked(socket.to(code), 'yjs', code, bytes);

        // If any client (e.g. an already-open tab) sent "\r", strip it via a Yjs
        // transaction and broadcast the cleanup delta to ALL open windows so they resync.
        const beforeCleanupSv = Y.encodeStateVector(entry.ydoc);
        if (normalizeRoomDocToLF(entry.ydoc)) {
          const cleanupDelta = Y.encodeStateAsUpdate(entry.ydoc, beforeCleanupSv);
          if (cleanupDelta.byteLength > 2) {
            io.to(code).emit('yjs:update', {
              roomCode: code,
              update: Buffer.from(cleanupDelta),
            });
          }
        }

        scheduleRoomPersist(code);
        return true;
      } catch (err) {
        console.error(`[StudyRoom] Invalid Yjs update in ${code}:`, err.message);
        socket.emit('room:resync-needed', {
          roomCode: code,
          code: 'YJS_INVALID_UPDATE',
          reason: 'Sync hiccup detected — resyncing your editor with the room.',
          retryAfterMs: 250,
        });
        return false;
      }
    }

    function applyNotepadYjsBytes(code, entry, bytes) {
      const approxNext = (entry.approxNotepadBytes || 0) + bytes.byteLength;
      if (approxNext > MAX_NOTEPAD_DOC_BYTES) {
        const exactCurrent = Y.encodeStateAsUpdate(entry.notepadYdoc).byteLength;
        entry.approxNotepadBytes = exactCurrent;
        if (exactCurrent + bytes.byteLength > MAX_NOTEPAD_DOC_BYTES) {
          const usage = buildNotepadUsage(exactCurrent);
          socket.emit('notepad:limit-error', {
            roomCode: code,
            code: 'NOTEPAD_DOC_TOO_LARGE',
            reason:
              'Shared Notepad reached its 512 KB limit — trim notes or remove old shapes to keep saving. Your code editor continues syncing normally.',
            usage,
          });
          return false;
        }
      }

      try {
        Y.applyUpdate(entry.notepadYdoc, bytes, socket.id);
        const exactNext = Y.encodeStateAsUpdate(entry.notepadYdoc).byteLength;
        entry.approxNotepadBytes = exactNext;
        const usage = buildNotepadUsage(exactNext);

        emitPossiblyChunked(socket.to(code), 'notepad:yjs', code, bytes);
        io.to(code).emit('notepad:usage', { roomCode: code, usage });
        scheduleRoomPersist(code);
        return true;
      } catch (err) {
        console.error(`[StudyRoom] Invalid notepad Yjs update in ${code}:`, err.message);
        socket.emit('notepad:limit-error', {
          roomCode: code,
          code: 'NOTEPAD_INVALID_UPDATE',
          reason: 'Notepad sync hiccup detected — resyncing your notepad.',
          usage: buildNotepadUsage(entry.approxNotepadBytes),
        });
        return false;
      }
    }

    async function leaveCurrentRoom() {
      pendingTransfers.clear();
      const code = socket.data.roomCode;
      if (!code) return;
      socket.leave(code);
      socket.data.roomCode = null;

      const entry = activeRooms.get(code);
      if (!entry) return;

      const existing = entry.clients.get(socket.id);
      entry.clients.delete(socket.id);

      if (existing?.awarenessClientId != null) {
        socket.to(code).emit('awareness:remove', {
          clientIds: [existing.awarenessClientId],
        });
      }

      // If this socket was in the active WebRTC call, clean up its call seat
      // and notify the partner immediately so stale video tiles disappear.
      if (existing) {
        const activeCallPeer = entry.callPeers.get(existing.userId);
        if (activeCallPeer && activeCallPeer.socketId === socket.id) {
          entry.callPeers.delete(existing.userId);
          socket.to(code).emit('call:peer-left', {
            userId: existing.userId,
            name: existing.name,
          });
          io.to(code).emit('call:state', {
            peers: buildCallPeersList(entry),
          });
        }
      }

      io.to(code).emit('room:presence', {
        participants: buildParticipantsList(entry),
      });

      // Flush latest Yjs state & shared notepad to MongoDB immediately
      await persistActiveRoom(code).catch((err) => {
        console.error(`[StudyRoom] Flush on disconnect failed for ${code}:`, err.message);
      });

      // Free memory once both people leave; reloaded from MongoDB on refresh/reconnect
      if (entry.clients.size === 0) {
        if (entry.saveTimer) clearTimeout(entry.saveTimer);
        entry.ydoc.destroy();
        entry.notepadYdoc?.destroy();
        activeRooms.delete(code);
      }
    }

    /**
     * Join or reconnect to a study room using two-way Yjs state-vector sync:
     * 1. Client sends its local Yjs stateVector (empty on first load; populated on reconnect).
     * 2. Server sends ONLY the diff the client is missing + serverStateVector.
     * 3. Client merges server diff into its local Y.Doc and sends back any offline edits
     *    the server is missing via `yjs:update` — never overwriting either side's text.
     */
    socket.on('room:join', async ({ roomCode, stateVector } = {}, ack) => {
      try {
        const cleanCode = String(roomCode || '').trim();
        if (!cleanCode) {
          const err = { error: 'roomCode is required.' };
          ack?.(err);
          socket.emit('room:error', err);
          return;
        }

        if (socket.data.roomCode && socket.data.roomCode !== cleanCode) {
          await leaveCurrentRoom();
        }

        let roomDoc = await StudyRoom.findOne({ roomCode: cleanCode })
          .populate('problem', 'starterCode')
          .populate('host', 'name')
          .populate('guest', 'name');

        if (!roomDoc) {
          const err = { error: 'This link is no longer valid.' };
          ack?.(err);
          socket.emit('room:error', err);
          return;
        }

        const isRevoked = (roomDoc.revokedUsers || []).some(
          (id) => String(id) === user._id
        );
        if (isRevoked) {
          const err = {
            error: 'You were removed from this study room by the host.',
            code: 'ROOM_REVOKED',
          };
          ack?.(err);
          socket.emit('room:kicked', { roomCode: cleanCode, reason: err.error });
          return;
        }

        const hostId = String(roomDoc.host._id);
        let guestId = roomDoc.guest ? String(roomDoc.guest._id) : null;
        let role = null;

        let wipedOldChatForNewGuest = false;
        if (user._id === hostId) {
          role = 'host';
        } else if (guestId && user._id === guestId) {
          role = 'guest';
        } else if (!guestId) {
          const isDifferentGuest =
            Boolean(roomDoc.chatGuestId) &&
            String(roomDoc.chatGuestId) !== user._id;
          const claimUpdate = isDifferentGuest
            ? {
                $set: {
                  guest: user._id,
                  chatGuestId: user._id,
                  chatMessages: [],
                },
              }
            : {
                $set: {
                  guest: user._id,
                  chatGuestId: user._id,
                },
              };

          // Atomically claim the 2nd seat so 2 people can't race for guest
          const claimed = await StudyRoom.findOneAndUpdate(
            {
              _id: roomDoc._id,
              guest: null,
              host: { $ne: user._id },
              revokedUsers: { $ne: user._id },
            },
            claimUpdate,
            { returnDocument: 'after' }
          )
            .populate('problem', 'starterCode')
            .populate('host', 'name')
            .populate('guest', 'name');

          if (!claimed) {
            const err = {
              error: 'This study room is already full (maximum 2 people).',
              code: 'ROOM_FULL',
            };
            ack?.(err);
            socket.emit('room:error', err);
            return;
          }
          roomDoc = claimed;
          guestId = String(roomDoc.guest._id);
          role = 'guest';
          wipedOldChatForNewGuest = isDifferentGuest;
        } else {
          const err = {
            error: 'This study room is already full (maximum 2 people).',
            code: 'ROOM_FULL',
          };
          ack?.(err);
          socket.emit('room:error', err);
          return;
        }

        const entry = await getOrLoadActiveRoom(roomDoc);
        if (wipedOldChatForNewGuest) {
          entry.chatMessages = [];
          entry.chatGuestId = guestId;
          io.to(cleanCode).emit('chat:cleared', {
            roomCode: cleanCode,
            reason: 'New guest joined — chat cleared.',
          });
        } else if (role === 'guest' && !entry.chatGuestId) {
          entry.chatGuestId = guestId;
        }
        const color = role === 'host' ? HOST_COLOR : GUEST_COLOR;

        socket.join(cleanCode);
        socket.data.roomCode = cleanCode;
        entry.clients.set(socket.id, {
          socket,
          userId: user._id,
          name: user.name,
          role,
          color,
          awarenessClientId: null,
        });

        // Compute two-way Yjs sync payload
        const clientSv = toUint8Array(stateVector);
        const serverDiff =
          clientSv && clientSv.length > 0
            ? Y.encodeStateAsUpdate(entry.ydoc, clientSv)
            : Y.encodeStateAsUpdate(entry.ydoc);
        const serverStateVector = Y.encodeStateVector(entry.ydoc);

        const participants = buildParticipantsList(entry);
        const guestInfo = roomDoc.guest
          ? { _id: String(roomDoc.guest._id), name: roomDoc.guest.name }
          : null;

        socket.emit('room:sync', {
          roomCode: cleanCode,
          role,
          color,
          language: entry.language || 'javascript',
          update: Buffer.from(serverDiff),
          serverStateVector: Buffer.from(serverStateVector),
          participants,
          guest: guestInfo,
          notepadOpen: entry.notepadOpen,
          notepadUsage: buildNotepadUsage(entry.approxNotepadBytes),
          lastRunStatus: entry.lastRunStatus,
          callPeers: buildCallPeersList(entry),
          chatMessages: entry.chatMessages,
        });

        // Broadcast updated presence to both participants
        io.to(cleanCode).emit('room:presence', {
          participants,
          guest: guestInfo,
        });

        // If a guest just joined and notepad already has text or drawing, sync guest's History too
        const hasNotepadContent = Boolean(
          extractSearchableNotepadText(
            entry.notepadYdoc,
            entry.ydoc.getText('notepad').toString()
          ).trim() || extractDrawingSnapshot(entry.notepadYdoc)
        );
        if (role === 'guest' && hasNotepadContent) {
          scheduleRoomPersist(cleanCode);
        }

        ack?.({ ok: true, role, color });
      } catch (err) {
        console.error('[StudyRoom] room:join error:', err.message);
        const payload = { error: 'Could not join study room.' };
        ack?.(payload);
        socket.emit('room:error', payload);
      }
    });

    // Apply incremental Yjs CRDT update for the code editor.
    // Never silently drop a rejected update: notify the sender with
    // `room:resync-needed` so the client warns the user and runs two-way resync.
    socket.on('yjs:update', ({ roomCode, update } = {}) => {
      const code = String(roomCode || '');
      if (!code || socket.data.roomCode !== code) return;

      const entry = activeRooms.get(code);
      if (!getAuthorizedRoomClient(entry, socket)) return;

      const rl = checkSocketLimit('yjs:update', YJS_RATE_MAX, YJS_RATE_WINDOW_MS);
      if (!rl.allowed) {
        socket.emit('room:resync-needed', {
          roomCode: code,
          code: 'YJS_RATE_LIMITED',
          reason:
            'Too many rapid edits — resyncing your editor with the study room so no text is lost.',
          retryAfterMs: rl.retryAfterMs,
        });
        return;
      }

      const bytes = toUint8Array(update);
      if (!bytes || bytes.length === 0) return;

      if (bytes.byteLength > MAX_YJS_UPDATE_BYTES) {
        socket.emit('room:resync-needed', {
          roomCode: code,
          code: 'YJS_UPDATE_TOO_LARGE',
          reason:
            'That edit exceeded the 64 KB single-update limit — resyncing your editor with the room.',
          retryAfterMs: 0,
        });
        return;
      }

      applyCodeYjsBytes(code, entry, bytes);
    });

    // Chunked Yjs transfer for >64 KB code pastes / offline diffs (never lost or silently dropped)
    socket.on('yjs:chunk', ({ roomCode, transferId, index, total, chunk } = {}, ack) => {
      const code = String(roomCode || '');
      if (!code || socket.data.roomCode !== code) {
        ack?.({ ok: false, error: 'Not in room.' });
        return;
      }

      const entry = activeRooms.get(code);
      if (!getAuthorizedRoomClient(entry, socket)) {
        ack?.({ ok: false, error: 'Not authorized for this room.' });
        return;
      }

      const rl = checkSocketLimit('yjs:update', YJS_RATE_MAX, YJS_RATE_WINDOW_MS);
      if (!rl.allowed) {
        const err = {
          ok: false,
          code: 'YJS_RATE_LIMITED',
          retryAfterMs: rl.retryAfterMs,
        };
        socket.emit('room:resync-needed', {
          roomCode: code,
          code: 'YJS_RATE_LIMITED',
          reason: 'Too many rapid edits — resyncing your editor with the study room.',
          retryAfterMs: rl.retryAfterMs,
        });
        ack?.(err);
        return;
      }

      cleanupExpiredTransfers();
      const id = String(transferId || '').slice(0, 64);
      const totalNum = Number(total);
      const idxNum = Number(index);
      const bytes = toUint8Array(chunk);
      if (
        !id ||
        !Number.isInteger(totalNum) ||
        totalNum < 1 ||
        totalNum > MAX_CHUNKS_PER_TRANSFER ||
        !Number.isInteger(idxNum) ||
        idxNum < 0 ||
        idxNum >= totalNum ||
        !bytes ||
        bytes.byteLength === 0 ||
        bytes.byteLength > MAX_CHUNK_BYTES
      ) {
        ack?.({ ok: false, code: 'INVALID_CHUNK', error: 'Invalid sync chunk.' });
        return;
      }

      const key = `code:${id}`;
      let tr = pendingTransfers.get(key);
      if (!tr) {
        tr = {
          total: totalNum,
          parts: new Array(totalNum).fill(null),
          received: 0,
          totalBytes: 0,
          startedAt: Date.now(),
        };
        pendingTransfers.set(key, tr);
      }

      if (!tr.parts[idxNum]) {
        tr.parts[idxNum] = Buffer.from(bytes);
        tr.received += 1;
        tr.totalBytes += bytes.byteLength;
      }

      if (tr.totalBytes > MAX_ROOM_DOC_BYTES) {
        pendingTransfers.delete(key);
        socket.emit('room:resync-needed', {
          roomCode: code,
          code: 'ROOM_DOC_TOO_LARGE',
          reason: 'Study room code reached the 256 KB document limit — resyncing with the room.',
          retryAfterMs: 0,
        });
        ack?.({ ok: false, code: 'ROOM_DOC_TOO_LARGE' });
        return;
      }

      if (tr.received < tr.total) {
        ack?.({ ok: true, complete: false });
        return;
      }

      pendingTransfers.delete(key);
      const full = Buffer.concat(tr.parts);
      const applied = applyCodeYjsBytes(code, entry, new Uint8Array(full));
      ack?.({ ok: applied, complete: true });
    });

    // =========================================================================
    // Isolated Shared Notepad Yjs Sync (Write + Draw)
    // Runs on its own Y.Doc so notes/drawings NEVER stop Monaco code from syncing.
    // =========================================================================
    socket.on('notepad:sync', ({ roomCode, stateVector } = {}, ack) => {
      const code = String(roomCode || '');
      if (!code || socket.data.roomCode !== code) {
        ack?.({ ok: false, error: 'Not in room.' });
        return;
      }

      const entry = activeRooms.get(code);
      if (!getAuthorizedRoomClient(entry, socket)) {
        ack?.({ ok: false, error: 'Only the two room members can access the shared notepad.' });
        return;
      }

      const clientSv = toUint8Array(stateVector);
      const serverDiff =
        clientSv && clientSv.length > 0
          ? Y.encodeStateAsUpdate(entry.notepadYdoc, clientSv)
          : Y.encodeStateAsUpdate(entry.notepadYdoc);
      const serverStateVector = Y.encodeStateVector(entry.notepadYdoc);
      const usage = buildNotepadUsage(entry.approxNotepadBytes);

      if (serverDiff.byteLength <= MAX_CHUNK_BYTES) {
        socket.emit('notepad:sync', {
          roomCode: code,
          update: Buffer.from(serverDiff),
          serverStateVector: Buffer.from(serverStateVector),
          usage,
        });
      } else {
        // Send initial empty sync envelope + chunked state so even large drawings sync safely
        socket.emit('notepad:sync', {
          roomCode: code,
          update: Buffer.alloc(0),
          serverStateVector: Buffer.from(serverStateVector),
          usage,
        });
        emitPossiblyChunked(socket, 'notepad:yjs', code, serverDiff);
      }

      ack?.({ ok: true, usage });
    });

    socket.on('notepad:yjs:update', ({ roomCode, update } = {}, ack) => {
      const code = String(roomCode || '');
      if (!code || socket.data.roomCode !== code) {
        ack?.({ ok: false, error: 'Not in room.' });
        return;
      }

      const entry = activeRooms.get(code);
      if (!getAuthorizedRoomClient(entry, socket)) {
        ack?.({ ok: false, error: 'Not authorized for this room.' });
        return;
      }

      const rl = checkSocketLimit('notepad:yjs', YJS_RATE_MAX, YJS_RATE_WINDOW_MS);
      if (!rl.allowed) {
        socket.emit('notepad:limit-error', {
          roomCode: code,
          code: 'NOTEPAD_RATE_LIMITED',
          reason: 'Too many rapid notepad edits — resyncing your notepad automatically.',
          retryAfterMs: rl.retryAfterMs,
          usage: buildNotepadUsage(entry.approxNotepadBytes),
        });
        ack?.({ ok: false, code: 'NOTEPAD_RATE_LIMITED', retryAfterMs: rl.retryAfterMs });
        return;
      }

      const bytes = toUint8Array(update);
      if (!bytes || bytes.length === 0) {
        ack?.({ ok: true });
        return;
      }

      if (bytes.byteLength > MAX_YJS_UPDATE_BYTES) {
        socket.emit('notepad:limit-error', {
          roomCode: code,
          code: 'NOTEPAD_UPDATE_TOO_LARGE',
          reason: 'Use chunked sync for notepad updates over 64 KB.',
          usage: buildNotepadUsage(entry.approxNotepadBytes),
        });
        ack?.({ ok: false, code: 'NOTEPAD_UPDATE_TOO_LARGE' });
        return;
      }

      const applied = applyNotepadYjsBytes(code, entry, bytes);
      ack?.({ ok: applied, usage: buildNotepadUsage(entry.approxNotepadBytes) });
    });

    socket.on('notepad:yjs:chunk', ({ roomCode, transferId, index, total, chunk } = {}, ack) => {
      const code = String(roomCode || '');
      if (!code || socket.data.roomCode !== code) {
        ack?.({ ok: false, error: 'Not in room.' });
        return;
      }

      const entry = activeRooms.get(code);
      if (!getAuthorizedRoomClient(entry, socket)) {
        ack?.({ ok: false, error: 'Not authorized for this room.' });
        return;
      }

      const rl = checkSocketLimit('notepad:yjs', YJS_RATE_MAX, YJS_RATE_WINDOW_MS);
      if (!rl.allowed) {
        socket.emit('notepad:limit-error', {
          roomCode: code,
          code: 'NOTEPAD_RATE_LIMITED',
          reason: 'Too many rapid notepad edits — resyncing your notepad automatically.',
          retryAfterMs: rl.retryAfterMs,
          usage: buildNotepadUsage(entry.approxNotepadBytes),
        });
        ack?.({ ok: false, code: 'NOTEPAD_RATE_LIMITED', retryAfterMs: rl.retryAfterMs });
        return;
      }

      cleanupExpiredTransfers();
      const id = String(transferId || '').slice(0, 64);
      const totalNum = Number(total);
      const idxNum = Number(index);
      const bytes = toUint8Array(chunk);
      if (
        !id ||
        !Number.isInteger(totalNum) ||
        totalNum < 1 ||
        totalNum > MAX_CHUNKS_PER_TRANSFER ||
        !Number.isInteger(idxNum) ||
        idxNum < 0 ||
        idxNum >= totalNum ||
        !bytes ||
        bytes.byteLength === 0 ||
        bytes.byteLength > MAX_CHUNK_BYTES
      ) {
        ack?.({ ok: false, code: 'INVALID_CHUNK', error: 'Invalid notepad sync chunk.' });
        return;
      }

      const key = `notepad:${id}`;
      let tr = pendingTransfers.get(key);
      if (!tr) {
        tr = {
          total: totalNum,
          parts: new Array(totalNum).fill(null),
          received: 0,
          totalBytes: 0,
          startedAt: Date.now(),
        };
        pendingTransfers.set(key, tr);
      }

      if (!tr.parts[idxNum]) {
        tr.parts[idxNum] = Buffer.from(bytes);
        tr.received += 1;
        tr.totalBytes += bytes.byteLength;
      }

      if (tr.totalBytes > MAX_NOTEPAD_DOC_BYTES) {
        pendingTransfers.delete(key);
        const usage = buildNotepadUsage(entry.approxNotepadBytes);
        socket.emit('notepad:limit-error', {
          roomCode: code,
          code: 'NOTEPAD_DOC_TOO_LARGE',
          reason:
            'Shared Notepad reached its 512 KB limit — trim notes or remove old shapes to keep saving. Your code editor continues syncing normally.',
          usage,
        });
        ack?.({ ok: false, code: 'NOTEPAD_DOC_TOO_LARGE', usage });
        return;
      }

      if (tr.received < tr.total) {
        ack?.({ ok: true, complete: false });
        return;
      }

      pendingTransfers.delete(key);
      const full = Buffer.concat(tr.parts);
      const applied = applyNotepadYjsBytes(code, entry, new Uint8Array(full));
      ack?.({
        ok: applied,
        complete: true,
        usage: buildNotepadUsage(entry.approxNotepadBytes),
      });
    });

    // Relay y-monaco awareness updates (live colored cursors + selections)
    socket.on('awareness:update', ({ roomCode, update, clientId } = {}) => {
      const code = String(roomCode || '');
      if (!code || socket.data.roomCode !== code) return;

      const rl = checkSocketLimit(
        'awareness:update',
        AWARENESS_RATE_MAX,
        AWARENESS_RATE_WINDOW_MS
      );
      if (!rl.allowed) return;

      const entry = activeRooms.get(code);
      const client = entry?.clients.get(socket.id);
      if (!entry || !client) return;

      if (clientId != null) {
        client.awarenessClientId = clientId;
      }

      const bytes = toUint8Array(update);
      if (!bytes || bytes.length === 0 || bytes.byteLength > MAX_AWARENESS_UPDATE_BYTES) {
        return;
      }

      socket.to(code).emit('awareness:update', {
        roomCode: code,
        update: Buffer.from(bytes),
      });
    });

    // Either person can open/close the shared notepad; notify partner
    socket.on('notepad:toggle', ({ roomCode, open } = {}) => {
      const code = String(roomCode || '');
      if (!code || socket.data.roomCode !== code) return;

      if (!checkSocketLimit('control', CONTROL_RATE_MAX, CONTROL_RATE_WINDOW_MS).allowed) {
        return;
      }

      const entry = activeRooms.get(code);
      const client = entry?.clients.get(socket.id);
      if (!entry || !client) return;

      entry.notepadOpen = Boolean(open);
      socket.to(code).emit('notepad:toggled', {
        open: entry.notepadOpen,
        byName: client.name,
      });
    });

    // Either person can switch the shared room language (JS / C++ / Java)
    socket.on('room:language', ({ roomCode, language } = {}) => {
      const code = String(roomCode || '');
      if (!code || socket.data.roomCode !== code) return;

      if (!checkSocketLimit('control', CONTROL_RATE_MAX, CONTROL_RATE_WINDOW_MS).allowed) {
        return;
      }

      const entry = activeRooms.get(code);
      const client = entry?.clients.get(socket.id);
      if (!entry || !client) return;

      const cleanLang = String(language || '').trim().toLowerCase();
      if (!ALLOWED_ROOM_LANGUAGES.has(cleanLang)) return;

      entry.language = cleanLang;
      socket.to(code).emit('room:language', {
        language: cleanLang,
        byName: client.name,
      });
      scheduleRoomPersist(code);
    });

    // Show the other person's Run/Submit status (never touches solo Attempt status!)
    socket.on('run:status', ({ roomCode, mode, state, passedCount, totalCount, runtimeMs, summary } = {}) => {
      const code = String(roomCode || '');
      if (!code || socket.data.roomCode !== code) return;

      if (!checkSocketLimit('control', CONTROL_RATE_MAX, CONTROL_RATE_WINDOW_MS).allowed) {
        return;
      }

      const entry = activeRooms.get(code);
      const client = entry?.clients.get(socket.id);
      if (!entry || !client) return;

      const payload = {
        userId: client.userId,
        name: client.name,
        color: client.color,
        mode: mode === 'submit' ? 'submit' : 'run',
        state: String(state || 'done').slice(0, 32),
        passedCount: Number.isFinite(passedCount) ? passedCount : null,
        totalCount: Number.isFinite(totalCount) ? totalCount : null,
        runtimeMs: Number.isFinite(runtimeMs) ? runtimeMs : null,
        summary: String(summary || '').slice(0, 160),
        at: new Date().toISOString(),
      };

      entry.lastRunStatus = payload;
      socket.to(code).emit('run:status', payload);
    });

    // Explicit save button for shared notepad -> flushes immediately to both histories
    socket.on('room:save-now', async ({ roomCode } = {}, ack) => {
      const code = String(roomCode || '');
      if (!code || socket.data.roomCode !== code) {
        ack?.({ ok: false, error: 'Not in room.' });
        return;
      }
      if (!checkSocketLimit('control', CONTROL_RATE_MAX, CONTROL_RATE_WINDOW_MS).allowed) {
        ack?.({ ok: false, error: 'Too many save requests. Please wait a moment.' });
        return;
      }
      try {
        await persistActiveRoom(code);
        ack?.({ ok: true, savedAt: new Date().toISOString() });
      } catch (err) {
        ack?.({ ok: false, error: err.message });
      }
    });

    // =========================================================================
    // WebRTC 1-on-1 Call Signaling (strictly between host and active guest)
    // Nothing is recorded or persisted. Neither peer connects or receives offers
    // until both have explicitly joined via `call:join`.
    // =========================================================================
    socket.on('call:join', ({ roomCode, micOn = false, camOn = false } = {}, ack) => {
      const code = String(roomCode || '');
      if (!code || socket.data.roomCode !== code) {
        ack?.({ ok: false, error: 'Not authorized for this room.' });
        return;
      }
      if (!checkSocketLimit('control', CONTROL_RATE_MAX, CONTROL_RATE_WINDOW_MS).allowed) {
        ack?.({ ok: false, error: 'Too many call actions. Please wait a moment.' });
        return;
      }

      const entry = activeRooms.get(code);
      const client = getAuthorizedRoomClient(entry, socket);
      if (!entry || !client) {
        ack?.({ ok: false, error: 'Only the two room members can join the call.' });
        return;
      }

      entry.callPeers.set(client.userId, {
        socketId: socket.id,
        userId: client.userId,
        name: client.name,
        role: client.role,
        color: client.color,
        micOn: Boolean(micOn),
        camOn: Boolean(camOn),
      });

      const peers = buildCallPeersList(entry);
      io.to(code).emit('call:state', { peers });
      socket.to(code).emit('call:peer-joined', {
        userId: client.userId,
        name: client.name,
        role: client.role,
        color: client.color,
        micOn: Boolean(micOn),
        camOn: Boolean(camOn),
      });

      ack?.({ ok: true, peers });
    });

    socket.on('call:leave', ({ roomCode } = {}, ack) => {
      const code = String(roomCode || '');
      if (!code || socket.data.roomCode !== code) {
        ack?.({ ok: false, error: 'Not in room.' });
        return;
      }
      const entry = activeRooms.get(code);
      const client = getAuthorizedRoomClient(entry, socket);
      if (!entry || !client) {
        ack?.({ ok: false, error: 'Not authorized for this room.' });
        return;
      }

      const existingPeer = entry.callPeers.get(client.userId);
      if (existingPeer && existingPeer.socketId === socket.id) {
        entry.callPeers.delete(client.userId);
      }

      const peers = buildCallPeersList(entry);
      socket.to(code).emit('call:peer-left', {
        userId: client.userId,
        name: client.name,
      });
      io.to(code).emit('call:state', { peers });
      ack?.({ ok: true, peers });
    });

    socket.on('call:media-state', ({ roomCode, micOn = false, camOn = false } = {}) => {
      const code = String(roomCode || '');
      if (!code || socket.data.roomCode !== code) return;
      if (!checkSocketLimit('control', CONTROL_RATE_MAX, CONTROL_RATE_WINDOW_MS).allowed) {
        return;
      }

      const entry = activeRooms.get(code);
      const client = getAuthorizedRoomClient(entry, socket);
      if (!entry || !client) return;

      const peer = entry.callPeers.get(client.userId);
      if (!peer || peer.socketId !== socket.id) return;

      peer.micOn = Boolean(micOn);
      peer.camOn = Boolean(camOn);
      io.to(code).emit('call:state', { peers: buildCallPeersList(entry) });
    });

    socket.on('webrtc:signal', ({ roomCode, type, sdp, candidate } = {}, ack) => {
      const code = String(roomCode || '');
      if (!code || socket.data.roomCode !== code) {
        const err = {
          ok: false,
          code: 'UNAUTHORIZED',
          message: 'Only room members can exchange call signals.',
        };
        socket.emit('webrtc:error', err);
        ack?.(err);
        return;
      }

      const entry = activeRooms.get(code);
      const client = getAuthorizedRoomClient(entry, socket);
      if (!entry || !client) {
        const err = {
          ok: false,
          code: 'UNAUTHORIZED',
          message: 'Only the two room members can connect.',
        };
        socket.emit('webrtc:error', err);
        ack?.(err);
        return;
      }

      const rl = checkSocketLimit(
        'webrtc:signal',
        SIGNAL_RATE_MAX,
        SIGNAL_RATE_WINDOW_MS
      );
      if (!rl.allowed) {
        // Never silently drop a signal (including ICE candidates): always notify
        // the sender so the client can warn and recover cleanly via ICE restart.
        const err = {
          ok: false,
          code: 'RATE_LIMITED',
          signalType: String(type || ''),
          retryAfterMs: rl.retryAfterMs,
          message:
            'Call signaling hit the burst limit — retrying connection automatically.',
        };
        socket.emit('webrtc:error', err);
        ack?.(err);
        return;
      }

      const senderPeer = entry.callPeers.get(client.userId);
      if (!senderPeer || senderPeer.socketId !== socket.id) {
        const err = {
          ok: false,
          code: 'NOT_IN_CALL',
          message: 'Click Join call before sending call signals.',
        };
        socket.emit('webrtc:error', err);
        ack?.(err);
        return;
      }

      const cleanType = String(type || '').trim();
      if (!ALLOWED_SIGNAL_TYPES.has(cleanType)) {
        const err = {
          ok: false,
          code: 'INVALID_SIGNAL',
          message: 'Unsupported WebRTC signal type.',
        };
        socket.emit('webrtc:error', err);
        ack?.(err);
        return;
      }

      let sanitizedPayload;
      if (cleanType === 'offer' || cleanType === 'answer') {
        if (
          !sdp ||
          typeof sdp !== 'object' ||
          typeof sdp.sdp !== 'string' ||
          (sdp.type !== 'offer' && sdp.type !== 'answer')
        ) {
          const err = {
            ok: false,
            code: 'INVALID_SIGNAL',
            message: 'Invalid SDP payload.',
          };
          socket.emit('webrtc:error', err);
          ack?.(err);
          return;
        }
        sanitizedPayload = {
          type: cleanType,
          sdp: { type: sdp.type, sdp: sdp.sdp },
        };
      } else {
        if (!candidate || typeof candidate !== 'object' || typeof candidate.candidate !== 'string') {
          const err = {
            ok: false,
            code: 'INVALID_SIGNAL',
            message: 'Invalid ICE candidate payload.',
          };
          socket.emit('webrtc:error', err);
          ack?.(err);
          return;
        }
        sanitizedPayload = {
          type: 'ice',
          candidate: {
            candidate: candidate.candidate,
            sdpMid: candidate.sdpMid ?? null,
            sdpMLineIndex:
              typeof candidate.sdpMLineIndex === 'number'
                ? candidate.sdpMLineIndex
                : null,
            usernameFragment:
              typeof candidate.usernameFragment === 'string'
                ? candidate.usernameFragment
                : undefined,
          },
        };
      }

      const byteSize = Buffer.byteLength(JSON.stringify(sanitizedPayload), 'utf8');
      if (byteSize > MAX_SIGNAL_PAYLOAD_BYTES) {
        const err = {
          ok: false,
          code: 'SIGNAL_TOO_LARGE',
          message: 'WebRTC signal exceeded the 32 KB limit.',
        };
        socket.emit('webrtc:error', err);
        ack?.(err);
        return;
      }

      // Strictly relay ONLY to the other room member if they have ALSO clicked Join.
      let targetPeer = null;
      for (const peer of entry.callPeers.values()) {
        if (peer.userId !== client.userId) {
          targetPeer = peer;
          break;
        }
      }

      if (!targetPeer) {
        ack?.({ ok: true, relayed: false });
        return;
      }

      io.to(targetPeer.socketId).emit('webrtc:signal', {
        roomCode: code,
        fromUserId: client.userId,
        fromRole: client.role,
        ...sanitizedPayload,
      });
      ack?.({ ok: true, relayed: true });
    });

    // =========================================================================
    // Plain-Text Room Chat (persisted for refreshes; wiped on guest change)
    // =========================================================================
    socket.on('chat:send', async ({ roomCode, text } = {}, ack) => {
      const code = String(roomCode || '');
      if (!code || socket.data.roomCode !== code) {
        const err = { ok: false, code: 'UNAUTHORIZED', error: 'Not in room.' };
        socket.emit('chat:error', err);
        ack?.(err);
        return;
      }

      const entry = activeRooms.get(code);
      const client = getAuthorizedRoomClient(entry, socket);
      if (!entry || !client) {
        const err = {
          ok: false,
          code: 'UNAUTHORIZED',
          error: 'Only the two room members can send messages.',
        };
        socket.emit('chat:error', err);
        ack?.(err);
        return;
      }

      const rl = checkSocketLimit('chat:send', CHAT_RATE_MAX, CHAT_RATE_WINDOW_MS);
      if (!rl.allowed) {
        const err = {
          ok: false,
          code: 'RATE_LIMITED',
          retryAfterMs: rl.retryAfterMs,
          error: 'Sending messages too fast. Please wait a few seconds.',
        };
        socket.emit('chat:error', err);
        ack?.(err);
        return;
      }

      const cleanText = sanitizePlainChatText(text);
      if (!cleanText) {
        const err = {
          ok: false,
          code: 'EMPTY_MESSAGE',
          error: 'Message cannot be empty.',
        };
        socket.emit('chat:error', err);
        ack?.(err);
        return;
      }
      if (cleanText.length > MAX_CHAT_TEXT_LEN) {
        const err = {
          ok: false,
          code: 'MESSAGE_TOO_LONG',
          error: `Message must be ${MAX_CHAT_TEXT_LEN} characters or fewer.`,
        };
        socket.emit('chat:error', err);
        ack?.(err);
        return;
      }

      const message = {
        id: crypto.randomUUID(),
        senderId: client.userId,
        senderName: client.name,
        senderColor: client.color,
        text: cleanText,
        createdAt: new Date().toISOString(),
      };

      entry.chatMessages.push(message);
      if (entry.chatMessages.length > MAX_CHAT_HISTORY) {
        entry.chatMessages = entry.chatMessages.slice(-MAX_CHAT_HISTORY);
      }

      const dbUpdate = {
        $push: {
          chatMessages: {
            $each: [
              {
                ...message,
                createdAt: new Date(message.createdAt),
              },
            ],
            $slice: -MAX_CHAT_HISTORY,
          },
        },
      };
      if (entry.guestId && !entry.chatGuestId) {
        entry.chatGuestId = entry.guestId;
        dbUpdate.$set = { chatGuestId: entry.guestId };
      }

      try {
        await StudyRoom.updateOne({ _id: entry.roomId }, dbUpdate);
      } catch (err) {
        console.error(`[StudyRoom] Failed to save chat message in ${code}:`, err.message);
      }

      io.to(code).emit('chat:message', { roomCode: code, message });
      ack?.({ ok: true, message });
    });

    socket.on('disconnect', () => {
      leaveCurrentRoom();
    });
  });

  return io;
}
