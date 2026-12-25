/**
 * Isolated browser Web Worker that executes user code and reference solutions.
 * Per AGENTS.md, NO user, AI-written, or reference code ever runs on the server.
 * If code enters an infinite loop, the main thread calls worker.terminate() after 3s.
 */

const MAX_LOG_LINES = 100;
const JS_IDENTIFIER_RE = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;

// Safely stringify values passed to console.log (handles undefined, errors, cycles).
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

// Detect the first declared function name when a user problem has no functionName yet.
function detectFunctionName(code) {
  const fnDecl = code.match(/\bfunction\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(/);
  if (fnDecl) return fnDecl[1];

  const varFn = code.match(
    /\b(?:const|let|var)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)\s*=>|[a-zA-Z_$][a-zA-Z0-9_$]*\s*=>|function\b)/
  );
  if (varFn) return varFn[1];

  return 'solve';
}

// Ensure the return value can be sent via postMessage without throwing DataCloneError.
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

self.onmessage = (event) => {
  const { code, functionName, args = [] } = event.data || {};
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

  // Shadow console inside the evaluated code so all user logs are captured cleanly.
  const capturedConsole = {
    log: (...items) => recordLog('log', items),
    info: (...items) => recordLog('log', items),
    warn: (...items) => recordLog('warn', items),
    error: (...items) => recordLog('error', items),
  };

  const targetName = (functionName || '').trim() || detectFunctionName(code || '');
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

  const startedAt = performance.now();

  try {
    // Compile the code and return the target function so we can invoke it with cloned args.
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
      });
      return;
    }

    // Clone args so mutating arrays inside user code never affects displayed inputs.
    const clonedArgs = structuredClone(args);
    const rawResult = userFn(...clonedArgs);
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
    });
  } catch (err) {
    const runtimeMs = Math.round((performance.now() - startedAt) * 100) / 100;
    self.postMessage({
      status: 'error',
      errorName: err?.name || 'Error',
      error: err?.message || String(err),
      logs,
      runtimeMs,
    });
  }
};
