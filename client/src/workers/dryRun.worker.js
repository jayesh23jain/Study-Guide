/**
 * Instrumentation-only Web Worker for Phase 3 Dry Run.
 *
 * Security separation:
 * - This worker ONLY lazy-loads `@babel/standalone` and transforms the AST
 *   using `instrumentCode`. It NEVER calls `new Function` or executes user code.
 * - After instrumentation finishes, `runDryRunInWorker.js` executes the
 *   instrumented code inside the opaque-origin `/sandbox.html` Blob Worker
 *   (no network, no storage, no postMessage spoofing, strict 3-second timeout).
 */

import { instrumentCode } from '../utils/instrumentCode.js';

const JS_IDENTIFIER_RE = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;

function detectFunctionName(code) {
  const fnDecl = code.match(/\bfunction\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(/);
  if (fnDecl) return fnDecl[1];

  const varFn = code.match(
    /\b(?:const|let|var)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)\s*=>|[a-zA-Z_$][a-zA-Z0-9_$]*\s*=>|function\b)/
  );
  if (varFn) return varFn[1];

  return 'solve';
}

let cachedBabel = null;

self.onmessage = async (event) => {
  const { code = '', functionName = '' } = event.data || {};
  const targetName = (functionName || '').trim() || detectFunctionName(code);

  if (!JS_IDENTIFIER_RE.test(targetName)) {
    self.postMessage({
      phase: 'done',
      status: 'error',
      errorName: 'ConfigurationError',
      error: `Invalid function name "${targetName}".`,
      steps: [],
      truncated: false,
      runtimeMs: 0,
    });
    return;
  }

  try {
    if (!cachedBabel) {
      cachedBabel = await import('@babel/standalone');
    }
    const instrumentedCode = instrumentCode(cachedBabel, code);
    self.postMessage({
      phase: 'instrumented',
      status: 'ok',
      instrumentedCode,
      targetName,
    });
  } catch (err) {
    self.postMessage({
      phase: 'done',
      status: 'error',
      errorName: err?.name || 'SyntaxError',
      error: err?.message || 'Could not parse JavaScript code for Dry Run.',
      steps: [],
      truncated: false,
      runtimeMs: 0,
    });
  }
};
