/**
 * Main-thread controller for C++23 (Clang 22 WebAssembly) compilation & execution.
 *
 * Security & caching design:
 * 1. Lazy-loaded: zero bytes downloaded until the user selects C++.
 * 2. Parent-side Cache API (`study-guide-clang-v0.3.0`): fetches `/clang-assets/*`
 *    once with streaming progress, caches them persistently across page reloads on
 *    the app's real origin, and transfers ArrayBuffers into `/cpp-compile-sandbox.html`
 *    via postMessage — so the opaque-origin sandbox NEVER needs to be loosened and
 *    stays strictly `sandbox="allow-scripts"` + `connect-src 'none'`.
 * 3. Compile ONCE per Run or Submit (`gnu++23`, with `bits/stdc++.h`), then execute
 *    each test in a fresh air-gapped `/cpp-exec-sandbox.html` WASI worker with a
 *    strict 3-second per-test timeout (NOT counting compile time) and a fresh
 *    cryptographically random marker per run.
 */

import {
  BITS_STDCPP_HEADER,
  buildCppWrappedSource,
  exceedsInt32,
  formatCppDiagnostics,
  generateRunMarker,
  parseCppStdout,
  serializeCppStdin,
} from './cppHarness.js';

export const CPP_EXEC_TIMEOUT_MS = 3000;
export const CPP_COMPILE_TIMEOUT_MS = 45000;
export const CLANG_CACHE_NAME = 'study-guide-clang-v0.3.0';

const CLANG_ASSET_FILES = [
  { path: 'clang-wasm-toolchain.global.js', approxBytes: 295_000 },
  { path: 'runtime-manifest.v1.json', approxBytes: 900 },
  { path: 'bin/memfs.wasm.gz', approxBytes: 39_000 },
  { path: 'bin/clang.wasm.gz', approxBytes: 15_700_000 },
  { path: 'bin/lld.wasm.gz', approxBytes: 7_860_000 },
  { path: 'bin/sysroot.tar.gz', approxBytes: 5_450_000 },
];
const TOTAL_APPROX_BYTES = CLANG_ASSET_FILES.reduce(
  (sum, item) => sum + item.approxBytes,
  0
);

const SANDBOX_BOOT_TIMEOUT_MS = 8000;

let compileIframe = null;
let compileReadyPromise = null;
let compilerInitialized = false;
let compilerInitPromise = null;
let lastLoadedFromCache = false;
const compilePending = new Map();

let execIframe = null;
let execReadyPromise = null;
const execPending = new Map();

let seq = 0;
let listenersAttached = false;

function nextRunId(prefix) {
  seq += 1;
  return `${prefix}-${Date.now()}-${seq}`;
}

function attachMessageListeners() {
  if (listenersAttached || typeof window === 'undefined') return;
  listenersAttached = true;

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || typeof data !== 'object') return;

    if (compileIframe && event.source === compileIframe.contentWindow) {
      if (data.type === 'cpp-compile:result' && compilePending.has(data.runId)) {
        const resolve = compilePending.get(data.runId);
        compilePending.delete(data.runId);
        resolve(data.result);
      }
      return;
    }

    if (execIframe && event.source === execIframe.contentWindow) {
      if (data.type === 'cpp-exec:result' && execPending.has(data.runId)) {
        const resolve = execPending.get(data.runId);
        execPending.delete(data.runId);
        resolve(data.result);
      }
    }
  });
}

function bootOpaqueIframe(src, readyType) {
  if (typeof window === 'undefined' || typeof document === 'undefined' || !document.body) {
    return Promise.reject(new Error('C++ sandbox requires a browser environment.'));
  }
  attachMessageListeners();

  return new Promise((resolve, reject) => {
    const iframe = document.createElement('iframe');
    // Strict opaque null origin: allow-scripts ONLY (NEVER allow-same-origin!)
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('title', `C++ sandbox (${src})`);
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.display = 'none';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.style.position = 'absolute';

    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      window.removeEventListener('message', onReady);
    };
    const fail = (msg) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        iframe.remove();
      } catch {}
      reject(new Error(msg));
    };
    const onReady = (ev) => {
      if (ev.source === iframe.contentWindow && ev.data?.type === readyType) {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(iframe);
      }
    };

    const timer = setTimeout(() => {
      fail(`C++ sandbox (${src}) timed out while starting. Execution was blocked for safety.`);
    }, SANDBOX_BOOT_TIMEOUT_MS);

    iframe.addEventListener('error', () => {
      fail(`C++ sandbox (${src}) failed to load. Execution was blocked for safety.`);
    });

    window.addEventListener('message', onReady);
    iframe.src = src;
    document.body.appendChild(iframe);
  });
}

