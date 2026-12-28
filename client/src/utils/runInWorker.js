/**
 * Main-thread controller for running JavaScript inside the opaque-origin
 * browser code sandbox (`/sandbox.html` + locked-down Blob Worker).
 * Enforces the hard 3-second timeout and fails closed (never runs unsandboxed).
 */

import {
  runCodeInSandbox,
  runSeedTestInSandbox,
} from './sandboxBridge.js';

export const EXECUTION_TIMEOUT_MS = 3000;

export function runCodeInWorker({
  code,
  functionName = '',
  args = [],
  params = [],
  returnType = '',
  timeoutMs = EXECUTION_TIMEOUT_MS,
}) {
  return runCodeInSandbox(
    { code, functionName, args, params, returnType },
    timeoutMs
  );
}

/**
 * Runs a saved seedTest directly inside the opaque-origin sandboxed Web Worker
 * (3s timeout) without sending massive arrays over HTTP or postMessage.
 */
export function runSeedTestInWorker({
  code,
  functionName = '',
  seedTest,
  inputGenerator = '',
  params = [],
  returnType = '',
  constraints = [],
  statement = '',
  returnTraceArgs = false,
  returnSeedArgs = false,
  timeoutMs = EXECUTION_TIMEOUT_MS,
}) {
  return runSeedTestInSandbox(
    {
      code,
      functionName,
      seedTest,
      inputGenerator,
      params,
      returnType,
      constraints,
      statement,
      returnTraceArgs,
      returnSeedArgs,
    },
    timeoutMs
  );
}
