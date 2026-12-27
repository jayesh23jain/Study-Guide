import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MONACO_VS_SRC = path.resolve(
  __dirname,
  'node_modules/monaco-editor/min/vs'
);

const MIME_BY_EXT = {
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const DEV_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' blob:",
  'worker-src blob:',
  "connect-src 'none'",
  "frame-ancestors 'self'",
].join('; ');

// Main-page CSP for Vite dev server: NEVER includes 'unsafe-eval' and NO external CDN.
// ('unsafe-inline' is present in dev ONLY for Vite's @react-refresh preamble;
// production Express CSP omits both 'unsafe-inline' and 'unsafe-eval'.)
const DEV_MAIN_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data: blob:",
  "connect-src 'self' ws: wss:",
  "worker-src 'self' blob:",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * Serves pre-minified `monaco-editor/min/vs` (including its Web Workers and fonts)
 * from `/monaco/vs` during Vite dev, and copies it into `client/dist/monaco/vs`
 * during `vite build` so production serves Monaco self-hosted with zero CDN calls.
 */
function selfHostedMonacoPlugin() {
  let outDir = path.resolve(__dirname, 'dist');

  return {
    name: 'study-guide-self-hosted-monaco',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use('/monaco/vs', (req, res, next) => {
        const rel = decodeURIComponent(String(req.url || '/').split('?')[0]);
        const target = path.resolve(MONACO_VS_SRC, `.${rel}`);
        // Prevent path traversal outside MONACO_VS_SRC
        if (!target.startsWith(MONACO_VS_SRC + path.sep) && target !== MONACO_VS_SRC) {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }
        if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
          return next();
        }
        const ext = path.extname(target).toLowerCase();
        res.setHeader(
          'Content-Type',
          MIME_BY_EXT[ext] || 'application/octet-stream'
        );
        res.setHeader('Cache-Control', 'public, max-age=3600');
        fs.createReadStream(target).pipe(res);
      });
    },
    closeBundle() {
      if (!fs.existsSync(MONACO_VS_SRC)) {
        throw new Error(
          `monaco-editor assets not found at ${MONACO_VS_SRC}. Ensure monaco-editor is installed.`
        );
      }
      const dest = path.join(outDir, 'monaco', 'vs');
      fs.rmSync(dest, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.cpSync(MONACO_VS_SRC, dest, { recursive: true });
    },
  };
}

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
  plugins: [react(), selfHostedMonacoPlugin(), securityHeadersDevPlugin()],
  resolve: {
    alias: {
      // Allows y-monaco to bind directly to the self-hosted window.monaco instance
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
