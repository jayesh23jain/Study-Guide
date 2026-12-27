/**
 * Shared CORS origin allowlist for Express and Socket.IO.
 * Never reflects arbitrary untrusted origins (`origin: true`).
 * - If CLIENT_ORIGIN is configured (comma-separated), only those origins are allowed
 *   (trailing slashes are stripped so `https://app.onrender.com/` matches browser Origin).
 * - In production without CLIENT_ORIGIN, falls back to Render's automatic
 *   RENDER_EXTERNAL_URL if present; otherwise returns `false`.
 * - In local development without CLIENT_ORIGIN, allows only the Vite dev server.
 */
function normalizeOrigin(value) {
  return String(value || '')
    .trim()
    .replace(/\/+$/, '');
}

export function parseAllowedOrigins() {
  const raw = (process.env.CLIENT_ORIGIN || '').trim();
  if (raw) {
    const list = raw
      .split(',')
      .map(normalizeOrigin)
      .filter(Boolean);
    return list.length === 1 ? list[0] : list;
  }

  if (process.env.NODE_ENV === 'production') {
    const renderUrl = normalizeOrigin(process.env.RENDER_EXTERNAL_URL);
    return renderUrl || false;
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
    const cleanOrigin = normalizeOrigin(origin);
    if (Array.isArray(allowed)) {
      return callback(null, allowed.includes(cleanOrigin));
    }
    return callback(null, cleanOrigin === allowed);
  };
}
