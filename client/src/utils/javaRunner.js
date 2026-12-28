/**
 * Main-thread controller for Java (self-hosted teavm-javac) compilation & execution.
 *
 * Security & caching design (identical to cppRunner.js):
 * 1. Lazy-loaded: zero bytes downloaded until the user selects Java.
 * 2. Parent-side Cache API (`study-guide-teavm-v1`): fetches `/teavm-assets/*`
 *    once with streaming progress (~6.4 MB), caches them persistently across page
 *    reloads on the app's real origin, and transfers ArrayBuffers into
 *    `/java-compile-sandbox.html` via postMessage — so BOTH opaque-origin sandboxes
 *    stay strictly `sandbox="allow-scripts"` + `connect-src 'none'`.
 * 3. Compile ONCE per Run or Submit, then execute each test in a fresh air-gapped
 *    `/java-exec-sandbox.html` worker with a strict 3-second per-test timeout
 *    (NOT counting compile time) and a fresh cryptographically random marker.
 */

import {
  buildJavaSourceFiles,
  exceedsInt32,
  formatJavaDiagnostics,
  generateJavaRunMarker,
  parseJavaStdout,
  serializeJavaInput,
} from './javaHarness.js';

export const JAVA_EXEC_TIMEOUT_MS = 3000;
export const JAVA_COMPILE_TIMEOUT_MS = 45000;
export const TEAVM_CACHE_NAME = 'study-guide-teavm-v1';

const TEAVM_ASSET_FILES = [
  { path: 'compiler.wasm-runtime.js', approxBytes: 12_000 },
  { path: 'compiler.wasm', approxBytes: 4_127_000 },
  { path: 'compile-classlib-teavm.bin', approxBytes: 200_000 },
  { path: 'runtime-classlib-teavm.bin', approxBytes: 2_378_000 },
];
const TOTAL_APPROX_BYTES = TEAVM_ASSET_FILES.reduce(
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
      if (data.type === 'java-compile:result' && compilePending.has(data.runId)) {
        const resolve = compilePending.get(data.runId);
        compilePending.delete(data.runId);
        resolve(data.result);
      }
      return;
    }

    if (execIframe && event.source === execIframe.contentWindow) {
      if (data.type === 'java-exec:result' && execPending.has(data.runId)) {
        const resolve = execPending.get(data.runId);
        execPending.delete(data.runId);
        resolve(data.result);
      }
    }
  });
}

function bootOpaqueIframe(src, readyType) {
  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    !document.body
  ) {
    return Promise.reject(
      new Error('Java sandbox requires a browser environment.')
    );
  }
  attachMessageListeners();

  return new Promise((resolve, reject) => {
    const iframe = document.createElement('iframe');
    // Strict opaque null origin: allow-scripts ONLY (NEVER allow-same-origin!)
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('title', `Java sandbox (${src})`);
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
      fail(
        `Java sandbox (${src}) timed out while starting. Execution was blocked for safety.`
      );
    }, SANDBOX_BOOT_TIMEOUT_MS);

    iframe.addEventListener('error', () => {
      fail(
        `Java sandbox (${src}) failed to load. Execution was blocked for safety.`
      );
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
    '/java-compile-sandbox.html',
    'java-compile:ready'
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
    '/java-exec-sandbox.html',
    'java-exec:ready'
  ).then((frame) => {
    execIframe = frame;
    return frame;
  });
  return execReadyPromise;
}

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
 * Fetches `/teavm-assets/*` on the parent origin using the browser's Cache API
 * so assets persist across reloads without loosening the opaque sandbox.
 */
async function loadTeavmAssetBuffers(onProgress) {
  let cache = null;
  if (typeof caches !== 'undefined' && caches?.open) {
    try {
      cache = await caches.open(TEAVM_CACHE_NAME);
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
          ? `Loading Java compiler from cache (${pct}%)...`
          : `Downloading Java compiler (${pct}% of ~6.4 MB, cached for future runs)...`,
    });
  };

  for (const item of TEAVM_ASSET_FILES) {
    const url = `/teavm-assets/${item.path}`;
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
        `Failed to load Java compiler asset (${item.path}: HTTP ${resp.status}).`
      );
    }

    const buf = await readResponseWithProgress(resp, (delta) => {
      loadedBytes += delta;
      report('downloading');
    });

    if (cache) {
      try {
        await cache.put(
          url,
          new Response(buf.slice(0), {
            status: 200,
            headers: {
              'Content-Type':
                resp.headers.get('Content-Type') || 'application/octet-stream',
            },
          })
        );
      } catch {
        // Ignore Cache API quota errors; in-memory buffers still work
      }
    }

    buffers[item.path] = buf;
  }

  return { buffers, fromCache: allFromCache };
}

