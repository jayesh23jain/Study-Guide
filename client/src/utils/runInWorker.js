/**
 * Main-thread controller for running JavaScript inside a browser Web Worker.
 * Enforces the hard 3-second timeout by terminating hung workers immediately.
 */

export const EXECUTION_TIMEOUT_MS = 3000;

export function runCodeInWorker({
  code,
  functionName = '',
  args = [],
  timeoutMs = EXECUTION_TIMEOUT_MS,
}) {
  return new Promise((resolve) => {
    // Vite natively bundles `new URL(..., import.meta.url)` as a Web Worker.
    const worker = new Worker(
      new URL('../workers/codeRunner.worker.js', import.meta.url),
      { type: 'module' }
    );

    let settled = false;

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate();
      resolve(payload);
    };

    const timer = setTimeout(() => {
      finish({
        status: 'timeout',
        errorName: 'TimeoutError',
        error: `Time Limit Exceeded (${timeoutMs / 1000}s) — possible infinite loop.`,
        logs: [],
        runtimeMs: timeoutMs,
      });
    }, timeoutMs);

    worker.onmessage = (event) => {
      finish(event.data);
    };

    worker.onerror = (event) => {
      finish({
        status: 'error',
        errorName: 'WorkerError',
        error: event.message || 'Code execution failed in Web Worker.',
        logs: [],
        runtimeMs: 0,
      });
    };

    worker.postMessage({ code, functionName, args });
  });
}
