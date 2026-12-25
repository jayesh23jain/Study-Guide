/**
 * Main-thread launcher for verifyTests.worker.js with a strict 3-second timeout.
 */

export const VERIFY_TIMEOUT_MS = 3000;

export function verifyBundleInWorker(payload, timeoutMs = VERIFY_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const worker = new Worker(
      new URL('../workers/verifyTests.worker.js', import.meta.url),
      { type: 'module' }
    );

    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate();
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({
        status: 'timeout',
        verificationStatus: 'unverified',
        verificationNote: `Verification timed out after ${timeoutMs / 1000}s in Web Worker.`,
        checkedRandomCount: 0,
        tests: [],
      });
    }, timeoutMs);

    worker.onmessage = (event) => finish(event.data);

    worker.onerror = (event) => {
      finish({
        status: 'error',
        verificationStatus: 'unverified',
        verificationNote: event.message || 'Verification Web Worker failed.',
        checkedRandomCount: 0,
        tests: [],
      });
    };

    worker.postMessage(payload);
  });
}
