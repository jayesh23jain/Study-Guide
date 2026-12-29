/**
 * Main-thread controller for Python 3 (self-hosted Pyodide 314.0.8 / CPython 3.14 WASM).
 *
 * Security & caching design (identical to cppRunner.js & javaRunner.js):
 * 1. Lazy-loaded: zero bytes downloaded until the user selects Python 3.
 * 2. Parent-side Cache API (`study-guide-pyodide-v314.0.8`): fetches `/pyodide-assets/*`
 *    once with streaming progress (~12.9 MB), caches them persistently across reloads on
 *    the app's real origin, and transfers ArrayBuffers into `/python-exec-sandbox.html`
 *    via postMessage — so the opaque-origin sandbox stays strictly `sandbox="allow-scripts"`
 *    + `connect-src 'none'`.
 * 3. Compiles user Python once per Run or Submit (`compile(code, 'solution.py', 'exec')`),
 *    then executes each test in an isolated namespace with a strict 3-second per-test
 *    timeout (`worker.terminate()` on infinite loops, auto-respawned from cached buffers).
 */

import {
  formatPythonDiagnostics,
  generatePythonRunMarker,
  parsePythonResultEnvelope,
} from './pythonHarness.js';

export const PYTHON_EXEC_TIMEOUT_MS = 3000;
export const PYODIDE_CACHE_NAME = 'study-guide-pyodide-v314.0.8';

const PYODIDE_ASSET_FILES = [
  { path: 'pyodide.mjs', approxBytes: 18_000 },
  { path: 'pyodide.asm.mjs', approxBytes: 1_251_000 },
  { path: 'pyodide.asm.wasm', approxBytes: 9_600_000 },
  { path: 'python_stdlib.zip', approxBytes: 2_546_000 },
  { path: 'pyodide-lock.json', approxBytes: 120_000 },
];
const TOTAL_APPROX_BYTES = PYODIDE_ASSET_FILES.reduce(
  (sum, item) => sum + item.approxBytes,
  0
);

const SANDBOX_BOOT_TIMEOUT_MS = 8000;

let execIframe = null;
let execReadyPromise = null;
let runtimeInitialized = false;
let runtimeInitPromise = null;
let lastLoadedFromCache = false;
const pendingPrepares = new Map();
const pendingTests = new Map();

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
    if (!execIframe || event.source !== execIframe.contentWindow) return;

    if (data.type === 'python-exec:prepared' && pendingPrepares.has(data.runId)) {
      const resolve = pendingPrepares.get(data.runId);
      pendingPrepares.delete(data.runId);
      resolve(data.result);
      return;
    }

    if (data.type === 'python-exec:result' && pendingTests.has(data.runId)) {
      const resolve = pendingTests.get(data.runId);
      pendingTests.delete(data.runId);
      resolve(data.result);
    }
  });
}

function bootOpaqueIframe() {
  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    !document.body
  ) {
    return Promise.reject(
      new Error('Python sandbox requires a browser environment.')
    );
  }
  attachMessageListeners();

  return new Promise((resolve, reject) => {
    const iframe = document.createElement('iframe');
    // Strict opaque null origin: allow-scripts ONLY (NEVER allow-same-origin!)
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('title', 'Python sandbox (/python-exec-sandbox.html)');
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
      if (
        ev.source === iframe.contentWindow &&
        ev.data?.type === 'python-exec:ready'
      ) {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(iframe);
      }
    };

    const timer = setTimeout(() => {
      fail(
        'Python sandbox (/python-exec-sandbox.html) timed out while starting. Execution was blocked for safety.'
      );
    }, SANDBOX_BOOT_TIMEOUT_MS);

    iframe.addEventListener('error', () => {
      fail(
        'Python sandbox (/python-exec-sandbox.html) failed to load. Execution was blocked for safety.'
      );
    });

    window.addEventListener('message', onReady);
    iframe.src = '/python-exec-sandbox.html';
    document.body.appendChild(iframe);
  });
}

