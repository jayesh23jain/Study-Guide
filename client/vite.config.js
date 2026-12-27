import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const DEV_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' blob:",
  'worker-src blob:',
  "connect-src 'none'",
  "frame-ancestors 'self'",
].join('; ');

// Main-page CSP for Vite dev server: NEVER includes 'unsafe-eval'.
// ('unsafe-inline' is present in dev ONLY for Vite's @react-refresh preamble;
// production Express CSP omits both 'unsafe-inline' and 'unsafe-eval'.)
const DEV_MAIN_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net blob:",
  "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
  "font-src 'self' https://cdn.jsdelivr.net data:",
  "img-src 'self' data: blob:",
  "connect-src 'self' ws: wss: https://cdn.jsdelivr.net",
  "worker-src 'self' blob:",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ');

function securityHeadersDevPlugin() {
  return {
    name: 'study-guide-security-headers',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = String(req.url || '/').split('?')[0];
        // Let Express apply its own headers to proxied API & Socket.IO responses
        if (pathname.startsWith('/api') || pathname.startsWith('/socket.io')) {
          return next();
        }

        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
        res.setHeader(
          'Permissions-Policy',
          'camera=(), microphone=(), geolocation=()'
        );
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');

        if (pathname === '/sandbox.html') {
          res.setHeader('X-Frame-Options', 'SAMEORIGIN');
          res.setHeader('Content-Security-Policy', DEV_SANDBOX_CSP);
        } else {
          res.setHeader('X-Frame-Options', 'DENY');
          res.setHeader('Content-Security-Policy', DEV_MAIN_CSP);
        }

        return next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), securityHeadersDevPlugin()],
  resolve: {
    alias: {
      // Allows y-monaco to bind directly to the Monaco instance loaded by @monaco-editor/react
      'monaco-editor/esm/vs/editor/editor.api.js': path.resolve(
        __dirname,
        'src/utils/monacoApiShim.js'
      ),
    },
  },
  // ES module workers allow lazy code-splitting of @babel/standalone inside dryRun.worker.js
  worker: {
    format: 'es',
  },
  server: {
    port: 5173,
    // Proxy /api and /socket.io requests to our Express + Socket.IO server during development.
    proxy: {
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: true,
      },
      '/socket.io': {
        target: 'http://localhost:5000',
        changeOrigin: true,
        ws: true,
      },
    },
  },
});