function ensureCompileIframe() {
  if (compileReadyPromise && compileIframe && compileIframe.isConnected) {
    return compileReadyPromise;
  }
  compilerInitialized = false;
  compilerInitPromise = null;
  compileReadyPromise = bootOpaqueIframe(
    '/cpp-compile-sandbox.html',
    'cpp-compile:ready'
  ).then((frame) => {
    compileIframe = frame;
    return frame;
  });
  return compileReadyPromise;
}

function ensureExecIframe() {
  if (execReadyPromise && execIframe && execIframe.isConnected) {
    return execReadyPromise;
  }
  execReadyPromise = bootOpaqueIframe(
    '/cpp-exec-sandbox.html',
    'cpp-exec:ready'
  ).then((frame) => {
    execIframe = frame;
    return frame;
  });
  return execReadyPromise;
}

/**
 * Reads a Response body as an ArrayBuffer while reporting streaming byte progress.
 */
async function readResponseWithProgress(response, onBytes) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const buf = await response.arrayBuffer();
    onBytes(buf.byteLength);
    return buf;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
    onBytes(value.byteLength);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}

/**
 * Fetches `/clang-assets/*` on the parent origin using the browser's Cache API
 * so assets persist across reloads without loosening the opaque sandbox.
 */
async function loadClangAssetBuffers(onProgress) {
  let cache = null;
  if (typeof caches !== 'undefined' && caches?.open) {
    try {
      cache = await caches.open(CLANG_CACHE_NAME);
    } catch {
      cache = null;
    }
  }

  let loadedBytes = 0;
  let allFromCache = true;
  const buffers = {};

  const report = (phase) => {
    const pct = Math.min(
      99,
      Math.round((loadedBytes / TOTAL_APPROX_BYTES) * 100)
    );
    onProgress?.({
      phase,
      percent: pct,
      fromCache: allFromCache,
      message:
        phase === 'cached'
          ? `Loading C++ compiler from cache (${pct}%)...`
          : `Downloading C++ compiler (${pct}% of ~28 MB, cached for future runs)...`,
    });
  };

  for (const item of CLANG_ASSET_FILES) {
    const url = `/clang-assets/${item.path}`;
    let cachedResp = null;
    if (cache) {
      try {
        cachedResp = await cache.match(url);
      } catch {
        cachedResp = null;
      }
    }

    if (cachedResp && cachedResp.ok) {
      const buf = await cachedResp.arrayBuffer();
      buffers[item.path] = buf;
      loadedBytes += buf.byteLength;
      report('cached');
      continue;
    }

    allFromCache = false;
    report('downloading');
    const resp = await fetch(url, { credentials: 'same-origin' });
    if (!resp.ok) {
      throw new Error(
        `Failed to load C++ compiler asset ${item.path} (HTTP ${resp.status}).`
      );
    }

    // Read stream for live progress, then persist exact bytes into Cache API
    const contentType =
      resp.headers.get('content-type') || 'application/octet-stream';
    const buf = await readResponseWithProgress(resp, (delta) => {
      loadedBytes += delta;
      report('downloading');
    });
    buffers[item.path] = buf;

    if (cache) {
      try {
        await cache.put(
          url,
          new Response(buf.slice(0), {
            status: 200,
            headers: { 'Content-Type': contentType },
          })
        );
      } catch {
        // Quota or private-browsing Cache API rejection — still works in RAM
      }
    }
  }

  return { buffers, fromCache: allFromCache };
}

export function isCppCompilerReady() {
  return Boolean(compilerInitialized && compileIframe && compileIframe.isConnected);
}

/**
 * Ensures the Clang 22 WASM compiler is downloaded (or restored from Cache API),
 * transferred into the opaque-origin compile sandbox, and ready to compile gnu++23.
 */
