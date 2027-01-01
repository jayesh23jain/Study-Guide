/**
 * Verifies that `npm --prefix client run build` produced all required
 * app bundles, sandbox HTML pages, self-hosted Monaco editor files,
 * and self-hosted C++ (Clang WASM), Java (TeaVM), and Python (Pyodide) assets.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST_DIR = path.resolve(__dirname, '..', 'client', 'dist');

const REQUIRED_FILES = [
  // App entry & all 6 air-gapped code-execution sandbox frames
  'index.html',
  'sandbox.html',
  'cpp-compile-sandbox.html',
  'cpp-exec-sandbox.html',
  'java-compile-sandbox.html',
  'java-exec-sandbox.html',
  'python-exec-sandbox.html',

  // Self-hosted Monaco Editor core
  'monaco/vs/editor.js',

  // C++23 (Clang WASM)
  'clang-assets/clang-wasm-toolchain.global.js',
  'clang-assets/runtime-manifest.v1.json',
  'clang-assets/bin/clang.wasm.gz',
  'clang-assets/bin/lld.wasm.gz',
  'clang-assets/bin/memfs.wasm.gz',
  'clang-assets/bin/sysroot.tar.gz',

  // Java (TeaVM)
  'teavm-assets/compiler.wasm-runtime.js',
  'teavm-assets/compiler.wasm',
  'teavm-assets/compile-classlib-teavm.bin',
  'teavm-assets/runtime-classlib-teavm.bin',

  // Python 3.14 (Pyodide)
  'pyodide-assets/pyodide.mjs',
  'pyodide-assets/pyodide.asm.mjs',
  'pyodide-assets/pyodide.asm.wasm',
  'pyodide-assets/python_stdlib.zip',
  'pyodide-assets/pyodide-lock.json',
];

const REQUIRED_PATTERNS = [
  {
    dir: 'assets',
    label: 'main JS bundle',
    pattern: /^index-.*\.js$/,
  },
  {
    dir: 'assets',
    label: 'main CSS bundle',
    pattern: /^index-.*\.css$/,
  },
  {
    dir: 'assets',
    label: 'lazy SharedNotepad chunk',
    pattern: /^SharedNotepad-.*\.js$/,
  },
  {
    dir: 'assets',
    label: 'Dry Run worker bundle',
    pattern: /^dryRun\.worker-.*\.js$/,
  },
  {
    dir: 'monaco/vs',
    label: 'Monaco TypeScript worker',
    pattern: /^ts\.worker-.*\.js$/,
  },
  {
    dir: 'monaco/vs',
    label: 'Monaco editor worker helper',
    pattern: /^workers-.*\.js$/,
  },
];

const REQUIRED_DIRS = ['monaco/vs/editor', 'monaco/vs/basic-languages'];

const failures = [];

if (!fs.existsSync(DIST_DIR)) {
  console.error(`[verify-build-assets] Missing build directory: ${DIST_DIR}`);
  process.exit(1);
}

for (const rel of REQUIRED_FILES) {
  const full = path.join(DIST_DIR, rel);
  if (!fs.existsSync(full)) {
    failures.push(`Missing file: client/dist/${rel}`);
    continue;
  }
  const stat = fs.statSync(full);
  if (!stat.isFile() || stat.size === 0) {
    failures.push(`Empty or non-file asset: client/dist/${rel}`);
  }
}

for (const relDir of REQUIRED_DIRS) {
  const full = path.join(DIST_DIR, relDir);
  if (!fs.existsSync(full) || !fs.statSync(full).isDirectory()) {
    failures.push(`Missing directory: client/dist/${relDir}`);
    continue;
  }
  if (fs.readdirSync(full).length === 0) {
    failures.push(`Empty directory: client/dist/${relDir}`);
  }
}

for (const check of REQUIRED_PATTERNS) {
  const dirFull = path.join(DIST_DIR, check.dir);
  if (!fs.existsSync(dirFull)) {
    failures.push(`Missing directory for ${check.label}: client/dist/${check.dir}`);
    continue;
  }
  const matches = fs
    .readdirSync(dirFull)
    .filter((name) => check.pattern.test(name));
  if (matches.length === 0) {
    failures.push(
      `Missing ${check.label} matching ${check.pattern} in client/dist/${check.dir}`
    );
  }
}

if (failures.length > 0) {
  console.error('[verify-build-assets] Build asset verification FAILED:');
  for (const msg of failures) {
    console.error(`  - ${msg}`);
  }
  process.exit(1);
}

console.log(
  `[verify-build-assets] OK — verified ${REQUIRED_FILES.length} required files, ${REQUIRED_DIRS.length} Monaco dirs, and ${REQUIRED_PATTERNS.length} bundle/worker patterns in client/dist.`
);
