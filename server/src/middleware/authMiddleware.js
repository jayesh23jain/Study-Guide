import jwt from 'jsonwebtoken';

function getJwtSecret() {
  const secret = (process.env.JWT_SECRET || '').trim();
  if (!secret) {
    throw new Error('JWT_SECRET is not configured in server/.env');
  }
  return secret;
}

export function signAuthToken(user) {
  return jwt.sign(
    {
      sub: String(user._id),
      email: user.email,
      name: user.name,
    },
    getJwtSecret(),
    { expiresIn: '7d' }
  );
}

function parseBearerToken(req) {
  const header = String(req.headers.authorization || '');
  if (!header.startsWith('Bearer ')) return null;
  return header.slice(7).trim() || null;
}

/**
 * Attaches req.user when a valid Bearer JWT is present; leaves req.user = null
 * for unauthenticated visitors so public sample routes keep working.
 */
export function optionalAuth(req, _res, next) {
  const token = parseBearerToken(req);
  if (!token) {
    req.user = null;
    return next();
  }

  try {
    const payload = jwt.verify(token, getJwtSecret());
    req.user = {
      _id: payload.sub,
      email: payload.email,
      name: payload.name,
    };
  } catch (err) {
    req.user = null;
    req.authError =
      err.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN';
  }

  next();
}

/**
 * Blocks unauthenticated requests with HTTP 401 and a clear machine-readable
 * `code` (`TOKEN_EXPIRED` vs `AUTH_REQUIRED`) so the frontend can ask the user
 * to log in again without losing their code in Monaco Editor.
 */
export function requireAuth(req, res, next) {
  const token = parseBearerToken(req);
  if (!token) {
    return res.status(401).json({
      error: 'Please log in to continue.',
      code: 'AUTH_REQUIRED',
    });
  }

  try {
    const payload = jwt.verify(token, getJwtSecret());
    req.user = {
      _id: payload.sub,
      email: payload.email,
      name: payload.name,
    };
    return next();
  } catch (err) {
    const expired = err.name === 'TokenExpiredError';
    return res.status(401).json({
      error: expired
        ? 'Your login session has expired. Please log in again.'
        : 'Invalid login session. Please log in again.',
      code: expired ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN',
    });
  }
}