export async function ensureCppCompilerReady({ onProgress } = {}) {
  if (isCppCompilerReady()) {
    onProgress?.({
      phase: 'ready',
      percent: 100,
      fromCache: lastLoadedFromCache,
      message: 'C++ compiler ready',
    });
    return { fromCache: lastLoadedFromCache };
  }

  if (compilerInitPromise) {
    return compilerInitPromise;
  }

  compilerInitPromise = (async () => {
    const [frame, assetRes] = await Promise.all([
      ensureCompileIframe(),
      loadClangAssetBuffers(onProgress),
    ]);

    lastLoadedFromCache = assetRes.fromCache;
    onProgress?.({
      phase: 'initializing',
      percent: 100,
      fromCache: assetRes.fromCache,
      message: assetRes.fromCache
        ? 'Starting cached C++23 compiler in sandbox...'
        : 'Starting C++23 compiler in sandbox...',
    });

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        window.removeEventListener('message', onInitDone);
        reject(new Error('Timed out initializing Clang 22 WebAssembly compiler.'));
      }, 30000);

      const onInitDone = (ev) => {
        if (ev.source !== frame.contentWindow) return;
        if (ev.data?.type === 'cpp-compile:inited') {
          clearTimeout(timer);
          window.removeEventListener('message', onInitDone);
          if (ev.data.ok) {
            compilerInitialized = true;
            resolve();
          } else {
            reject(
              new Error(ev.data.error || 'Failed to initialize C++ compiler.')
            );
          }
        }
      };

      window.addEventListener('message', onInitDone);
      const transfer = Object.values(assetRes.buffers).filter(
        (b) => b instanceof ArrayBuffer
      );
      frame.contentWindow.postMessage(
        {
          type: 'cpp-compile:init',
          buffers: assetRes.buffers,
          bitsHeader: BITS_STDCPP_HEADER,
        },
        '*',
        transfer
      );
    });

    onProgress?.({
      phase: 'ready',
      percent: 100,
      fromCache: assetRes.fromCache,
      message: 'C++ compiler ready',
    });
    return { fromCache: assetRes.fromCache };
  })().catch((err) => {
    compilerInitialized = false;
    compilerInitPromise = null;
    throw err;
  });

  return compilerInitPromise;
}

/**
 * Compiles the user's C++23 solution ONCE for a Run or Submit.
 * Returns `{ ok: true, wasmBytes, compileMs, widths, fromCache }` or
 * `{ ok: false, error, compileMs, timedOut }`.
 */
export async function compileCppSolution({
  code,
  problem,
  extraCases = [],
  onProgress = null,
  compileTimeoutMs = CPP_COMPILE_TIMEOUT_MS,
}) {
  let wrapped;
  try {
    wrapped = buildCppWrappedSource({ userCode: code, problem, extraCases });
  } catch (err) {
    return {
      ok: false,
      error: err.message || 'Could not build C++ test wrapper.',
      compileMs: 0,
    };
  }

  let initInfo;
  try {
    initInfo = await ensureCppCompilerReady({ onProgress });
  } catch (err) {
    return {
      ok: false,
      error: err.message || 'Could not load C++ compiler.',
      compileMs: 0,
    };
  }

  onProgress?.({
    phase: 'compiling',
    percent: 100,
    fromCache: initInfo.fromCache,
    message: 'Compiling C++ (gnu++23)...',
  });

  const runCompileOnce = async () => {
    const frame = await ensureCompileIframe();
    const runId = nextRunId('cppc');
    return new Promise((resolve) => {
      compilePending.set(runId, resolve);
      frame.contentWindow.postMessage(
        {
          type: 'cpp-compile:run',
          runId,
          code: wrapped.source,
          std: 'gnu++23',
          compileArgs: [],
          timeoutMs: compileTimeoutMs,
        },
        '*'
      );
    });
  };

  let res = await runCompileOnce();
  if (!res.ok && res.needsInit) {
    compilerInitialized = false;
    compilerInitPromise = null;
    await ensureCppCompilerReady({ onProgress });
    res = await runCompileOnce();
  }

  if (!res.ok) {
    if (res.timedOut) {
      compilerInitialized = false;
      compilerInitPromise = null;
    }
    onProgress?.({
      phase: 'ready',
      percent: 100,
      fromCache: lastLoadedFromCache,
      message: 'C++23 compiler ready',
    });
    return {
      ok: false,
      timedOut: Boolean(res.timedOut),
      error: formatCppDiagnostics(res.errors),
      compileMs: res.compileMs || 0,
    };
  }

  onProgress?.({
    phase: 'ready',
    percent: 100,
    fromCache: lastLoadedFromCache,
    message: 'C++23 compiler ready',
  });

  return {
    ok: true,
    wasmBytes: new Uint8Array(res.wasmBytes),
    compileMs: res.compileMs || 0,
    widths: wrapped.widths,
    fromCache: initInfo.fromCache,
  };
}

