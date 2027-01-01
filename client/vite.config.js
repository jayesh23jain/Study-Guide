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
const CLANG_PKG_SRC = path.resolve(
  __dirname,
  'node_modules/@live-codes/clang-wasm'
);
const TEAVM_CACHE_SRC = path.resolve(__dirname, '.cache/teavm-assets');
const TEAVM_PROTO_SRC = path.resolve(
  __dirname,
  '../prototype/java-cpp-wasm/teavm-assets'
);
const PYODIDE_PKG_SRC = path.resolve(__dirname, 'node_modules/pyodide');

const MIME_BY_EXT = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.gz': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.zip': 'application/zip',
};

const DEV_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' blob:",
  'worker-src blob:',
  "connect-src 'none'",
  "frame-ancestors 'self'",
].join('; ');

const DEV_CPP_COMPILE_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:",
  'worker-src blob:',
  "connect-src 'none'",
  "frame-ancestors 'self'",
].join('; ');

const DEV_CPP_EXEC_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:",
  'worker-src blob:',
  "connect-src 'none'",
  "frame-ancestors 'self'",
].join('; ');

const DEV_JAVA_COMPILE_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:",
  'worker-src blob:',
  "connect-src 'none'",
  "frame-ancestors 'self'",
].join('; ');

const DEV_JAVA_EXEC_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:",
  'worker-src blob:',
  "connect-src 'none'",
  "frame-ancestors 'self'",
].join('; ');

const DEV_PYTHON_EXEC_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:",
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
  "media-src 'self' blob:",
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

/**
 * Serves `@live-codes/clang-wasm` static compiler assets (toolchain bundle +
 * clang.wasm.gz, lld.wasm.gz, memfs.wasm.gz, sysroot.tar.gz, manifest) from
 * `/clang-assets/` during Vite dev and copies them into `client/dist/clang-assets/`
 * during `vite build` (so Render's `npm run build` ships them without committing
 * any compiler binaries to git).
 */
function selfHostedClangPlugin() {
  let outDir = path.resolve(__dirname, 'dist');
  const ASSETS_TO_COPY = [
    ['dist/clang-wasm-toolchain.global.js', 'clang-wasm-toolchain.global.js'],
    ['assets/runtime-manifest.v1.json', 'runtime-manifest.v1.json'],
    ['assets/bin/memfs.wasm.gz', 'bin/memfs.wasm.gz'],
    ['assets/bin/clang.wasm.gz', 'bin/clang.wasm.gz'],
    ['assets/bin/lld.wasm.gz', 'bin/lld.wasm.gz'],
    ['assets/bin/sysroot.tar.gz', 'bin/sysroot.tar.gz'],
  ];

  function resolveClangAsset(relUrl) {
    const clean = decodeURIComponent(String(relUrl || '/').split('?')[0]).replace(
      /^\/+/,
      ''
    );
    const match = ASSETS_TO_COPY.find(([, destRel]) => destRel === clean);
    if (!match) return null;
    const full = path.resolve(CLANG_PKG_SRC, match[0]);
    if (!full.startsWith(CLANG_PKG_SRC + path.sep)) return null;
    return full;
  }

  return {
    name: 'study-guide-self-hosted-clang',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use('/clang-assets', (req, res, next) => {
        const target = resolveClangAsset(req.url);
        if (!target || !fs.existsSync(target)) return next();
        const ext = path.extname(target).toLowerCase();
        res.setHeader(
          'Content-Type',
          MIME_BY_EXT[ext] || 'application/octet-stream'
        );
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        fs.createReadStream(target).pipe(res);
      });
    },
    closeBundle() {
      const destRoot = path.join(outDir, 'clang-assets');
      fs.rmSync(destRoot, { recursive: true, force: true });
      for (const [srcRel, destRel] of ASSETS_TO_COPY) {
        const srcFull = path.resolve(CLANG_PKG_SRC, srcRel);
        if (!fs.existsSync(srcFull)) {
          throw new Error(
            `Clang WASM asset missing at ${srcFull}. Ensure @live-codes/clang-wasm is installed.`
          );
        }
        const destFull = path.join(destRoot, destRel);
        fs.mkdirSync(path.dirname(destFull), { recursive: true });
        fs.copyFileSync(srcFull, destFull);
      }
    },
  };
}

/**
 * Serves self-hosted `teavm-javac` Java compiler assets from `/teavm-assets/`
 * during Vite dev and copies them into `client/dist/teavm-assets/` during
 * `vite build` (fetched into gitignored `client/.cache/teavm-assets/` by prebuild).
 */
