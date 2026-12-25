/**
 * Isolated browser Web Worker that executes user code and reference solutions.
 * Supports:
 * - mode "direct" (default): runs `code` on pre-supplied `args`.
 * - mode "seed": deterministically generates a large input (up to 1,000,000 items)
 *   from a saved `seedTest` inside the worker so massive arrays are never
 *   stored in MongoDB or copied across postMessage.
 *
 * Per AGENTS.md, NO user, AI-written, or reference code ever runs on the server.
 * If code is slow or infinite-loops, the main thread calls worker.terminate() at 3s.
 */

import {
  describeInputSize,
  formatTruncatedInput,
  generateTierInput,
} from '../utils/testTierPlanner.js';

const MAX_LOG_LINES = 100;
const JS_IDENTIFIER_RE = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;

function formatLogArg(value) {
  if (typeof value === 'string') return value;
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (typeof value === 'function') return `[Function ${value.name || 'anonymous'}]`;
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function detectFunctionName(code) {
  const fnDecl = code.match(/\bfunction\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(/);
  if (fnDecl) return fnDecl[1];

  const varFn = code.match(
    /\b(?:const|let|var)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)\s*=>|[a-zA-Z_$][a-zA-Z0-9_$]*\s*=>|function\b)/
  );
  if (varFn) return varFn[1];

  return 'solve';
}

function sanitizeReturnValue(value) {
  if (value === undefined) {
    return { serializable: true, value: undefined };
  }
  try {
    structuredClone(value);
    return { serializable: true, value };
  } catch {
    return { serializable: false, value: formatLogArg(value) };
  }
}

function compileHelper(code, fnName) {
  const silent = { log() {}, info() {}, warn() {}, error() {} };
  const factory = new Function(
    'console',
    `"use strict";\n${code}\n;\nreturn typeof ${fnName} === "function" ? ${fnName} : null;`
  );
  return factory(silent);
}

self.onmessage = (event) => {
  const {
    mode = 'direct',
    code,
    functionName,
    args = [],
    seedTest = null,
    inputGenerator = '',
    params = [],
    constraints = [],
  } = event.data || {};

  const logs = [];
  let logsTruncated = false;

  const recordLog = (level, items) => {
    if (logs.length >= MAX_LOG_LINES) {
      logsTruncated = true;
      return;
    }
    logs.push({
      level,
      text: items.map(formatLogArg).join(' '),
    });
  };

  const capturedConsole = {
    log: (...items) => recordLog('log', items),
    info: (...items) => recordLog('log', items),
    warn: (...items) => recordLog('warn', items),
    error: (...items) => recordLog('error', items),
  };

  const targetName =
    (functionName || '').trim() || detectFunctionName(code || '');
  if (!JS_IDENTIFIER_RE.test(targetName)) {
    self.postMessage({
      status: 'error',
      errorName: 'ConfigurationError',
      error: `Invalid function name "${targetName}".`,
      logs,
      runtimeMs: 0,
    });
    return;
  }

  let execArgs = args;
  let sizeSummary = '';
  let inputDisplay = '';

  // Seed mode: deterministically rebuild the large input inside this worker
  if (mode === 'seed' && seedTest) {
    let genFn = null;
    if (inputGenerator) {
      try {
        genFn = compileHelper(inputGenerator, 'generateInput');
      } catch {
        genFn = null;
      }
    }

    const built = generateTierInput({
      seed: seedTest.seed,
      params,
      constraints,
      inputGeneratorFn: genFn,
      options: {
        tier: seedTest.tier,
        targetLength: seedTest.sizeHint,
        valueMode: seedTest.valueMode,
      },
    });

    if (!built.ok) {
      self.postMessage({
        status: 'error',
        errorName: 'ConstraintError',
        error: `Could not generate constraint-valid input for ${seedTest.label}: ${built.error}`,
        logs,
        runtimeMs: 0,
      });
      return;
    }

    sizeSummary = describeInputSize(built.input, params);
    inputDisplay = formatTruncatedInput(built.input, params);
    execArgs = params.map((p) => built.input[p.name]);
  }

  const startedAt = performance.now();

  try {
    const factory = new Function(
      'console',
      `"use strict";\n${code}\n;\nreturn typeof ${targetName} === "function" ? ${targetName} : null;`
    );

    const userFn = factory(capturedConsole);

    if (typeof userFn !== 'function') {
      self.postMessage({
        status: 'error',
        errorName: 'ReferenceError',
        error: `Function "${targetName}" was not found. Make sure you define function ${targetName}(...).`,
        logs,
        runtimeMs: Math.round((performance.now() - startedAt) * 100) / 100,
        sizeSummary,
        inputDisplay,
      });
      return;
    }

    // For direct mode, clone args; for seed mode, built.input is already fresh per worker
    const callArgs = mode === 'seed' ? execArgs : structuredClone(execArgs);
    const rawResult = userFn(...callArgs);
    const runtimeMs = Math.round((performance.now() - startedAt) * 100) / 100;

    if (logsTruncated) {
      logs.push({
        level: 'warn',
        text: `Console output truncated after ${MAX_LOG_LINES} lines.`,
      });
    }

    const safe = sanitizeReturnValue(rawResult);

    self.postMessage({
      status: 'ok',
      result: safe.value,
      usedFunctionName: targetName,
      logs,
      runtimeMs,
      sizeSummary,
      inputDisplay,
    });
  } catch (err) {
    const runtimeMs = Math.round((performance.now() - startedAt) * 100) / 100;
    self.postMessage({
      status: 'error',
      errorName: err?.name || 'Error',
      error: err?.message || String(err),
      logs,
      runtimeMs,
      sizeSummary,
      inputDisplay,
    });
  }
};