/**
 * Runs ONE test case against the already-compiled `.wasm` binary inside a fresh
 * air-gapped `/cpp-exec-sandbox.html` WASI worker with a strict 3s per-test timeout
 * (compile time is NEVER counted toward the 3s limit) and a fresh per-run random marker.
 */
export async function runCompiledCppTest({
  wasmBytes,
  params = [],
  args = [],
  expected = undefined,
  timeoutMs = CPP_EXEC_TIMEOUT_MS,
}) {
  let frame;
  try {
    frame = await ensureExecIframe();
  } catch (err) {
    return {
      status: 'error',
      errorName: 'SandboxError',
      error: err?.message || 'C++ execution sandbox could not start.',
      logs: [],
      runtimeMs: 0,
    };
  }

  const marker = generateRunMarker();
  const stdinText = serializeCppStdin({ marker, params, args });
  const runId = nextRunId('cppe');
  const bytesCopy = new Uint8Array(wasmBytes);

  const exec = await new Promise((resolve) => {
    execPending.set(runId, resolve);
    frame.contentWindow.postMessage(
      {
        type: 'cpp-exec:run',
        runId,
        wasmBytes: bytesCopy,
        stdinText,
        timeoutMs,
      },
      '*',
      [bytesCopy.buffer]
    );
  });

  if (exec.status !== 'ok') {
    const logs = [];
    if (exec.stdout) {
      const cleanedOut = exec.stdout.split(marker)[0].trimEnd();
      if (cleanedOut) {
        cleanedOut.split('\n').forEach((line) => logs.push({ level: 'log', text: line }));
      }
    }
    if (exec.stderr) {
      exec.stderr
        .trimEnd()
        .split('\n')
        .forEach((line) => logs.push({ level: 'error', text: line }));
    }
    return {
      status: exec.status,
      errorName: exec.errorName || (exec.status === 'timeout' ? 'TimeLimitExceeded' : 'RuntimeError'),
      error: exec.error || 'C++ runtime error.',
      logs,
      runtimeMs: exec.runtimeMs || 0,
    };
  }

  const parsed = parseCppStdout(exec.stdout, marker);
  const logs = [];
  if (parsed.userStdout) {
    parsed.userStdout
      .split('\n')
      .slice(0, 100)
      .forEach((line) => logs.push({ level: 'log', text: line }));
  }
  if (exec.stderr) {
    exec.stderr
      .trimEnd()
      .split('\n')
      .slice(0, 50)
      .forEach((line) => logs.push({ level: 'warn', text: line }));
  }

  if (!parsed.ok) {
    return {
      status: 'error',
      errorName: 'OutputError',
      error: parsed.error,
      logs,
      runtimeMs: exec.runtimeMs || 0,
    };
  }

  // Flag explicit 32-bit overflow warning if expected value exceeds int32 and function returned 32-bit int
  let overflowWarning = '';
  if (expected !== undefined && exceedsInt32(expected) && parsed.returnBits === 32) {
    overflowWarning =
      'Warning: Expected output exceeds 32-bit int range; use long long as your return type to prevent overflow.';
    logs.push({ level: 'warn', text: overflowWarning });
  }

  return {
    status: 'ok',
    result: parsed.value,
    returnBits: parsed.returnBits,
    overflowWarning,
    logs,
    runtimeMs: exec.runtimeMs || 0,
  };
}
