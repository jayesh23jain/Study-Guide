/**
 * Centralized JWT storage and authenticated fetch wrapper.
 * Automatically attaches `Authorization: Bearer <token>` and triggers the
 * in-place SessionExpiredModal on 401 token errors WITHOUT navigating away
 * so code in Monaco Editor is never lost.
 */

const TOKEN_STORAGE_KEY = 'study_guide_jwt';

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

  const response = await fetch(url, {
    ...options,
    headers,
  });

  // If a request we sent WITH a token comes back 401, the login expired/invalidated.
  // Notify AuthContext to pop up the in-place re-login modal while keeping editor state intact!
  if (response.status === 401 && token) {
    try {
      const cloned = response.clone();
      const data = await cloned.json();
      notifySessionExpired(data?.error);
    } catch {
      notifySessionExpired();
    }
  }

  return response;
}