function selfHostedTeavmPlugin() {
  let outDir = path.resolve(__dirname, 'dist');
  const TEAVM_FILES = [
    'compiler.wasm-runtime.js',
    'compiler.wasm',
    'compile-classlib-teavm.bin',
    'runtime-classlib-teavm.bin',
  ];

  function resolveTeavmFile(relUrl) {
    const clean = decodeURIComponent(String(relUrl || '/').split('?')[0]).replace(
      /^\/+/,
      ''
    );
    if (!TEAVM_FILES.includes(clean)) return null;
    const cached = path.join(TEAVM_CACHE_SRC, clean);
    if (fs.existsSync(cached)) return cached;
    const proto = path.join(TEAVM_PROTO_SRC, clean);
    if (fs.existsSync(proto)) return proto;
    return null;
  }

  return {
    name: 'study-guide-self-hosted-teavm',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use('/teavm-assets', (req, res, next) => {
        const target = resolveTeavmFile(req.url);
        if (!target || !fs.existsSync(target)) return next();
        const ext = path.extname(target).toLowerCase();
        res.setHeader(
          'Content-Type',
          MIME_BY_EXT[ext] || 'application/octet-stream'
        );
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        fs.createReadStream(target).pipe(res);
      });
    },
    closeBundle() {
      const destRoot = path.join(outDir, 'teavm-assets');
      fs.rmSync(destRoot, { recursive: true, force: true });
      fs.mkdirSync(destRoot, { recursive: true });
      for (const fileName of TEAVM_FILES) {
        const srcFull = resolveTeavmFile(fileName);
        if (!srcFull) {
          throw new Error(
            `TeaVM asset missing (${fileName}). Run "node scripts/ensure-teavm-assets.mjs" inside client/.`
          );
        }
        fs.copyFileSync(srcFull, path.join(destRoot, fileName));
      }
    },
  };
}

/**
 * Serves self-hosted Pyodide (CPython 3.14 WASM) core assets from `/pyodide-assets/`
 * during Vite dev and copies them into `client/dist/pyodide-assets/` during `vite build`
 * (from `node_modules/pyodide`, never committed to git).
 */
function selfHostedPyodidePlugin() {
  let outDir = path.resolve(__dirname, 'dist');
  const PYODIDE_FILES = [
    'pyodide.mjs',
    'pyodide.asm.mjs',
    'pyodide.asm.wasm',
    'python_stdlib.zip',
    'pyodide-lock.json',
  ];

  function resolvePyodideFile(relUrl) {
    const clean = decodeURIComponent(String(relUrl || '/').split('?')[0]).replace(
      /^\/+/,
      ''
    );
    if (!PYODIDE_FILES.includes(clean)) return null;
    const full = path.resolve(PYODIDE_PKG_SRC, clean);
    if (!full.startsWith(PYODIDE_PKG_SRC + path.sep)) return null;
    return full;
  }

  return {
    name: 'study-guide-self-hosted-pyodide',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use('/pyodide-assets', (req, res, next) => {
        const target = resolvePyodideFile(req.url);
        if (!target || !fs.existsSync(target)) return next();
        const ext = path.extname(target).toLowerCase();
        res.setHeader(
          'Content-Type',
          MIME_BY_EXT[ext] || 'application/octet-stream'
        );
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        fs.createReadStream(target).pipe(res);
      });
    },
    closeBundle() {
      const destRoot = path.join(outDir, 'pyodide-assets');
      fs.rmSync(destRoot, { recursive: true, force: true });
      fs.mkdirSync(destRoot, { recursive: true });
      for (const fileName of PYODIDE_FILES) {
        const srcFull = resolvePyodideFile(fileName);
        if (!srcFull || !fs.existsSync(srcFull)) {
          throw new Error(
            `Pyodide asset missing (${fileName}). Ensure pyodide is installed in client/.`
          );
        }
        fs.copyFileSync(srcFull, path.join(destRoot, fileName));
      }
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
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');

        if (pathname === '/sandbox.html') {
          res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
          res.setHeader('X-Frame-Options', 'SAMEORIGIN');
          res.setHeader('Content-Security-Policy', DEV_SANDBOX_CSP);
        } else if (pathname === '/cpp-compile-sandbox.html') {
          res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
          res.setHeader('X-Frame-Options', 'SAMEORIGIN');
          res.setHeader('Content-Security-Policy', DEV_CPP_COMPILE_SANDBOX_CSP);
        } else if (pathname === '/cpp-exec-sandbox.html') {
          res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
          res.setHeader('X-Frame-Options', 'SAMEORIGIN');
          res.setHeader('Content-Security-Policy', DEV_CPP_EXEC_SANDBOX_CSP);
        } else if (pathname === '/java-compile-sandbox.html') {
          res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
          res.setHeader('X-Frame-Options', 'SAMEORIGIN');
          res.setHeader('Content-Security-Policy', DEV_JAVA_COMPILE_SANDBOX_CSP);
        } else if (pathname === '/java-exec-sandbox.html') {
          res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
          res.setHeader('X-Frame-Options', 'SAMEORIGIN');
          res.setHeader('Content-Security-Policy', DEV_JAVA_EXEC_SANDBOX_CSP);
        } else if (pathname === '/python-exec-sandbox.html') {
          res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
          res.setHeader('X-Frame-Options', 'SAMEORIGIN');
          res.setHeader('Content-Security-Policy', DEV_PYTHON_EXEC_SANDBOX_CSP);
        } else {
          res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
          res.setHeader('X-Frame-Options', 'DENY');
          res.setHeader('Content-Security-Policy', DEV_MAIN_CSP);
        }

        return next();
      });
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    selfHostedMonacoPlugin(),
    selfHostedClangPlugin(),
    selfHostedTeavmPlugin(),
    selfHostedPyodidePlugin(),
    securityHeadersDevPlugin(),
  ],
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
