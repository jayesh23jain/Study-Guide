/**
 * User-ID-scoped localStorage draft for unsaved code typed during `?revise=1`
 * so refreshing before the first Save/Submit never loses typed revision code
 * and never leaks between accounts.
 */

const PREFIX = 'study_guide_revise_code_v1';

function buildKey({ userId, slug, revisionKey }) {
  if (!userId || !slug || !revisionKey) return '';
  return `${PREFIX}:${String(userId)}:${String(slug)}:${String(revisionKey)}`;
}

export function readRevisionCodeDraft(params) {
  const key = buildKey(params);
  if (!key) return null;
  try {
    const val = localStorage.getItem(key);
    return typeof val === 'string' ? val : null;
  } catch {
    return null;
  }
}

export function saveRevisionCodeDraft(params, code) {
  const key = buildKey(params);
  if (!key) return;
  try {
    localStorage.setItem(key, String(code ?? ''));
  } catch {
    // Ignore storage quota / private-mode errors
  }
}

export function clearRevisionCodeDraft(params) {
  const key = buildKey(params);
  if (!key) return;
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore
  }
}
