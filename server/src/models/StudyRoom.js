import mongoose from 'mongoose';

/**
 * Phase 9: Two-person Study Together room.
 * - Strictly 2 logged-in participants: host (creator) + guest (2nd user who joins).
 * - Persists encoded Yjs CRDT state (`yjsState`) containing both `Y.Text('code')`
 *   and `Y.Text('notepad')` so text survives refresh, reconnect, and server restarts.
 * - `revokedUsers` prevents a removed guest from rejoining on the same room link.
 */
const studyRoomSchema = new mongoose.Schema(
  {
    roomCode: {
      type: String,
      required: true,
      unique: true,
      index: true,
      trim: true,
    },
    problem: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Problem',
      required: true,
      index: true,
    },
    host: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    guest: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    revokedUsers: {
      type: [mongoose.Schema.Types.ObjectId],
      ref: 'User',
      default: [],
    },
    language: {
      type: String,
      enum: ['javascript', 'cpp', 'java', 'python'],
      default: 'javascript',
    },
    // Persisted Y.encodeStateAsUpdate(ydoc) binary snapshot
    yjsState: {
      type: Buffer,
      default: null,
    },
    codeText: {
      type: String,
      default: '',
    },
    notepadText: {
      type: String,
      default: '',
    },
    lastSyncedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: true }
);

studyRoomSchema.index({ host: 1, updatedAt: -1 });
studyRoomSchema.index({ guest: 1, updatedAt: -1 });

const StudyRoom = mongoose.model('StudyRoom', studyRoomSchema);

export default StudyRoom;
