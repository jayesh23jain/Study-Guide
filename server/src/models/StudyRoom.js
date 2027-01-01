import mongoose from 'mongoose';

/**
 * Phase 9: Two-person Study Together room.
 * - Strictly 2 logged-in participants: host (creator) + guest (2nd user who joins).
 * - Persists encoded Yjs CRDT state (`yjsState`) containing both `Y.Text('code')`
 *   and `Y.Text('notepad')` so text survives refresh, reconnect, and server restarts.
 * - `revokedUsers` prevents a removed guest from rejoining on the same room link.
 */
const chatMessageSchema = new mongoose.Schema(
  {
    id: {
      type: String,
      required: true,
    },
    senderId: {
      type: String,
      required: true,
    },
    senderName: {
      type: String,
      required: true,
      maxlength: 80,
    },
    senderColor: {
      type: String,
      default: '#ff6b6b',
      maxlength: 20,
    },
    text: {
      type: String,
      required: true,
      maxlength: 500,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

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
    // Persisted Y.encodeStateAsUpdate(codeYdoc) binary snapshot (code editor)
    yjsState: {
      type: Buffer,
      default: null,
    },
    // Separate persisted Y.encodeStateAsUpdate(notepadYdoc) binary snapshot
    // (Tiptap rich text + Draw canvas) so notepad size never blocks code syncing.
    notepadYjsState: {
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
    // Backup of the original plain-text note preserved after one-time rich conversion
    notepadPlainBackup: {
      type: String,
      default: '',
    },
    // Validated read-only vector snapshot for History rendering (zero HTML)
    notepadDrawing: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    // Plain-text room chat (kept across refreshes for the same pair;
    // wiped whenever a guest is removed, link is rotated, or a new guest joins).
    chatMessages: {
      type: [chatMessageSchema],
      default: [],
    },
    chatGuestId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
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