function ensureExecIframe() {
  if (execReadyPromise && execIframe && execIframe.isConnected) {
    return execReadyPromise;
  }
  runtimeInitialized = false;
  runtimeInitPromise = null;
  execReadyPromise = bootOpaqueIframe().then((frame) => {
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
 * Fetches `/pyodide-assets/*` on the parent origin using the browser's Cache API
 * so assets persist across reloads without loosening the opaque sandbox.
 */
async function loadPyodideAssetBuffers(onProgress) {
  let cache = null;
  if (typeof caches !== 'undefined' && caches?.open) {
    try {
      cache = await caches.open(PYODIDE_CACHE_NAME);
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
          ? `Loading Python 3 runtime from cache (${pct}%)...`
          : `Downloading Python 3 runtime (${pct}% of ~12.9 MB, cached for future runs)...`,
    });
  };

  for (const item of PYODIDE_ASSET_FILES) {
    const url = `/pyodide-assets/${item.path}`;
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
        `Failed to load Python runtime asset (${item.path}: HTTP ${resp.status}).`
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

export function isPythonRuntimeReady() {
  return Boolean(runtimeInitialized && execIframe && execIframe.isConnected);
}

/**
 * Lazy-loads, caches, and initializes Pyodide (CPython 3.14 WASM) inside its
 * opaque-origin sandbox iframe. Safe to call repeatedly.
 */
export async function ensurePythonRuntimeReady({ onProgress } = {}) {
  if (isPythonRuntimeReady()) {
    onProgress?.({
      phase: 'ready',
      percent: 100,
      fromCache: lastLoadedFromCache,
      message: 'Python 3 runtime ready',
    });
    return { fromCache: lastLoadedFromCache };
  }

  if (runtimeInitPromise) {
    return runtimeInitPromise;
  }

  runtimeInitPromise = (async () => {
    try {
      const [frame, { buffers, fromCache }] = await Promise.all([
        ensureExecIframe(),
        loadPyodideAssetBuffers(onProgress),
      ]);
      lastLoadedFromCache = fromCache;

      onProgress?.({
        phase: 'initializing',
        percent: 99,
        fromCache,
        message: fromCache
          ? 'Starting cached Python 3 runtime in sandbox...'
          : 'Starting Python 3 runtime in sandbox...',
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
            ev.data?.type === 'python-exec:inited'
          ) {
            if (settled) return;
            settled = true;
            cleanup();
            if (ev.data.ok) resolve({ fromCache });
            else {
              reject(
                new Error(
                  ev.data.error || 'Failed to initialize Python 3 runtime.'
                )
              );
            }
          }
        };
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new Error('Python 3 runtime initialization timed out.'));
        }, 35000);

        window.addEventListener('message', onInitMsg);
        const transfer = Object.values(buffers).filter(
          (b) => b instanceof ArrayBuffer
        );
        frame.contentWindow.postMessage(
          { type: 'python-exec:init', buffers },
          '*',
          transfer
        );
      });

      runtimeInitialized = true;
      onProgress?.({
        phase: 'ready',
        percent: 100,
        fromCache,
        message: fromCache
          ? 'Python 3 runtime ready (loaded from cache)'
          : 'Python 3 runtime ready',
      });
      return initResult;
    } catch (err) {
      runtimeInitialized = false;
      throw err;
    } finally {
      runtimeInitPromise = null;
    }
  })();

  return runtimeInitPromise;
}

/**
 * Compiles the user's Python code ONCE (`compile(code, 'solution.py', 'exec')`)
 * before running tests so syntax errors report immediately with exact line numbers.
 */
