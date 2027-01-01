import crypto from 'crypto';
import * as Y from 'yjs';
import Problem from '../models/Problem.js';
import StudyRoom from '../models/StudyRoom.js';
import Attempt from '../models/Attempt.js';
import { getRtcConfig } from '../utils/rtcConfig.js';
import {
  clearActiveRoomChat,
  closeAndDeleteActiveRoom,
  flushRoomToDb,
  kickGuestFromRoom,
  migrateActiveRoomCode,
} from '../realtime/studySocket.js';

function canHostProblem(problem, userId) {
  if (!problem || problem.isEasierProblem) return false;
  if (problem.source === 'sample') return true;
  return Boolean(problem.owner && String(problem.owner) === String(userId));
}

async function generateUniqueRoomCode() {
  for (let i = 0; i < 6; i++) {
    const code = crypto.randomBytes(8).toString('hex');
    const exists = await StudyRoom.exists({ roomCode: code });
    if (!exists) return code;
  }
  return crypto.randomBytes(12).toString('hex');
}

function buildSafeRoomProblemPayload(problem) {
  const allTests = problem.tests || [];
  const seedTests = problem.seedTests || [];
  const examples = allTests.filter((t) => t.isExample);

  // Scoped strictly to THIS single problem's runner fields — never includes
  // host owner ID, host's attempts, notes, hints, explanations, or other problems.
  return {
    slug: problem.slug,
    title: problem.title,
    difficulty: problem.difficulty,
    statement: problem.statement,
    source: problem.source,
    functionName: problem.functionName,
    params: problem.params || [],
    returnType: problem.returnType || '',
    starterCode: problem.starterCode || '',
    constraints: problem.constraints || [],
    examples,
    tests: allTests,
    seedTests,
    tierWarnings: problem.tierWarnings || [],
    totalTests: allTests.length + seedTests.length,
    // Browser Web Worker runner executes referenceSolution/inputGenerator locally (never on server)
    referenceSolution: problem.referenceSolution || '',
    inputGenerator: problem.inputGenerator || '',
    anyOrder: Boolean(problem.anyOrder),
    verificationStatus: problem.verificationStatus,
    verificationNote: problem.verificationNote || '',
  };
}

/**
 * POST /api/rooms
 * Creates a new two-person study room for a problem the logged-in user owns or a sample.
 */
