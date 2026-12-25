/**
 * Main-thread controller for Phase 3 Dry Run.
 *
 * Key behavior:
 * - Worker is spawned ONLY when Dry run is clicked (lazy-loading Babel).
 * - Reports phase "preparing" while Babel loads & instruments the code.
 * - Starts the strict 3-second timeout ONLY after the worker posts
 *   `{ phase: "running" }` (so Babel load time never eats into the 3s budget).
 */

export const DRY_RUN_TIMEOUT_MS = 3000;

export function runDryRunInWorker({
  code,
  functionName = '',
  args = [],
  timeoutMs = DRY_RUN_TIMEOUT_MS,
  onPhaseChange = null,
}) {
  return new Promise((resolve) => {
    onPhaseChange?.('preparing');

    const worker = new Worker(
      new URL('../workers/dryRun.worker.js', import.meta.url),
      { type: 'module' }
    );

    let settled = false;
    let timer = null;

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      worker.terminate();
      resolve(payload);
    };

    worker.onmessage = (event) => {
      const msg = event.data || {};

      if (msg.phase === 'running') {
        // Start the 3-second execution timeout ONLY after Babel has loaded & instrumented!
        onPhaseChange?.('running');
        timer = setTimeout(() => {
          finish({
            status: 'timeout',
            errorName: 'TimeLimitExceeded',
            error: `Dry run timed out after ${timeoutMs / 1000}s — possible infinite loop.`,
            steps: [],
            truncated: false,
            runtimeMs: timeoutMs,
          });
        }, timeoutMs);
        return;
      }

      finish(msg);
    };

    worker.onerror = (event) => {
      finish({
        status: 'error',
        errorName: 'WorkerError',
        error: event.message || 'Dry run worker failed.',
        steps: [],
        truncated: false,
        runtimeMs: 0,
      });
    };

    worker.postMessage({ code, functionName, args });
  });
}