export async function compilePythonSolution({ code, problem, onProgress }) {
  if (typeof WebAssembly === 'undefined') {
    return {
      ok: false,
      error: 'WebAssembly is not supported in this browser.',
      compileMs: 0,
    };
  }

  const fnName = String(problem?.functionName || '').trim();
  if (!fnName) {
    return {
      ok: false,
      error: 'This problem has no function signature yet.',
      compileMs: 0,
    };
  }

  try {
    await ensurePythonRuntimeReady({ onProgress });
  } catch (err) {
    return {
      ok: false,
      error: err.message || 'Could not load Python 3 runtime.',
      compileMs: 0,
    };
  }

  onProgress?.({
    phase: 'compiling',
    percent: 100,
    fromCache: lastLoadedFromCache,
    message: 'Checking Python 3 syntax...',
  });

  const frame = await ensureExecIframe();
  const sendPrepare = () =>
    new Promise((resolve) => {
      const runId = nextRunId('pyprep');
      const guardTimer = setTimeout(() => {
        if (!pendingPrepares.has(runId)) return;
        pendingPrepares.delete(runId);
        resolve({
          ok: false,
          timedOut: true,
          error: 'Python syntax check timed out.',
        });
      }, 12000);

      pendingPrepares.set(runId, (res) => {
        clearTimeout(guardTimer);
        resolve(res);
      });

      frame.contentWindow.postMessage(
        {
          type: 'python-exec:prepare',
          runId,
          code: String(code || ''),
          functionName: fnName,
        },
        '*'
      );
    });

  let rawResult = await sendPrepare();
  if (rawResult?.needsInit) {
    runtimeInitialized = false;
    await ensurePythonRuntimeReady({ onProgress });
    rawResult = await sendPrepare();
  }

  onProgress?.({
    phase: 'ready',
    percent: 100,
    fromCache: lastLoadedFromCache,
    message: 'Python 3 runtime ready',
  });

  if (!rawResult || !rawResult.ok) {
    return {
      ok: false,
      timedOut: Boolean(rawResult?.timedOut),
      error: formatPythonDiagnostics(
        rawResult?.error || 'Python syntax error.',
        code
      ),
      compileMs: rawResult?.compileMs || 0,
    };
  }

  return {
    ok: true,
    compileMs: rawResult.compileMs || 0,
    userCode: String(code || ''),
  };
}

/**
 * Runs ONE test case against the compiled Python code inside the air-gapped
 * `/python-exec-sandbox.html` worker with a strict 3-second per-test timeout
 * and a fresh cryptographically random 128-bit marker.
 */
export async function runCompiledPythonTest({
  problem,
  args = [],
  userCode = '',
  timeoutMs = PYTHON_EXEC_TIMEOUT_MS,
}) {
  const frame = await ensureExecIframe();
  const marker = generatePythonRunMarker();
  const params = Array.isArray(problem?.params) ? problem.params : [];
  const paramTypes = params.map((p) => p?.type || '');
  const returnType = String(problem?.returnType || '');
  const functionName = String(problem?.functionName || 'solve');

  const execRes = await new Promise((resolve) => {
    const runId = nextRunId('pyrun');
    // Allow slightly more than timeoutMs in case the iframe had to respawn Pyodide after a prior TLE
    const guardTimer = setTimeout(() => {
      if (!pendingTests.has(runId)) return;
      pendingTests.delete(runId);
      resolve({
        status: 'timeout',
        errorName: 'TimeLimitExceeded',
        error: `Time Limit Exceeded (${timeoutMs / 1000}s) — your Python solution was too slow or entered an infinite loop.`,
        logs: [],
        runtimeMs: timeoutMs,
      });
    }, timeoutMs + 15000);

    pendingTests.set(runId, (res) => {
      clearTimeout(guardTimer);
      resolve(res);
    });

    frame.contentWindow.postMessage(
      {
        type: 'python-exec:run-test',
        runId,
        argsJson: JSON.stringify(args),
        paramTypesJson: JSON.stringify(paramTypes),
        returnType,
        functionName,
        marker,
        timeoutMs,
      },
      '*'
    );
  });

  if (execRes.status === 'timeout') {
    return {
      status: 'timeout',
      errorName: execRes.errorName || 'TimeLimitExceeded',
      error: execRes.error || `Time Limit Exceeded (${timeoutMs / 1000}s).`,
      logs: Array.isArray(execRes.logs) ? execRes.logs : [],
      runtimeMs: execRes.runtimeMs || timeoutMs,
    };
  }

  if (execRes.status !== 'ok') {
    return {
      status: 'error',
      errorName: execRes.errorName || 'RuntimeError',
      error: formatPythonDiagnostics(
        execRes.error || 'Python runtime error.',
        userCode
      ),
      logs: Array.isArray(execRes.logs) ? execRes.logs : [],
      runtimeMs: execRes.runtimeMs || 0,
    };
  }

  const parsed = parsePythonResultEnvelope(execRes.envelope, marker);
  if (!parsed.ok) {
    return {
      status: 'error',
      errorName: 'RuntimeError',
      error: parsed.error,
      logs: Array.isArray(execRes.logs) ? execRes.logs : [],
      runtimeMs: execRes.runtimeMs || 0,
    };
  }

  return {
    status: 'ok',
    result: parsed.value,
    logs: Array.isArray(execRes.logs) ? execRes.logs : [],
    runtimeMs: execRes.runtimeMs || 0,
  };
}
