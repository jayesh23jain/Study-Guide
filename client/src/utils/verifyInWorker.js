/**
 * Main-thread launcher for verifying AI-generated solutions and building tiered
 * tests strictly inside the opaque-origin browser sandbox (`/sandbox.html` +
 * locked-down Blob Worker) with a 3-second timeout. Never falls back unsandboxed.
 */

import { verifyBundleInSandbox } from './sandboxBridge.js';

export const VERIFY_TIMEOUT_MS = 3000;

export function verifyBundleInWorker(payload, timeoutMs = VERIFY_TIMEOUT_MS) {
  return verifyBundleInSandbox(payload, timeoutMs);
}
