/**
 * Isolated browser Web Worker for Phase 3 Dry Run.
 *
 * Two-phase protocol with runDryRunInWorker.js:
 * 1. Dynamically imports `@babel/standalone` (ONLY when Dry run is clicked)
 *    and instruments the user's JavaScript AST.
 * 2. Posts `{ phase: 'running' }` so the main thread starts the 3-second
 *    execution timeout ONLY after Babel has loaded and instrumented the code.
 * 3. Runs the instrumented code up to 500 steps, snapshotting variables
 *    (primitives, Array, Map, Set, objects), console logs, and the full
 *    recursive call stack + current call arguments at every step.
 */

import { instrumentCode } from '../utils/instrumentCode.js';

const MAX_STEPS = 500;
const MAX_COLLECTION_ITEMS = 60;
const MAX_OBJECT_KEYS = 40;
const MAX_SNAPSHOT_DEPTH = 4;
const MAX_STACK_FRAMES = 40;
const MAX_LOG_LINES = 100;
const JS_IDENTIFIER_RE = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;

class StepLimitReached extends Error {
  constructor() {
    super('Step limit reached');
    this.name = 'StepLimitReached';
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

/**
 * Deeply snapshots a JS value at the current execution step so later mutations
 * never rewrite history, preserving Array, Map, Set, and primitives explicitly.
 */
function snapshotValue(value, depth = 0, seen = new WeakSet()) {
  if (value === null) return { __kind: 'null' };
  if (value === undefined) return { __kind: 'undefined' };

  const type = typeof value;
  if (type === 'number') {
    if (Number.isNaN(value)) return { __kind: 'special', value: 'NaN' };
    if (!Number.isFinite(value)) {
      return { __kind: 'special', value: value > 0 ? 'Infinity' : '-Infinity' };
    }
    return { __kind: 'number', value };
  }
  if (type === 'string') {
    const truncated = value.length > 160;
    return {
      __kind: 'string',
      value: truncated ? `${value.slice(0, 160)}...` : value,
      length: value.length,
    };
  }
  if (type === 'boolean') return { __kind: 'boolean', value };
  if (type === 'bigint') return { __kind: 'special', value: `${value}n` };
  if (type === 'function') {
    return { __kind: 'function', name: value.name || 'anonymous' };
  }

  if (depth >= MAX_SNAPSHOT_DEPTH) {
    return { __kind: 'special', value: Array.isArray(value) ? '[Array]' : '[Object]' };
  }

  if (seen.has(value)) {
    return { __kind: 'special', value: '[Circular]' };
  }
  seen.add(value);

  try {
    if (Array.isArray(value)) {
      const items = value
        .slice(0, MAX_COLLECTION_ITEMS)
        .map((item) => snapshotValue(item, depth + 1, seen));
      return {
        __kind: 'Array',
        length: value.length,
        items,
        truncated: value.length > MAX_COLLECTION_ITEMS,
      };
    }

    if (value instanceof Map) {
      const entries = [];
      let count = 0;
      for (const [k, v] of value.entries()) {
        if (count >= MAX_COLLECTION_ITEMS) break;
        entries.push([
          snapshotValue(k, depth + 1, seen),
          snapshotValue(v, depth + 1, seen),
        ]);
        count += 1;
      }
      return {
        __kind: 'Map',
        size: value.size,
        entries,
        truncated: value.size > MAX_COLLECTION_ITEMS,
      };
    }

    if (value instanceof Set) {
      const values = [];
      let count = 0;
      for (const v of value.values()) {
        if (count >= MAX_COLLECTION_ITEMS) break;
        values.push(snapshotValue(v, depth + 1, seen));
        count += 1;
      }
      return {
        __kind: 'Set',
        size: value.size,
        values,
        truncated: value.size > MAX_COLLECTION_ITEMS,
      };
    }

    const keys = Object.keys(value);
    const entries = {};
    for (const key of keys.slice(0, MAX_OBJECT_KEYS)) {
      entries[key] = snapshotValue(value[key], depth + 1, seen);
    }
    return {
      __kind: 'Object',
      size: keys.length,
      entries,
      truncated: keys.length > MAX_OBJECT_KEYS,
    };
  } finally {
    seen.delete(value);
  }
}

function snapshotScope(rawObj) {
  const out = {};
  if (!rawObj || typeof rawObj !== 'object') return out;
  for (const [key, val] of Object.entries(rawObj)) {
    // Skip internal helper functions stored in local vars unless relevant
    if (typeof val === 'function') continue;
    out[key] = snapshotValue(val);
  }
  return out;
}

let cachedBabel = null;

self.onmessage = async (event) => {
  const { code = '', functionName = '', args = [] } = event.data || {};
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

  // ---------- Phase 1: Lazy-load Babel & instrument (BEFORE 3s execution timer) ----------
  let instrumentedCode;
  try {
    if (!cachedBabel) {
      cachedBabel = await import('@babel/standalone');
    }
    instrumentedCode = instrumentCode(cachedBabel, code);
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
    return;
  }

  // Signal main thread that preparation is finished — start the 3-second timeout NOW!
  self.postMessage({ phase: 'running' });

  // ---------- Phase 2: Execute instrumented code up to 500 steps ----------
  const steps = [];
  const callStack = [];
  const logs = [];
  let prevVarStrings = {};
  let truncated = false;
  let frameIdCounter = 0;

  const recordLog = (level, items) => {
    if (logs.length >= MAX_LOG_LINES) return;
    logs.push({ level, text: items.map(formatLogArg).join(' ') });
  };

  const capturedConsole = {
    log: (...items) => recordLog('log', items),
    info: (...items) => recordLog('log', items),
    warn: (...items) => recordLog('warn', items),
    error: (...items) => recordLog('error', items),
  };

  const __enter = (fnName, entryLine, getArgs) => {
    let rawArgs = {};
    try {
      rawArgs = getArgs();
    } catch {
      rawArgs = {};
    }
    callStack.push({
      id: ++frameIdCounter,
      name: fnName,
      entryLine,
      args: snapshotScope(rawArgs),
    });
  };

  const __exit = () => {
    callStack.pop();
  };

  const __trace = (line, getVars, hasReturn = false, returnVal = undefined) => {
    if (steps.length >= MAX_STEPS) {
      truncated = true;
      throw new StepLimitReached();
    }

    let rawVars = {};
    try {
      rawVars = getVars();
    } catch {
      rawVars = {};
    }

    const vars = snapshotScope(rawVars);
    const changedVars = [];
    const nextVarStrings = {};

    for (const [key, snap] of Object.entries(vars)) {
      const serialized = JSON.stringify(snap);
      nextVarStrings[key] = serialized;
      if (prevVarStrings[key] !== serialized) {
        changedVars.push(key);
      }
    }
    prevVarStrings = nextVarStrings;

    const stackSnapshot = callStack
      .slice(-MAX_STACK_FRAMES)
      .map((frame) => ({
        id: frame.id,
        name: frame.name,
        entryLine: frame.entryLine,
        args: frame.args,
      }));

    steps.push({
      step: steps.length + 1,
      line,
      vars,
      changedVars,
      hasReturn: Boolean(hasReturn),
      returnValue: hasReturn ? snapshotValue(returnVal) : null,
      callStack: stackSnapshot,
      stackDepth: callStack.length,
      logs: logs.slice(),
    });
  };

  const startedAt = performance.now();

  try {
    const factory = new Function(
      'console',
      '__trace',
      '__enter',
      '__exit',
      `"use strict";\n${instrumentedCode}\n;\nreturn typeof ${targetName} === "function" ? ${targetName} : null;`
    );

    const userFn = factory(capturedConsole, __trace, __enter, __exit);

    if (typeof userFn !== 'function') {
      self.postMessage({
        phase: 'done',
        status: 'error',
        errorName: 'ReferenceError',
        error: `Function "${targetName}" was not found. Make sure you define function ${targetName}(...).`,
        steps,
        truncated: false,
        runtimeMs: Math.round((performance.now() - startedAt) * 100) / 100,
      });
      return;
    }

    const clonedArgs = structuredClone(args);
    const finalResult = userFn(...clonedArgs);
    const runtimeMs = Math.round((performance.now() - startedAt) * 100) / 100;

    self.postMessage({
      phase: 'done',
      status: 'ok',
      steps,
      truncated: false,
      limit: MAX_STEPS,
      result: snapshotValue(finalResult),
      runtimeMs,
    });
  } catch (err) {
    const runtimeMs = Math.round((performance.now() - startedAt) * 100) / 100;

    if (err instanceof StepLimitReached) {
      self.postMessage({
        phase: 'done',
        status: 'ok',
        steps,
        truncated: true,
        limit: MAX_STEPS,
        result: null,
        runtimeMs,
      });
      return;
    }

    self.postMessage({
      phase: 'done',
      status: 'error',
      errorName: err?.name || 'Error',
      error: err?.message || String(err),
      steps,
      truncated,
      limit: MAX_STEPS,
      runtimeMs,
    });
  }
};