export function isJavaCompilerReady() {
  return Boolean(compilerInitialized && compileIframe && compileIframe.isConnected);
}

/**
 * Lazy-loads, caches, and initializes the teavm-javac compiler inside its
 * opaque-origin sandbox iframe. Safe to call repeatedly.
 */
export async function ensureJavaCompilerReady({ onProgress } = {}) {
  if (isJavaCompilerReady()) {
    onProgress?.({
      phase: 'ready',
      percent: 100,
      fromCache: lastLoadedFromCache,
      message: 'Java compiler ready',
    });
    return { fromCache: lastLoadedFromCache };
  }

  if (compilerInitPromise) {
    return compilerInitPromise;
  }

  compilerInitPromise = (async () => {
    try {
      const [frame, { buffers, fromCache }] = await Promise.all([
        ensureCompileIframe(),
        loadTeavmAssetBuffers(onProgress),
      ]);
      lastLoadedFromCache = fromCache;

      onProgress?.({
        phase: 'initializing',
        percent: 99,
        fromCache,
        message: fromCache
          ? 'Starting cached Java compiler in sandbox...'
          : 'Starting Java compiler in sandbox...',
      });

      const initResult = await new Promise((resolve, reject) => {
        let settled = false;
        const cleanup = () => {
          clearTimeout(timer);
          window.removeEventListener('message', onInitMsg);
        };
        const onInitMsg = (ev) => {
          if (
            ev.source === frame.contentWindow &&
            ev.data?.type === 'java-compile:inited'
          ) {
            if (settled) return;
            settled = true;
            cleanup();
            if (ev.data.ok) resolve({ fromCache });
            else {
              reject(
                new Error(
                  ev.data.error || 'Failed to initialize Java compiler.'
                )
              );
            }
          }
        };
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new Error('Java compiler initialization timed out.'));
        }, 30000);

        window.addEventListener('message', onInitMsg);
        const transfer = Object.values(buffers).filter(
          (b) => b instanceof ArrayBuffer
        );
        frame.contentWindow.postMessage(
          { type: 'java-compile:init', buffers },
          '*',
          transfer
        );
      });

      compilerInitialized = true;
      onProgress?.({
        phase: 'ready',
        percent: 100,
        fromCache,
        message: fromCache
          ? 'Java compiler ready (loaded from cache)'
          : 'Java compiler ready',
      });
      return initResult;
    } catch (err) {
      compilerInitialized = false;
      throw err;
    } finally {
      compilerInitPromise = null;
    }
  })();

  return compilerInitPromise;
}

/**
 * Compiles the user's Java solution ONCE into WebAssembly GC bytes + runtime JS
 * so Run or Submit can execute all tests against the single compiled binary.
 */
export async function compileJavaSolution({
  code,
  problem,
  extraCases = [],
  onProgress,
  timeoutMs = JAVA_COMPILE_TIMEOUT_MS,
}) {
  if (typeof WebAssembly === 'undefined') {
    return {
      ok: false,
      error: 'WebAssembly is not supported in this browser.',
      compileMs: 0,
    };
  }

  let built;
  try {
    built = buildJavaSourceFiles({ userCode: code, problem, extraCases });
  } catch (err) {
    return {
      ok: false,
      error: err.message || 'Could not build Java test harness.',
      compileMs: 0,
    };
  }

  try {
    await ensureJavaCompilerReady({ onProgress });
  } catch (err) {
    return {
      ok: false,
      error: err.message || 'Could not load Java compiler.',
      compileMs: 0,
    };
  }

  onProgress?.({
    phase: 'compiling',
    percent: 100,
    fromCache: lastLoadedFromCache,
    message: 'Compiling Java (TeaVM)...',
  });

  const frame = await ensureCompileIframe();
  const runCompileOnce = () =>
    new Promise((resolve) => {
      const runId = nextRunId('javac');
      const guardTimer = setTimeout(() => {
        if (!compilePending.has(runId)) return;
        compilePending.delete(runId);
        compilerInitialized = false;
        resolve({
          ok: false,
          timedOut: true,
          errors: [
            `Java compilation timed out (${Math.round(timeoutMs / 1000)}s).`,
          ],
        });
      }, timeoutMs + 2500);

      compilePending.set(runId, (res) => {
        clearTimeout(guardTimer);
        resolve(res);
      });

      frame.contentWindow.postMessage(
        {
          type: 'java-compile:run',
          runId,
          files: built.files,
          mainClass: 'Main',
          timeoutMs,
        },
        '*'
      );
    });

  let rawResult = await runCompileOnce();

  if (rawResult?.needsInit) {
    compilerInitialized = false;
    await ensureJavaCompilerReady({ onProgress });
    rawResult = await runCompileOnce();
  }

  if (!rawResult || !rawResult.ok || !rawResult.wasmBytes) {
    if (rawResult?.timedOut) {
      compilerInitialized = false;
    }
    onProgress?.({
      phase: 'ready',
      percent: 100,
      fromCache: lastLoadedFromCache,
      message: 'Java compiler ready',
    });
    return {
      ok: false,
      timedOut: Boolean(rawResult?.timedOut),
      error: formatJavaDiagnostics(
        rawResult?.errors || ['Java compilation failed.'],
        code
      ),
      compileMs: rawResult?.compileMs || 0,
    };
  }

  onProgress?.({
    phase: 'ready',
    percent: 100,
    fromCache: lastLoadedFromCache,
    message: 'Java compiler ready',
  });

  return {
    ok: true,
    wasmBytes: new Uint8Array(rawResult.wasmBytes),
    runtimeJsText: String(rawResult.runtimeJsText || ''),
    compileMs: rawResult.compileMs || 0,
    widths: built.widths,
  };
}

