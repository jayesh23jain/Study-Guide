/**
 * Main-thread controller for running JavaScript inside a browser Web Worker.
 * Enforces the hard 3-second timeout by terminating slow/hung workers immediately.
 */

export const EXECUTION_TIMEOUT_MS = 3000;

function launchRunnerWorker(message, timeoutMs = EXECUTION_TIMEOUT_MS) {
  return new Promise((resolve) => {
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
        errorName: 'TimeLimitExceeded',
        error: `Time Limit Exceeded (${timeoutMs / 1000}s) — your solution was too slow or entered an infinite loop.`,
        logs: [],
        runtimeMs: timeoutMs,
      });
    }, timeoutMs);

    worker.onmessage = (event) => finish(event.data);

    worker.onerror = (event) => {
      finish({
        status: 'error',
        errorName: 'WorkerError',
        error: event.message || 'Code execution failed in Web Worker.',
        logs: [],
        runtimeMs: 0,
      });
    };

    worker.postMessage(message);
  });
}

export function runCodeInWorker({
  code,
  functionName = '',
  args = [],
  timeoutMs = EXECUTION_TIMEOUT_MS,
}) {
  return launchRunnerWorker(
    { mode: 'direct', code, functionName, args },
    timeoutMs
  );
}

/**
 * Runs a saved seedTest directly inside a fresh browser Web Worker (3s timeout)
 * without sending massive arrays over HTTP or postMessage.
 */
export function runSeedTestInWorker({
  code,
  functionName = '',
  seedTest,
  inputGenerator = '',
  params = [],
  constraints = [],
  timeoutMs = EXECUTION_TIMEOUT_MS,
}) {
  return launchRunnerWorker(
    {
      mode: 'seed',
      code,
      functionName,
      seedTest,
      inputGenerator,
      params,
      constraints,
    },
    timeoutMs
  );
}
