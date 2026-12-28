/**
 * Main-thread controller for Phase 3 Dry Run.
 *
 * Two-stage security & timing architecture:
 * 1. Stage 1 ("preparing"): Lazy-loads `@babel/standalone` inside
 *    `dryRun.worker.js` to parse & instrument the AST ONLY (never runs user code).
 * 2. Stage 2 ("running"): Passes the instrumented code into the opaque-origin
 *    `/sandbox.html` Blob Worker (`runDryRunInstrumentedInSandbox`) and starts
 *    the strict 3-second timeout ONLY NOW (so Babel load time never eats into
 *    the 3s budget, and user code never runs outside the sandbox).
 */

import { runDryRunInstrumentedInSandbox } from './sandboxBridge.js';

export const DRY_RUN_TIMEOUT_MS = 3000;

function instrumentInBabelWorker({ code, functionName }) {
  return new Promise((resolve) => {
    const worker = new Worker(
      new URL('../workers/dryRun.worker.js', import.meta.url),
      { type: 'module' }
    );

    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      worker.terminate();
      resolve(payload);
    };

    worker.onmessage = (event) => finish(event.data || {});

    worker.onerror = (event) => {
      finish({
        phase: 'done',
        status: 'error',
        errorName: 'WorkerError',
        error: event.message || 'Dry run instrumentation worker failed.',
        steps: [],
        truncated: false,
        runtimeMs: 0,
      });
    };

    worker.postMessage({ code, functionName });
  });
}

export async function runDryRunInWorker({
  code,
  functionName = '',
  args = [],
  params = [],
  returnType = '',
  timeoutMs = DRY_RUN_TIMEOUT_MS,
  onPhaseChange = null,
}) {
  onPhaseChange?.('preparing');

  const prep = await instrumentInBabelWorker({ code, functionName });
  if (prep.phase !== 'instrumented' || prep.status !== 'ok') {
    return prep;
  }

  // Start the strict 3-second timeout ONLY after Babel has finished instrumenting
  onPhaseChange?.('running');
  return runDryRunInstrumentedInSandbox(
    {
      instrumentedCode: prep.instrumentedCode,
      targetName: prep.targetName,
      args,
      params,
      returnType,
    },
    timeoutMs
  );
}
