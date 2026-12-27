/**
 * Lightweight zero-dependency burst rate limiter for auth and AI routes.
 * Works with `app.set('trust proxy', 1)` behind Render/reverse proxies.
 * Returns HTTP 429 with `Retry-After` header and a clear human-readable message.
 */

function formatWait(seconds) {
  if (seconds < 60) {
    return `${seconds} second${seconds === 1 ? '' : 's'}`;
  }
  const mins = Math.ceil(seconds / 60);
  return `${mins} minute${mins === 1 ? '' : 's'}`;
}

export function createRateLimiter({
  windowMs,
  max,
  keyPrefix = 'rl',
  keyGenerator = (req) => req.ip || req.socket?.remoteAddress || 'unknown',
  message = 'Too many requests. Please try again later.',
} = {}) {
  const hits = new Map(); // key -> { count, resetAt }

  // Periodically prune expired entries without preventing Node from exiting
  const pruneTimer = setInterval(() => {
    const now = Date.now();
    for (const [k, entry] of hits.entries()) {
      if (now >= entry.resetAt) hits.delete(k);
    }
  }, Math.max(windowMs, 60_000));
  pruneTimer.unref?.();

  function middleware(req, res, next) {
    const now = Date.now();
    const rawKey = String(keyGenerator(req) || 'unknown');
    const key = `${keyPrefix}:${rawKey}`;

    let entry = hits.get(key);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }

    entry.count += 1;

    if (entry.count > max) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((entry.resetAt - now) / 1000)
      );
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        error: `${message} Please try again in ${formatWait(retryAfterSeconds)}.`,
        code: 'RATE_LIMITED',
        retryAfterSeconds,
      });
    }

    return next();
  }

  middleware._resetForTests = () => hits.clear();
  return middleware;
}

const userOrIpKey = (req) =>
  req.user?._id ? `user:${req.user._id}` : `ip:${req.ip || 'unknown'}`;

export const loginRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10,
  keyPrefix: 'auth-login',
  message: 'Too many login attempts.',
});

export const signupRateLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 5,
  keyPrefix: 'auth-signup',
  message: 'Too many signup attempts from this network.',
});

export const groqRateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000, // 5 minutes
  max: 15,
  keyPrefix: 'ai-groq',
  keyGenerator: userOrIpKey,
  message: 'Too many hint/explanation requests in a short time.',
});

export const geminiRateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000, // 5 minutes
  max: 15,
  keyPrefix: 'ai-gemini',
  keyGenerator: userOrIpKey,
  message: 'Too many import/test-generation requests in a short time.',
});

export const roomRateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000, // 5 minutes
  max: 30,
  keyPrefix: 'study-rooms',
  keyGenerator: userOrIpKey,
  message: 'Too many study room actions in a short time.',
});

export const problemWriteRateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000, // 5 minutes
  max: 30,
  keyPrefix: 'problem-writes',
  keyGenerator: userOrIpKey,
  message: 'Too many problem updates in a short time.',
});

export const attemptWriteRateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000, // 5 minutes
  max: 90,
  keyPrefix: 'attempt-writes',
  keyGenerator: userOrIpKey,
  message: 'Too many attempt saves in a short time.',
});
