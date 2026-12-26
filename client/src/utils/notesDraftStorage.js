/**
 * Per-user localStorage draft backup for Phase 5 "What I learned" notes.
 *
 * Isolation guarantee:
 * - Every draft key includes the authenticated `userId` so one account's
 *   draft can NEVER be displayed or synced under another account (even if a
 *   different user logs in inside the SessionExpiredModal).
 * - Every draft stores `updatedAt` (epoch ms) so loading a problem compares
 *   timestamps against the server's `notesUpdatedAt` and never silently
 *   overwrites newer notes saved on the server.
 */

const DRAFT_PREFIX = 'study_guide_notes_draft';

export function buildNotesDraftKey(userId, slug, attemptScope = 'active') {
  if (!userId || !slug) return null;
  const scope = attemptScope || 'active';
  return `${DRAFT_PREFIX}:${String(userId)}:${String(slug).toLowerCase()}:${scope}`;
}

export function saveNotesDraft(
  { userId, slug, attemptScope = 'active', text },
  storage = typeof localStorage !== 'undefined' ? localStorage : null
) {
  const key = buildNotesDraftKey(userId, slug, attemptScope);
  if (!key || !storage) return null;

  const record = {
    userId: String(userId),
    slug: String(slug).toLowerCase(),
    attemptScope: attemptScope || 'active',
    text: String(text ?? ''),
    updatedAt: Date.now(),
  };

  try {
    storage.setItem(key, JSON.stringify(record));
    return record;
  } catch {
    return null;
  }
}

export function readNotesDraft(
  { userId, slug, attemptScope = 'active' },
  storage = typeof localStorage !== 'undefined' ? localStorage : null
) {
  const key = buildNotesDraftKey(userId, slug, attemptScope);
  if (!key || !storage) return null;

  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    // Double-check userId match inside payload as defense-in-depth
    if (!parsed || String(parsed.userId) !== String(userId)) {
      return null;
    }
    if (typeof parsed.text !== 'string' || typeof parsed.updatedAt !== 'number') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearNotesDraft(
  { userId, slug, attemptScope = 'active' },
  storage = typeof localStorage !== 'undefined' ? localStorage : null
) {
  const key = buildNotesDraftKey(userId, slug, attemptScope);
  if (!key || !storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

/**
 * Resolves how a local draft should interact with server notes based on timestamps.
 *
 * Returns:
 * - { action: 'use-server' }               -> no draft, or draft matches server
 * - { action: 'use-draft', draft }         -> local draft is strictly newer than server
 * - { action: 'conflict', draft, serverNotes, serverUpdatedAtMs }
 *                                          -> server notes are newer/equal AND differ from draft;
 *                                             let the user explicitly choose!
 */
export function resolveNotesDraft({
  draft,
  serverNotes = '',
  serverUpdatedAt = null,
}) {
  if (!draft) {
    return { action: 'use-server' };
  }

  const normalizedServer = String(serverNotes || '');
  if (draft.text === normalizedServer) {
    return { action: 'use-server' };
  }

  const serverMs = serverUpdatedAt ? new Date(serverUpdatedAt).getTime() : 0;
  const validServerMs = Number.isFinite(serverMs) ? serverMs : 0;

  // If server has no saved notes timestamp yet, or draft is strictly newer -> safe to restore & sync
  if (validServerMs === 0 || draft.updatedAt > validServerMs) {
    return { action: 'use-draft', draft };
  }

  // Server notes are newer (or same timestamp) and different -> prompt user to choose!
  return {
    action: 'conflict',
    draft,
    serverNotes: normalizedServer,
    serverUpdatedAtMs: validServerMs,
  };
}