/**
 * Runs a single test case against an already-compiled Java WASM artifact inside
 * the air-gapped `/java-exec-sandbox.html` iframe with a strict 3-second per-test
 * timeout and a fresh cryptographically random marker.
 */
export async function runCompiledJavaTest({
  wasmBytes,
  runtimeJsText,
  params = [],
  args = [],
  expected = undefined,
  hasExpected = false,
  timeoutMs = JAVA_EXEC_TIMEOUT_MS,
}) {
  const frame = await ensureExecIframe();
  const marker = generateJavaRunMarker();
  const inputPayload = serializeJavaInput({ params, args });
  const copyBytes = new Uint8Array(wasmBytes);

  const execRes = await new Promise((resolve) => {
    const runId = nextRunId('javaexec');
    const guardTimer = setTimeout(() => {
      if (!execPending.has(runId)) return;
      execPending.delete(runId);
      resolve({
        status: 'timeout',
        errorName: 'TimeLimitExceeded',
        error: `Time Limit Exceeded (${timeoutMs / 1000}s) — your Java solution was too slow or entered an infinite loop.`,
        stdout: '',
        stderr: '',
        runtimeMs: timeoutMs,
      });
    }, timeoutMs + 1500);

    execPending.set(runId, (res) => {
      clearTimeout(guardTimer);
      resolve(res);
    });

    frame.contentWindow.postMessage(
      {
        type: 'java-exec:run',
        runId,
        wasmBytes: copyBytes,
        runtimeJsText,
        mainArgs: [marker, inputPayload],
        timeoutMs,
      },
      '*',
      [copyBytes.buffer]
    );
  });

  if (execRes.status === 'timeout') {
    return {
      status: 'timeout',
      errorName: execRes.errorName || 'TimeLimitExceeded',
      error: execRes.error || `Time Limit Exceeded (${timeoutMs / 1000}s).`,
      logs: [],
      runtimeMs: execRes.runtimeMs || timeoutMs,
    };
  }

  if (execRes.status !== 'ok') {
    const userLogs = execRes.stdout
      ? execRes.stdout.replace(/\r?\n$/, '').split('\n')
      : [];
    return {
      status: 'error',
      errorName: execRes.errorName || 'RuntimeError',
      error:
        execRes.error ||
        execRes.stderr ||
        'Java program terminated with a runtime error.',
      logs: userLogs,
      runtimeMs: execRes.runtimeMs || 0,
    };
  }

  const parsed = parseJavaStdout(execRes.stdout, marker);
  const logs = parsed.userStdout ? parsed.userStdout.split('\n') : [];

  if (!parsed.ok) {
    return {
      status: 'error',
      errorName: 'RuntimeError',
      error: parsed.error,
      logs,
      runtimeMs: execRes.runtimeMs || 0,
    };
  }

  // Guard against silent 32-bit overflow when expected output exceeds 32-bit int
  if (hasExpected && parsed.returnBits === 32 && exceedsInt32(expected)) {
    return {
      status: 'error',
      errorName: 'OverflowError',
      error:
        '32-bit int overflow: the expected output exceeds 32-bit int range. Change your return type to long (or long[]).',
      logs,
      runtimeMs: execRes.runtimeMs || 0,
    };
  }

  return {
    status: 'ok',
    result: parsed.value,
    logs,
    runtimeMs: execRes.runtimeMs || 0,
  };
}
