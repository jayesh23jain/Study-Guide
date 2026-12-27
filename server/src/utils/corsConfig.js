/**
 * Shared CORS origin allowlist for Express and Socket.IO.
 * Never reflects arbitrary untrusted origins (`origin: true`).
 * - If CLIENT_ORIGIN is configured (comma-separated), only those origins are allowed.
 * - In production without CLIENT_ORIGIN, returns `false` (same-origin requests work
 *   without CORS headers; cross-origin requests are rejected).
 * - In local development without CLIENT_ORIGIN, allows only the Vite dev server.
 */
export function parseAllowedOrigins() {
  const raw = (process.env.CLIENT_ORIGIN || '').trim();
  if (raw) {
    const list = raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return list.length === 1 ? list[0] : list;
  }

  if (process.env.NODE_ENV === 'production') {
    return false;
  }

  return ['http://localhost:5173', 'http://127.0.0.1:5173'];
}

export function createCorsOriginChecker() {
  return function checkOrigin(origin, callback) {
    // Non-browser clients or same-origin requests without an Origin header
    if (!origin) {
      return callback(null, true);
    }

    const allowed = parseAllowedOrigins();
    if (allowed === false) {
      return callback(null, false);
    }
    if (Array.isArray(allowed)) {
      return callback(null, allowed.includes(origin));
    }
    return callback(null, origin === allowed);
  };
}
