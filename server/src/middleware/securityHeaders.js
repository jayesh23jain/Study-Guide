/**
 * Security headers middleware for Express.
 *
 * Key design decision:
 * - The main app CSP NEVER includes `'unsafe-eval'`.
 * - Only `/sandbox.html` (which runs inside <iframe sandbox="allow-scripts">
 *   with an opaque `null` origin and `connect-src 'none'`) receives its own
 *   sandbox CSP allowing `'unsafe-eval'` inside Blob Workers, plus
 *   `X-Frame-Options: SAMEORIGIN` and `frame-ancestors 'self'` so our app can
 *   embed it while external sites cannot.
 */

export const SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' blob:",
  'worker-src blob:',
  "connect-src 'none'",
  "frame-ancestors 'self'",
].join('; ');

export const CPP_COMPILE_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:",
  'worker-src blob:',
  "connect-src 'none'",
  "frame-ancestors 'self'",
].join('; ');

export const CPP_EXEC_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:",
  'worker-src blob:',
  "connect-src 'none'",
  "frame-ancestors 'self'",
].join('; ');

export const JAVA_COMPILE_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:",
  'worker-src blob:',
  "connect-src 'none'",
  "frame-ancestors 'self'",
].join('; ');

export const JAVA_EXEC_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:",
  'worker-src blob:',
  "connect-src 'none'",
  "frame-ancestors 'self'",
].join('; ');

export const PYTHON_EXEC_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:",
  'worker-src blob:',
  "connect-src 'none'",
  "frame-ancestors 'self'",
].join('; ');

export const MAIN_APP_CSP = [
  "default-src 'self'",
  "script-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self' ws: wss:",
  "worker-src 'self' blob:",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ');

const RESTRICTED_PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=()';
const MAIN_APP_PERMISSIONS_POLICY = 'camera=(self), microphone=(self), geolocation=()';

const SANDBOX_CSP_BY_PATH = {
  '/sandbox.html': SANDBOX_CSP,
  '/cpp-compile-sandbox.html': CPP_COMPILE_SANDBOX_CSP,
  '/cpp-exec-sandbox.html': CPP_EXEC_SANDBOX_CSP,
  '/java-compile-sandbox.html': JAVA_COMPILE_SANDBOX_CSP,
  '/java-exec-sandbox.html': JAVA_EXEC_SANDBOX_CSP,
  '/python-exec-sandbox.html': PYTHON_EXEC_SANDBOX_CSP,
};

export function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');

  if (process.env.NODE_ENV === 'production') {
    res.setHeader(
      'Strict-Transport-Security',
      'max-age=31536000; includeSubDomains'
    );
  }

  const sandboxCsp = SANDBOX_CSP_BY_PATH[req.path];
  if (sandboxCsp) {
    // Code-execution sandboxes NEVER get camera or microphone access.
    res.setHeader('Permissions-Policy', RESTRICTED_PERMISSIONS_POLICY);
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Content-Security-Policy', sandboxCsp);
  } else if (req.path.startsWith('/api')) {
    res.setHeader('Permissions-Policy', RESTRICTED_PERMISSIONS_POLICY);
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', MAIN_APP_CSP);
  } else {
    // Main SPA shell allows same-origin camera & microphone for Study Room WebRTC calls.
    res.setHeader('Permissions-Policy', MAIN_APP_PERMISSIONS_POLICY);
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', MAIN_APP_CSP);
  }

  next();
}
