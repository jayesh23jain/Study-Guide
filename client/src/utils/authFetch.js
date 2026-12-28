/**
 * Centralized JWT storage and authenticated fetch wrapper.
 * Automatically attaches `Authorization: Bearer <token>` and triggers the
 * in-place SessionExpiredModal on 401 token errors WITHOUT navigating away
 * so code in Monaco Editor is never lost.
 */

const TOKEN_STORAGE_KEY = 'study_guide_jwt';

/**
 * Returns the browser's current local calendar date as YYYY-MM-DD (never UTC).
 */
export function getLocalDateKey(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

let onSessionExpiredCallback = null;

export function getStoredToken() {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function setStoredToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
    else localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage errors in restricted environments
  }
}

export function clearStoredToken() {
  setStoredToken('');
}

export function registerSessionExpiredHandler(handler) {
  onSessionExpiredCallback = handler;
}

export function notifySessionExpired(message) {
  clearStoredToken();
  onSessionExpiredCallback?.(
    message || 'Your login session has expired. Please log in again.'
  );
}

export async function authFetch(url, options = {}) {
  const token = getStoredToken();
  const headers = new Headers(options.headers || {});

  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (!headers.has('X-Local-Date')) {
    headers.set('X-Local-Date', getLocalDateKey());
  }

  const response = await fetch(url, {
    ...options,
    headers,
  });

  // Only treat HTTP 401 as an expired user login session when the server
  // indicates a user-auth error (never on upstream AI provider key errors).
  if (response.status === 401 && token) {
    try {
      const cloned = response.clone();
      const data = await cloned.json();
      const code = String(data?.code || '');
      const isUpstreamAiError =
        code === 'GROQ_AUTH_ERROR' || code === 'INVALID_API_KEY';
      if (!isUpstreamAiError) {
        notifySessionExpired(data?.error);
      }
    } catch {
      notifySessionExpired();
    }
  }

  return response;
}