export async function createRoom(req, res, next) {
  try {
    const slug = String(req.body?.problemSlug || '').toLowerCase().trim();
    if (!slug) {
      return res.status(400).json({ error: 'problemSlug is required.' });
    }

    const problem = await Problem.findOne({ slug }).lean();
    if (!canHostProblem(problem, req.user._id)) {
      return res.status(404).json({ error: `Problem "${slug}" not found.` });
    }

    const ALLOWED_ROOM_LANGS = new Set(['javascript', 'cpp', 'java']);
    const requestedLang = String(req.body?.language || 'javascript').trim().toLowerCase();
    const roomLanguage = ALLOWED_ROOM_LANGS.has(requestedLang) ? requestedLang : 'javascript';
    const roomCode = await generateUniqueRoomCode();
    const initialCode = String(
      typeof req.body?.starterCode === 'string' && req.body.starterCode.length <= 20000
        ? req.body.starterCode
        : problem.starterCode || ''
    ).replace(/\r\n|\r/g, '\n');

    // Initialize Yjs CRDT state with starterCode so first sync is immediately consistent
    const ydoc = new Y.Doc();
    if (initialCode) {
      ydoc.getText('code').insert(0, initialCode);
    }
    const yjsState = Buffer.from(Y.encodeStateAsUpdate(ydoc));
    ydoc.destroy();

    const created = await StudyRoom.create({
      roomCode,
      problem: problem._id,
      host: req.user._id,
      guest: null,
      revokedUsers: [],
      language: roomLanguage,
      yjsState,
      codeText: initialCode,
      notepadText: '',
      lastSyncedAt: new Date(),
    });

    res.status(201).json({
      room: {
        roomCode: created.roomCode,
        problemSlug: problem.slug,
        problemTitle: problem.title,
        language: created.language,
        role: 'host',
        createdAt: created.createdAt,
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/rooms
 * Lists ONLY study rooms where the logged-in user is host or current guest.
 */
export async function listMyRooms(req, res, next) {
  try {
    const rooms = await StudyRoom.find({
      $or: [{ host: req.user._id }, { guest: req.user._id }],
    })
      .select('roomCode problem host guest notepadText updatedAt createdAt')
      .populate('problem', 'title difficulty source')
      .populate('host', 'name')
      .populate('guest', 'name')
      .sort({ updatedAt: -1 })
      .limit(20)
      .lean();

    const formatted = rooms
      .filter((r) => r.problem)
      .map((r) => {
        const isHost = String(r.host._id) === String(req.user._id);
        return {
          roomCode: r.roomCode,
          role: isHost ? 'host' : 'guest',
          problemTitle: r.problem.title,
          problemDifficulty: r.problem.difficulty,
          hostName: r.host?.name || 'Host',
          guestName: r.guest?.name || null,
          hasNotepad: Boolean(String(r.notepadText || '').trim()),
          updatedAt: r.updatedAt,
        };
      });

    res.json({ rooms: formatted });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/rooms/:roomCode
 * Loads room metadata + the single scoped problem for the host or guest.
 * Atomically claims the guest seat if open; rejects a 3rd user or a removed guest (403).
 */
export async function getRoomByCode(req, res, next) {
  try {
    const roomCode = String(req.params.roomCode || '').trim();
    if (!roomCode) {
      return res.status(400).json({ error: 'roomCode is required.' });
    }

    let room = await StudyRoom.findOne({ roomCode })
      .populate('problem')
      .populate('host', 'name')
      .populate('guest', 'name');

    if (!room || !room.problem) {
      return res.status(404).json({ error: 'This link is no longer valid.' });
    }

    const userId = String(req.user._id);
    const isRevoked = (room.revokedUsers || []).some(
      (id) => String(id) === userId
    );
    if (isRevoked) {
      return res.status(403).json({
        error: 'You were removed from this study room by the host.',
        code: 'ROOM_REVOKED',
      });
    }

    const hostId = String(room.host._id);
    const guestId = room.guest ? String(room.guest._id) : null;
    let role = null;

    if (userId === hostId) {
      role = 'host';
    } else if (guestId && userId === guestId) {
      role = 'guest';
    } else if (!guestId) {
      // If a different guest is claiming the seat, wipe any leftover chat from
      // a prior guest so a new guest can never see old messages.
      const isDifferentGuest =
        Boolean(room.chatGuestId) && String(room.chatGuestId) !== userId;
      const claimUpdate = isDifferentGuest
        ? {
            $set: {
              guest: req.user._id,
              chatGuestId: req.user._id,
              chatMessages: [],
            },
          }
        : {
            $set: {
              guest: req.user._id,
              chatGuestId: req.user._id,
            },
          };

      const claimed = await StudyRoom.findOneAndUpdate(
        {
          _id: room._id,
          guest: null,
          host: { $ne: req.user._id },
          revokedUsers: { $ne: req.user._id },
        },
        claimUpdate,
        { returnDocument: 'after' }
      )
        .populate('problem')
        .populate('host', 'name')
        .populate('guest', 'name');

      if (!claimed) {
        return res.status(403).json({
          error: 'This study room is already full (maximum 2 people).',
          code: 'ROOM_FULL',
        });
      }
      if (isDifferentGuest) {
        clearActiveRoomChat(room.roomCode, 'New guest joined — chat cleared.');
      }
      room = claimed;
      role = 'guest';
    } else {
      return res.status(403).json({
        error: 'This study room is already full (maximum 2 people).',
        code: 'ROOM_FULL',
      });
    }

    res.json({
      room: {
        roomCode: room.roomCode,
        role,
        language: room.language || 'javascript',
        host: { _id: String(room.host._id), name: room.host.name },
        guest: room.guest
          ? { _id: String(room.guest._id), name: room.guest.name }
          : null,
        updatedAt: room.updatedAt,
      },
      rtcConfig: getRtcConfig(),
      problem: buildSafeRoomProblemPayload(room.problem),
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/rooms/:roomCode/remove-guest
 * Host-only: immediately removes the guest, revokes their access to this room,
 * and kicks their live Socket.IO session. Optionally rotates the room link too.
 */
export async function removeGuest(req, res, next) {
  try {
    const roomCode = String(req.params.roomCode || '').trim();
    const rotateLink = Boolean(req.body?.rotateLink);

    const room = await StudyRoom.findOne({ roomCode });
    if (!room) {
      return res.status(404).json({ error: 'Study room not found.' });
    }

    if (String(room.host) !== String(req.user._id)) {
      return res
        .status(403)
        .json({ error: 'Only the host can remove a guest from the room.' });
    }

    // Flush latest Yjs state before kicking/rotating so no host edits are lost
    await flushRoomToDb(roomCode);

    const removedGuestId = room.guest ? String(room.guest) : null;
    let nextRoomCode = room.roomCode;

    if (rotateLink) {
      // Atomic update: invalidate old roomCode, vacate guest seat, clear
      // revokedUsers, and wipe old chat messages so any new guest starts fresh.
      nextRoomCode = await generateUniqueRoomCode();
      await StudyRoom.findOneAndUpdate(
        { _id: room._id },
        {
          $set: {
            roomCode: nextRoomCode,
            guest: null,
            revokedUsers: [],
            chatMessages: [],
            chatGuestId: null,
          },
        },
        { returnDocument: 'after' }
      );
    } else if (removedGuestId) {
      // Removing a guest without changing the link blocks them from rejoining
      // that same link and clears the old chat immediately.
      await StudyRoom.findOneAndUpdate(
        { _id: room._id },
        {
          $set: {
            guest: null,
            chatMessages: [],
            chatGuestId: null,
          },
          $addToSet: { revokedUsers: room.guest },
        },
        { returnDocument: 'after' }
      );
    }

    if (removedGuestId) {
      kickGuestFromRoom(roomCode, removedGuestId);
    } else if (rotateLink) {
      clearActiveRoomChat(roomCode, 'Room link rotated — chat cleared.');
    }

    if (rotateLink && nextRoomCode !== roomCode) {
      await migrateActiveRoomCode(roomCode, nextRoomCode);
      // Keep host's History entry pointing at the new room link (never update removed guest's!)
      await Attempt.updateMany(
        { user: room.host, studyRoomCode: roomCode },
        { $set: { studyRoomCode: nextRoomCode } }
      );
    }

    res.json({
      removed: Boolean(removedGuestId),
      roomCode: nextRoomCode,
      guest: null,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/rooms/:roomCode/rotate-link
 * Host-only: creates a brand-new room link (invalidating the old URL immediately).
 * If a guest is currently in the room, removes and disconnects them as well so
 * the new link is a clean invite for a new partner.
 */
export async function rotateRoomLink(req, res, next) {
  req.body = { ...(req.body || {}), rotateLink: true };
  return removeGuest(req, res, next);
}

/**
 * DELETE /api/rooms/:roomCode
 * Host-only: permanently deletes the study room, invalidates the link, and
 * immediately disconnects any connected guest. Saved shared notepads in
 * either user's History are preserved.
 */
export async function deleteRoom(req, res, next) {
  try {
    const roomCode = String(req.params.roomCode || '').trim();
    const room = await StudyRoom.findOne({ roomCode });

    if (!room) {
      return res.status(404).json({ error: 'Study room not found.' });
    }

    if (String(room.host) !== String(req.user._id)) {
      return res
        .status(403)
        .json({ error: 'Only the host can delete this study room.' });
    }

    // Flush any unsaved shared notepad edits to History before deleting the room
    await flushRoomToDb(roomCode);
    closeAndDeleteActiveRoom(roomCode);
    await StudyRoom.deleteOne({ _id: room._id });

    res.json({ deleted: true, roomCode });
  } catch (error) {
    next(error);
  }
}
