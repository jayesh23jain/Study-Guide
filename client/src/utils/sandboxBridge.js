/**
 * Opaque-origin browser code sandbox bridge.
 *
 * Security model:
 * 1. Hosts a hidden <iframe sandbox="allow-scripts" src="/sandbox.html">
 *    with NO `allow-same-origin` -> unique opaque `null` origin.
 * 2. `/sandbox.html` carries its own strict CSP (`connect-src 'none'`,
 *    `worker-src blob:`, `'unsafe-eval'` ONLY inside `/sandbox.html` so the
 *    main app never needs `'unsafe-eval'`).
 * 3. Every execution runs inside a fresh Blob Worker spawned by `/sandbox.html`.
 *    Before compiling any untrusted code, the worker captures its real
 *    `postMessage` + secret `runNonce` in a private closure and locks down
 *    network, storage, messaging, and worker APIs on BOTH `self` and its
 *    entire prototype chain.
 * 4. Fail-closed: if `/sandbox.html` cannot load or start, this module returns
 *    a clear SandboxError and NEVER falls back to unsandboxed execution.
 */

const SANDBOX_IFRAME_PATH = '/sandbox.html';
const SANDBOX_BOOT_TIMEOUT_MS = 5000;

function stripModuleSyntax(source) {
  return String(source || '')
    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^\s*export\s+(?=(?:const|let|var|function|class)\b)/gm, '');
}

let cachedTreeHelpers = null;
let cachedSeedHelpers = null;
let cachedVerifyHelpers = null;

// Lazy-load Vite ?raw helper modules on first browser execution so Node unit
// tests can import client modules without Vite's ?raw loader.
async function getTreeHelperBundle() {
  if (cachedTreeHelpers !== null) return cachedTreeHelpers;
  const tcMod = await import('./treeCodec.js?raw');
  cachedTreeHelpers = stripModuleSyntax(tcMod.default);
  return cachedTreeHelpers;
}

async function getSeedHelperBundle() {
  if (cachedSeedHelpers !== null) return cachedSeedHelpers;
  const [tcMod, cvMod, tpMod] = await Promise.all([
    import('./treeCodec.js?raw'),
    import('./constraintValidator.js?raw'),
    import('./testTierPlanner.js?raw'),
  ]);
  cachedSeedHelpers = [
    stripModuleSyntax(tcMod.default),
    stripModuleSyntax(cvMod.default),
    stripModuleSyntax(tpMod.default),
  ].join('\n\n');
  return cachedSeedHelpers;
}

async function getVerifyHelperBundle() {
  if (cachedVerifyHelpers !== null) return cachedVerifyHelpers;
  const [tcMod, coMod, cvMod, tpMod] = await Promise.all([
    import('./treeCodec.js?raw'),
    import('./compareOutputs.js?raw'),
    import('./constraintValidator.js?raw'),
    import('./testTierPlanner.js?raw'),
  ]);
  cachedVerifyHelpers = [
    stripModuleSyntax(tcMod.default),
    stripModuleSyntax(coMod.default),
    stripModuleSyntax(cvMod.default),
    stripModuleSyntax(tpMod.default),
  ].join('\n\n');
  return cachedVerifyHelpers;
}

/**
 * Wraps a runner body inside a single-use locked-down Blob Worker.
 * The worker accepts ONE init message ({ runNonce, payload }), captures the
 * real postMessage + runNonce in a closure, strips all network/storage/messaging
 * APIs from `self` and its prototype chain, and then executes `runnerBody`.
 */
function buildSandboxedWorkerScript(helperBundle, runnerBody) {
  return `
(function () {
  'use strict';

  var __initialized = false;

  self.onmessage = function (initEvent) {
    if (__initialized) return;
    __initialized = true;

    var __initData = initEvent && initEvent.data ? initEvent.data : {};
    var __nonce = __initData.runNonce;
    var __payload = __initData.payload || {};

    var __realPostMessage = self.postMessage.bind(self);
    var __structuredClone = self.structuredClone
      ? self.structuredClone.bind(self)
      : function (v) { return JSON.parse(JSON.stringify(v)); };
    var __perfNow =
      typeof performance !== 'undefined' && performance && typeof performance.now === 'function'
        ? function () { return performance.now(); }
        : function () { return Date.now(); };

    var __replied = false;
    function __reply(result) {
      if (__replied) return;
      __replied = true;
      __realPostMessage({ __sandboxNonce: __nonce, payload: result });
    }

    // Lock down network, storage, worker-spawning, and messaging APIs on BOTH
    // self and its full prototype chain BEFORE compiling any untrusted code.
    var __blockedNames = [
      'postMessage',
      'onmessage',
      'onmessageerror',
      'close',
      'importScripts',
      'fetch',
      'XMLHttpRequest',
      'WebSocket',
      'EventSource',
      'BroadcastChannel',
      'MessageChannel',
      'MessagePort',
      'Worker',
      'SharedWorker',
      'indexedDB',
      'caches',
      'localStorage',
      'sessionStorage',
      'openDatabase',
      'FileSystemSyncAccessHandle',
      'webkitRequestFileSystemSync',
      'requestFileSystemSync',
      'addEventListener',
      'removeEventListener',
      'dispatchEvent'
    ];

    var __targets = [];
    var __cur = self;
    while (__cur && __cur !== Object.prototype) {
      __targets.push(__cur);
      try {
        __cur = Object.getPrototypeOf(__cur);
      } catch (_) {
        break;
      }
    }

    for (var __ti = 0; __ti < __targets.length; __ti++) {
      var __t = __targets[__ti];
      for (var __bi = 0; __bi < __blockedNames.length; __bi++) {
        var __name = __blockedNames[__bi];
        try {
          Object.defineProperty(__t, __name, {
            value: undefined,
            writable: false,
            configurable: false,
            enumerable: false
          });
        } catch (_) {
          try {
            delete __t[__name];
          } catch (_) {
            // Non-configurable host property
          }
        }
      }
    }

    if (typeof navigator === 'object' && navigator) {
      var __navTargets = [navigator];
      try {
        var __navProto = Object.getPrototypeOf(navigator);
        if (__navProto && __navProto !== Object.prototype) {
          __navTargets.push(__navProto);
        }
      } catch (_) {}
      var __navBlocked = ['sendBeacon', 'storage', 'locks', 'serviceWorker', 'permissions'];
      for (var __ni = 0; __ni < __navTargets.length; __ni++) {
        for (var __nk = 0; __nk < __navBlocked.length; __nk++) {
          try {
            Object.defineProperty(__navTargets[__ni], __navBlocked[__nk], {
              value: undefined,
              writable: false,
              configurable: false,
              enumerable: false
            });
          } catch (_) {}
        }
      }
    }

    // Helper functions (compareOutputs / constraintValidator / testTierPlanner)
    ${helperBundle}

    // Mode-specific execution body (reads __payload, calls __reply)
    ${runnerBody}
  };
})();
`;
}

const CODE_RUNNER_BODY = `
  var MAX_LOG_LINES = 100;
  var JS_IDENTIFIER_RE = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;

  function formatLogArg(value) {
    if (typeof value === 'string') return value;
    if (value === undefined) return 'undefined';
    if (value === null) return 'null';
    if (typeof value === 'function') return '[Function ' + (value.name || 'anonymous') + ']';
    if (value instanceof Error) return value.name + ': ' + value.message;
    try {
      return JSON.stringify(value);
    } catch (_) {
      return String(value);
    }
  }

  function detectFunctionName(code) {
    var fnDecl = code.match(/\\bfunction\\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\\s*\\(/);
    if (fnDecl) return fnDecl[1];
    var varFn = code.match(
      /\\b(?:const|let|var)\\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\\s*=\\s*(?:async\\s*)?(?:\\([^)]*\\)\\s*=>|[a-zA-Z_$][a-zA-Z0-9_$]*\\s*=>|function\\b)/
    );
    if (varFn) return varFn[1];
    return 'solve';
  }

  function sanitizeReturnValue(value) {
    if (value === undefined) {
      return { serializable: true, value: undefined };
    }
    try {
      __structuredClone(value);
      return { serializable: true, value: value };
    } catch (_) {
      return { serializable: false, value: formatLogArg(value) };
    }
  }

  function compileHelper(code, fnName) {
    var silent = { log: function () {}, info: function () {}, warn: function () {}, error: function () {} };
    var factory = new Function(
      'console',
      'TreeNode',
      '"use strict";\\n' + code + '\\n;\\nreturn typeof ' + fnName + ' === "function" ? ' + fnName + ' : null;'
    );
    return factory(silent, TreeNode);
  }

  var mode = __payload.mode || 'direct';
  var code = __payload.code || '';
  var functionName = __payload.functionName || '';
  var args = __payload.args || [];
  var seedTest = __payload.seedTest || null;
  var inputGenerator = __payload.inputGenerator || '';
  var params = __payload.params || [];
  var returnType = String(__payload.returnType || '');
  var constraints = __payload.constraints || [];
  var statement = String(__payload.statement || '');

  var logs = [];
  var logsTruncated = false;

  function recordLog(level, items) {
    if (logs.length >= MAX_LOG_LINES) {
      logsTruncated = true;
      return;
    }
    var parts = [];
    for (var i = 0; i < items.length; i++) parts.push(formatLogArg(items[i]));
    logs.push({ level: level, text: parts.join(' ') });
  }

  var capturedConsole = {
    log: function () { recordLog('log', arguments); },
    info: function () { recordLog('log', arguments); },
    warn: function () { recordLog('warn', arguments); },
    error: function () { recordLog('error', arguments); }
  };

  var targetName = String(functionName || '').trim() || detectFunctionName(code);
  if (!JS_IDENTIFIER_RE.test(targetName)) {
    __reply({
      status: 'error',
      errorName: 'ConfigurationError',
      error: 'Invalid function name "' + targetName + '".',
      logs: logs,
      runtimeMs: 0
    });
    return;
  }

  var execArgs = args;
  var sizeSummary = '';
  var inputDisplay = '';
  var traceArgs = null;

  if (mode === 'seed' && seedTest) {
    var genFn = null;
    if (inputGenerator) {
      try {
        genFn = compileHelper(inputGenerator, 'generateInput');
      } catch (_) {
        genFn = null;
      }
    }

    var built = generateTierInput({
      seed: seedTest.seed,
      params: params,
      constraints: constraints,
      inputGeneratorFn: genFn,
      options: {
        tier: seedTest.tier,
        targetLength: seedTest.sizeHint,
        valueMode: seedTest.valueMode,
        treeShape: seedTest.treeShape || '',
        uniqueValues: Boolean(seedTest.uniqueValues),
        statement: statement
      }
    });

    if (!built.ok) {
      __reply({
        status: 'error',
        errorName: 'ConstraintError',
        error: 'Could not generate constraint-valid input for ' + seedTest.label + ': ' + built.error,
        logs: logs,
        runtimeMs: 0
      });
      return;
    }

    sizeSummary = describeInputSize(built.input, params);
    inputDisplay = formatTruncatedInput(built.input, params);
    execArgs = params.map(function (p) { return built.input[p.name]; });
    // Keep a lightweight clone for "Dry run this test" (small seeds) OR full seedArgs
    // when a compiled language (C++/Java) needs the exact generated input for WASI stdin.
    if (__payload.returnSeedArgs) {
      try {
        traceArgs = __structuredClone(execArgs);
      } catch (_) {
        traceArgs = null;
      }
    } else if (__payload.returnTraceArgs && Number(seedTest.sizeHint || 0) < 5000) {
      try {
        traceArgs = __structuredClone(execArgs);
      } catch (_) {
        traceArgs = null;
      }
    }
  }

  var startedAt = __perfNow();

  try {
    var factory = new Function(
      'console',
      'TreeNode',
      '"use strict";\\n' + code + '\\n;\\nreturn typeof ' + targetName + ' === "function" ? ' + targetName + ' : null;'
    );
    var userFn = factory(capturedConsole, TreeNode);

    if (typeof userFn !== 'function') {
      __reply({
        status: 'error',
        errorName: 'ReferenceError',
        error: 'Function "' + targetName + '" was not found. Make sure you define function ' + targetName + '(...).',
        logs: logs,
        runtimeMs: Math.round((__perfNow() - startedAt) * 100) / 100,
        sizeSummary: sizeSummary,
        inputDisplay: inputDisplay
      });
      return;
    }

    var callArgs = mode === 'seed' ? execArgs : __structuredClone(execArgs);
    if (Array.isArray(params) && params.length > 0) {
      callArgs = callArgs.map(function (arg, idx) {
        if (params[idx] && params[idx].type === 'tree') {
          return arrayToTree(arg);
        }
        return arg;
      });
    }
    var rawResult = userFn.apply(undefined, callArgs);
    if (returnType === 'tree') {
      rawResult = treeToArray(rawResult);
    }
    var runtimeMs = Math.round((__perfNow() - startedAt) * 100) / 100;

    if (logsTruncated) {
      logs.push({
        level: 'warn',
        text: 'Console output truncated after ' + MAX_LOG_LINES + ' lines.'
      });
    }

    var safe = sanitizeReturnValue(rawResult);
    __reply({
      status: 'ok',
      result: safe.value,
      usedFunctionName: targetName,
      logs: logs,
      runtimeMs: runtimeMs,
      sizeSummary: sizeSummary,
      inputDisplay: inputDisplay,
      traceArgs: traceArgs
    });
  } catch (err) {
    var errMs = Math.round((__perfNow() - startedAt) * 100) / 100;
    __reply({
      status: 'error',
      errorName: (err && err.name) || 'Error',
      error: (err && err.message) || String(err),
      logs: logs,
      runtimeMs: errMs,
      sizeSummary: sizeSummary,
      inputDisplay: inputDisplay,
      traceArgs: traceArgs
    });
  }
`;

const DRY_RUN_BODY = `
  var MAX_STEPS = 500;
  var MAX_COLLECTION_ITEMS = 60;
  var MAX_OBJECT_KEYS = 40;
  var MAX_SNAPSHOT_DEPTH = 4;
  var MAX_TREE_SNAPSHOT_NODES = 64;
  var MAX_TREE_SNAPSHOT_DEPTH = 12;
  var MAX_STACK_FRAMES = 40;
  var MAX_LOG_LINES = 100;
  var JS_IDENTIFIER_RE = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;

  var __treeNodeIdSeq = 0;
  function __nextTreeNodeId() {
    __treeNodeIdSeq += 1;
    return __treeNodeIdSeq;
  }

  function __ensureNodeId(node) {
    if (!node || typeof node !== 'object') return null;
    if (typeof node.__treeNodeId === 'number') return node.__treeNodeId;
    var id = __nextTreeNodeId();
    try {
      Object.defineProperty(node, '__treeNodeId', {
        value: id,
        enumerable: false,
        writable: false,
        configurable: true
      });
    } catch (_) {}
    return id;
  }

  function TrackedTreeNode(val, left, right) {
    this.val = val === undefined ? 0 : val;
    this.left = left === undefined ? null : left;
    this.right = right === undefined ? null : right;
    __ensureNodeId(this);
  }
  TrackedTreeNode.prototype = Object.create(TreeNode.prototype);
  TrackedTreeNode.prototype.constructor = TrackedTreeNode;

  function snapshotTreeStructure(root) {
    if (!root || !isTreeNodeLike(root)) {
      return {
        __kind: 'TreeSnapshot',
        root: null,
        nodeCount: 0,
        height: 0,
        truncated: false
      };
    }

    var visited = new Set();
    var nodeCount = 0;
    var maxHeight = 0;
    var truncated = false;

    function cloneSubtree(node, depth) {
      if (!node || !isTreeNodeLike(node)) return null;
      if (visited.has(node)) {
        truncated = true;
        return null;
      }
      if (depth > MAX_TREE_SNAPSHOT_DEPTH || nodeCount >= MAX_TREE_SNAPSHOT_NODES) {
        truncated = true;
        return null;
      }
      visited.add(node);
      nodeCount += 1;
      if (depth > maxHeight) maxHeight = depth;

      return {
        nodeId: __ensureNodeId(node),
        val: node.val,
        left: cloneSubtree(node.left, depth + 1),
        right: cloneSubtree(node.right, depth + 1)
      };
    }

    var clonedRoot = cloneSubtree(root, 1);
    return {
      __kind: 'TreeSnapshot',
      root: clonedRoot,
      nodeCount: nodeCount,
      height: maxHeight,
      truncated: truncated
    };
  }

  function StepLimitReached() {
    this.name = 'StepLimitReached';
    this.message = 'Step limit reached';
  }
  StepLimitReached.prototype = Object.create(Error.prototype);
  StepLimitReached.prototype.constructor = StepLimitReached;

  function formatLogArg(value) {
    if (typeof value === 'string') return value;
    if (value === undefined) return 'undefined';
    if (value === null) return 'null';
    if (typeof value === 'function') return '[Function ' + (value.name || 'anonymous') + ']';
    if (value instanceof Error) return value.name + ': ' + value.message;
    try {
      return JSON.stringify(value);
    } catch (_) {
      return String(value);
    }
  }

  function snapshotValue(value, depth, seen) {
    if (depth === undefined) depth = 0;
    if (seen === undefined) seen = new WeakSet();
    if (value === null) return { __kind: 'null' };
    if (value === undefined) return { __kind: 'undefined' };

    var type = typeof value;
    if (type === 'number') {
      if (Number.isNaN(value)) return { __kind: 'special', value: 'NaN' };
      if (!Number.isFinite(value)) {
        return { __kind: 'special', value: value > 0 ? 'Infinity' : '-Infinity' };
      }
      return { __kind: 'number', value: value };
    }
    if (type === 'string') {
      var truncated = value.length > 160;
      return {
        __kind: 'string',
        value: truncated ? value.slice(0, 160) + '...' : value,
        length: value.length
      };
    }
    if (type === 'boolean') return { __kind: 'boolean', value: value };
    if (type === 'bigint') return { __kind: 'special', value: value + 'n' };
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
      if (isTreeNodeLike(value)) {
        return {
          __kind: 'TreeNode',
          nodeId: __ensureNodeId(value),
          val: value.val,
          hasLeft: Boolean(value.left),
          hasRight: Boolean(value.right)
        };
      }
      if (Array.isArray(value)) {
        var items = value.slice(0, MAX_COLLECTION_ITEMS).map(function (item) {
          return snapshotValue(item, depth + 1, seen);
        });
        return {
          __kind: 'Array',
          length: value.length,
          items: items,
          truncated: value.length > MAX_COLLECTION_ITEMS
        };
      }
      if (value instanceof Map) {
        var mapEntries = [];
        var mCount = 0;
        value.forEach(function (v, k) {
          if (mCount >= MAX_COLLECTION_ITEMS) return;
          mapEntries.push([
            snapshotValue(k, depth + 1, seen),
            snapshotValue(v, depth + 1, seen)
          ]);
          mCount += 1;
        });
        return {
          __kind: 'Map',
          size: value.size,
          entries: mapEntries,
          truncated: value.size > MAX_COLLECTION_ITEMS
        };
      }
      if (value instanceof Set) {
        var setValues = [];
        var sCount = 0;
        value.forEach(function (v) {
          if (sCount >= MAX_COLLECTION_ITEMS) return;
          setValues.push(snapshotValue(v, depth + 1, seen));
          sCount += 1;
        });
        return {
          __kind: 'Set',
          size: value.size,
          values: setValues,
          truncated: value.size > MAX_COLLECTION_ITEMS
        };
      }
      var keys = Object.keys(value);
      var objEntries = {};
      var maxK = Math.min(keys.length, MAX_OBJECT_KEYS);
      for (var i = 0; i < maxK; i++) {
        objEntries[keys[i]] = snapshotValue(value[keys[i]], depth + 1, seen);
      }
      return {
        __kind: 'Object',
        size: keys.length,
        entries: objEntries,
        truncated: keys.length > MAX_OBJECT_KEYS
      };
    } finally {
      seen.delete(value);
    }
  }

  function snapshotScope(rawObj) {
    var out = {};
    if (!rawObj || typeof rawObj !== 'object') return out;
    var entries = Object.entries(rawObj);
    for (var i = 0; i < entries.length; i++) {
      var key = entries[i][0];
      var val = entries[i][1];
      if (typeof val === 'function') continue;
      out[key] = snapshotValue(val);
    }
    return out;
  }

  var instrumentedCode = __payload.instrumentedCode || '';
  var targetName = String(__payload.targetName || '').trim();
  var args = __payload.args || [];
  var params = __payload.params || [];
  var returnType = String(__payload.returnType || '');
  var inputTreeRoots = [];

  if (!JS_IDENTIFIER_RE.test(targetName)) {
    __reply({
      phase: 'done',
      status: 'error',
      errorName: 'ConfigurationError',
      error: 'Invalid function name "' + targetName + '".',
      steps: [],
      truncated: false,
      runtimeMs: 0
    });
    return;
  }

  var steps = [];
  var callStack = [];
  var logs = [];
  var prevVarStrings = {};
  var truncated = false;
  var frameIdCounter = 0;

  function recordLog(level, items) {
    if (logs.length >= MAX_LOG_LINES) return;
    var parts = [];
    for (var i = 0; i < items.length; i++) parts.push(formatLogArg(items[i]));
    logs.push({ level: level, text: parts.join(' ') });
  }

  var capturedConsole = {
    log: function () { recordLog('log', arguments); },
    info: function () { recordLog('log', arguments); },
    warn: function () { recordLog('warn', arguments); },
    error: function () { recordLog('error', arguments); }
  };

  function __enter(fnName, entryLine, getArgs) {
    var rawArgs = {};
    try {
      rawArgs = getArgs();
    } catch (_) {
      rawArgs = {};
    }
    callStack.push({
      id: ++frameIdCounter,
      name: fnName,
      entryLine: entryLine,
      args: snapshotScope(rawArgs)
    });
  }

  function __exit() {
    callStack.pop();
  }

  function __trace(line, getVars, hasReturn, returnVal) {
    if (steps.length >= MAX_STEPS) {
      truncated = true;
      throw new StepLimitReached();
    }
    var rawVars = {};
    try {
      rawVars = getVars();
    } catch (_) {
      rawVars = {};
    }
    var vars = snapshotScope(rawVars);
    var changedVars = [];
    var nextVarStrings = {};
    var varEntries = Object.entries(vars);
    for (var i = 0; i < varEntries.length; i++) {
      var k = varEntries[i][0];
      var snap = varEntries[i][1];
      var serialized = JSON.stringify(snap);
      nextVarStrings[k] = serialized;
      if (prevVarStrings[k] !== serialized) {
        changedVars.push(k);
      }
    }
    prevVarStrings = nextVarStrings;

    var stackSnapshot = callStack.slice(-MAX_STACK_FRAMES).map(function (frame) {
      return {
        id: frame.id,
        name: frame.name,
        entryLine: frame.entryLine,
        args: frame.args
      };
    });

    var treeSnapshots =
      inputTreeRoots.length > 0
        ? inputTreeRoots.map(function (entry) {
            return {
              name: entry.name,
              snapshot: snapshotTreeStructure(entry.root)
            };
          })
        : [];

    steps.push({
      step: steps.length + 1,
      line: line,
      vars: vars,
      changedVars: changedVars,
      hasReturn: Boolean(hasReturn),
      returnValue: hasReturn ? snapshotValue(returnVal) : null,
      callStack: stackSnapshot,
      stackDepth: callStack.length,
      trees: treeSnapshots,
      logs: logs.slice()
    });
  }

  var startedAt = __perfNow();

  try {
    var factory = new Function(
      'console',
      'TreeNode',
      '__trace',
      '__enter',
      '__exit',
      '"use strict";\\n' + instrumentedCode + '\\n;\\nreturn typeof ' + targetName + ' === "function" ? ' + targetName + ' : null;'
    );
    var userFn = factory(capturedConsole, TrackedTreeNode, __trace, __enter, __exit);

    if (typeof userFn !== 'function') {
      __reply({
        phase: 'done',
        status: 'error',
        errorName: 'ReferenceError',
        error: 'Function "' + targetName + '" was not found. Make sure you define function ' + targetName + '(...).',
        steps: steps,
        truncated: false,
        runtimeMs: Math.round((__perfNow() - startedAt) * 100) / 100
      });
      return;
    }

    var clonedArgs = __structuredClone(args);
    if (Array.isArray(params) && params.length > 0) {
      clonedArgs = clonedArgs.map(function (arg, idx) {
        if (params[idx] && params[idx].type === 'tree') {
          var treeRoot = arrayToTree(arg, {
            tagIds: true,
            nextIdFn: __nextTreeNodeId
          });
          inputTreeRoots.push({
            name: params[idx].name || 'root',
            root: treeRoot
          });
          return treeRoot;
        }
        return arg;
      });
    }
    var finalResult = userFn.apply(undefined, clonedArgs);
    var runtimeMs = Math.round((__perfNow() - startedAt) * 100) / 100;

    var finalSnap =
      returnType === 'tree'
        ? snapshotValue(treeToArray(finalResult))
        : snapshotValue(finalResult);

    __reply({
      phase: 'done',
      status: 'ok',
      steps: steps,
      truncated: false,
      limit: MAX_STEPS,
      result: finalSnap,
      runtimeMs: runtimeMs
    });
  } catch (err) {
    var errMs = Math.round((__perfNow() - startedAt) * 100) / 100;
    if (err instanceof StepLimitReached) {
      __reply({
        phase: 'done',
        status: 'ok',
        steps: steps,
        truncated: true,
        limit: MAX_STEPS,
        result: null,
        runtimeMs: errMs
      });
      return;
    }
    __reply({
      phase: 'done',
      status: 'error',
      errorName: (err && err.name) || 'Error',
      error: (err && err.message) || String(err),
      steps: steps,
      truncated: truncated,
      limit: MAX_STEPS,
      runtimeMs: errMs
    });
  }
`;

const VERIFY_TESTS_BODY = `
  var RANDOM_TEST_COUNT = 200;
  var MAX_GENERATOR_ATTEMPTS = 600;
  var SAVED_SMALL_RANDOM_COUNT = 10;
  var JS_IDENTIFIER_RE = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;

  function compileFunction(code, fnName) {
    if (!code || !JS_IDENTIFIER_RE.test(fnName)) {
      throw new Error('Invalid or missing function "' + fnName + '".');
    }
    var silentConsole = {
      log: function () {},
      info: function () {},
      warn: function () {},
      error: function () {}
    };
    var factory = new Function(
      'console',
      'TreeNode',
      '"use strict";\\n' + code + '\\n;\\nreturn typeof ' + fnName + ' === "function" ? ' + fnName + ' : null;'
    );
    var fn = factory(silentConsole, TreeNode);
    if (typeof fn !== 'function') {
      throw new Error('Function "' + fnName + '" was not found in generated code.');
    }
    return fn;
  }

  var mode = __payload.mode || 'full';
  var functionName = __payload.functionName;
  var params = __payload.params || [];
  var returnType = String(__payload.returnType || '');
  var constraints = __payload.constraints || [];
  var statement = String(__payload.statement || '');
  var examples = __payload.examples || [];
  var existingTests = __payload.existingTests || [];
  var anyOrder = Boolean(__payload.anyOrder);
  var referenceSolution = __payload.referenceSolution || '';
  var bruteForceSolution = __payload.bruteForceSolution || '';
  var inputGenerator = __payload.inputGenerator || '';

  function prepareCallArgs(rawArgs) {
    var cloned = __structuredClone(rawArgs);
    return cloned.map(function (arg, idx) {
      if (params[idx] && params[idx].type === 'tree') {
        return arrayToTree(arg);
      }
      return arg;
    });
  }

  function normalizeOutput(rawOut) {
    if (returnType === 'tree') {
      return treeToArray(rawOut);
    }
    return rawOut;
  }

  try {
    var refFn = compileFunction(referenceSolution, functionName);

    var bruteFn = null;
    if (bruteForceSolution) {
      try {
        bruteFn = compileFunction(bruteForceSolution, functionName);
      } catch (err) {
        if (mode === 'full') throw err;
      }
    } else if (mode === 'full') {
      throw new Error('Missing bruteForceSolution for verification.');
    }

    var genFn = null;
    if (inputGenerator) {
      try {
        genFn = compileFunction(inputGenerator, 'generateInput');
      } catch (err) {
        if (mode === 'full') throw err;
      }
    } else if (mode === 'full') {
      throw new Error('Missing inputGenerator for verification.');
    }

    var plan = buildTierPlan(params, constraints, { statement: statement });
    var smallEdgeSpecs = plan.smallEdgeSpecs;
    var largeSeedSpecs = plan.largeSeedSpecs;
    var warnings = plan.warnings;
    var uniqueRequired = requiresUniqueValues(constraints, statement);
    var paramLinks = detectScalarInTreeLinks(params, constraints, statement);

    var verified = true;
    var issues = [];
    var savedExamples = [];
    var smallEdgeTests = [];
    var smallRandomPool = [];
    var seenSmallKeys = new Set();

    var sourceExamples =
      examples.length > 0
        ? examples
        : existingTests.filter(function (t) { return t.isExample; });

    for (var i = 0; i < sourceExamples.length; i++) {
      var ex = sourceExamples[i];
      var exArgs = params.map(function (p) { return ex.input && ex.input[p.name]; });
      try {
        var refOut = normalizeOutput(refFn.apply(undefined, prepareCallArgs(exArgs)));
        if (!areOutputsEqual(refOut, ex.expected, anyOrder)) {
          verified = false;
          issues.push(
            'Example ' + (i + 1) + ' mismatch: expected ' + JSON.stringify(ex.expected) + ', reference returned ' + JSON.stringify(refOut)
          );
        }
        savedExamples.push({
          input: __structuredClone(ex.input),
          expected: __structuredClone(ex.expected),
          isExample: true,
          explanation: ex.explanation || '',
          label: 'Example ' + (i + 1),
          sizeSummary: describeInputSize(ex.input, params)
        });
        seenSmallKeys.add(JSON.stringify(ex.input));
      } catch (err) {
        verified = false;
        issues.push('Example ' + (i + 1) + ' threw: ' + err.message);
      }
    }

    for (var se = 0; se < smallEdgeSpecs.length; se++) {
      var spec = smallEdgeSpecs[se];
      var generated = generateTierInput({
        seed: spec.seed,
        params: params,
        constraints: constraints,
        inputGeneratorFn: genFn,
        options: {
          tier: spec.tier,
          targetLength: spec.sizeHint,
          valueMode: spec.valueMode,
          treeShape: spec.treeShape || '',
          uniqueValues: Boolean(spec.uniqueValues),
          statement: statement,
          links: paramLinks
        }
      });

      if (!generated.ok) {
        warnings.push(spec.label + ' could not be generated: ' + generated.error);
        continue;
      }

      var edgeArgs = params.map(function (p) { return generated.input[p.name]; });
      try {
        var edgeRefOut = normalizeOutput(refFn.apply(undefined, prepareCallArgs(edgeArgs)));
        if (bruteFn) {
          var edgeBruteOut = normalizeOutput(bruteFn.apply(undefined, prepareCallArgs(edgeArgs)));
          if (!areOutputsEqual(edgeRefOut, edgeBruteOut, anyOrder)) {
            verified = false;
            issues.push(
              spec.label + ' mismatch: reference=' + JSON.stringify(edgeRefOut) + ', bruteForce=' + JSON.stringify(edgeBruteOut)
            );
            continue;
          }
        }
        var edgeKey = JSON.stringify(generated.input);
        if (!seenSmallKeys.has(edgeKey)) {
          seenSmallKeys.add(edgeKey);
          smallEdgeTests.push({
            input: __structuredClone(generated.input),
            expected: __structuredClone(edgeRefOut),
            isExample: false,
            explanation: '',
            label: spec.label,
            sizeSummary: describeInputSize(generated.input, params)
          });
        }
      } catch (err) {
        warnings.push(spec.label + ' failed during verification: ' + err.message);
      }
    }

    var validRandomCount = 0;
    var randomMismatches = 0;
    var firstMismatchNote = '';

    if (bruteFn && genFn) {
      var rng = createRng();
      var attempts = 0;

      while (validRandomCount < RANDOM_TEST_COUNT && attempts < MAX_GENERATOR_ATTEMPTS) {
        attempts += 1;
        var candidateInput;
        try {
          candidateInput = genFn(rng, {
            tier: 'small',
            valueMode: 'random',
            uniqueValues: uniqueRequired
          });
        } catch (err) {
          verified = false;
          issues.push('Input generator threw on attempt ' + attempts + ': ' + err.message);
          break;
        }

        var check = validateInputAgainstConstraints(candidateInput, params, constraints, {
          uniqueValues: uniqueRequired,
          statement: statement,
          links: paramLinks
        });
        if (!check.ok) continue;

        validRandomCount += 1;
        var randArgs = params.map(function (p) { return candidateInput[p.name]; });

        try {
          var rRefOut = normalizeOutput(refFn.apply(undefined, prepareCallArgs(randArgs)));
          var rBruteOut = normalizeOutput(bruteFn.apply(undefined, prepareCallArgs(randArgs)));

          if (!areOutputsEqual(rRefOut, rBruteOut, anyOrder)) {
            randomMismatches += 1;
            if (!firstMismatchNote) {
              firstMismatchNote =
                'Random test #' + validRandomCount + ' mismatch: reference=' + JSON.stringify(rRefOut) + ', bruteForce=' + JSON.stringify(rBruteOut);
            }
            continue;
          }

          var randKey = JSON.stringify(candidateInput);
          if (!seenSmallKeys.has(randKey) && smallRandomPool.length < SAVED_SMALL_RANDOM_COUNT) {
            seenSmallKeys.add(randKey);
            smallRandomPool.push({
              input: __structuredClone(candidateInput),
              expected: __structuredClone(rRefOut),
              isExample: false,
              explanation: '',
              label: 'Small random #' + (smallRandomPool.length + 1),
              sizeSummary: describeInputSize(candidateInput, params)
            });
          }
        } catch (err) {
          randomMismatches += 1;
          if (!firstMismatchNote) {
            firstMismatchNote = 'Random test #' + validRandomCount + ' threw: ' + err.message;
          }
        }
      }

      if (validRandomCount < RANDOM_TEST_COUNT) {
        verified = false;
        issues.push('Only ' + validRandomCount + '/' + RANDOM_TEST_COUNT + ' generated inputs satisfied the constraints.');
      }
      if (randomMismatches > 0) {
        verified = false;
        issues.push(randomMismatches + ' mismatch(es) across ' + validRandomCount + ' random tests. ' + firstMismatchNote);
      }
    }

    var verifiedSeedTests = [];
    for (var ls = 0; ls < largeSeedSpecs.length; ls++) {
      var lSpec = largeSeedSpecs[ls];
      var lGen = generateTierInput({
        seed: lSpec.seed,
        params: params,
        constraints: constraints,
        inputGeneratorFn: genFn,
        options: {
          tier: lSpec.tier,
          targetLength: lSpec.sizeHint,
          valueMode: lSpec.valueMode,
          treeShape: lSpec.treeShape || '',
          uniqueValues: Boolean(lSpec.uniqueValues),
          statement: statement,
          links: paramLinks
        }
      });

      if (!lGen.ok) {
        warnings.push(lSpec.label + ' (size ' + lSpec.sizeHint.toLocaleString('en-US') + ') could not be generated: ' + lGen.error);
        continue;
      }

      var lSizeSummary = describeInputSize(lGen.input, params);
      var lArgs = params.map(function (p) { return lGen.input[p.name]; });

      try {
        var lStart = __perfNow();
        var lRawOut = refFn.apply(undefined, prepareCallArgs(lArgs));
        normalizeOutput(lRawOut);
        var refMs = Math.round(__perfNow() - lStart);
        if (refMs > 2500) {
          warnings.push(
            lSpec.label + ' (' + lSizeSummary + ') reference solution was slow (' + refMs + ' ms) — skipped to avoid false timeouts.'
          );
          continue;
        }
        verifiedSeedTests.push({
          label: lSpec.label,
          tier: lSpec.tier,
          seed: lSpec.seed,
          sizeHint: lSpec.sizeHint,
          valueMode: lSpec.valueMode,
          treeShape: lSpec.treeShape || '',
          uniqueValues: Boolean(lSpec.uniqueValues),
          sizeSummary: lSizeSummary,
          cappedFrom: lSpec.cappedFrom != null ? lSpec.cappedFrom : null
        });
      } catch (err) {
        warnings.push(
          lSpec.label + ' (' + lSizeSummary + ') could not be verified by reference solution: ' + err.message
        );
      }
    }

    var baseSmallTests =
      mode === 'upgrade-only' && smallRandomPool.length === 0
        ? existingTests
            .filter(function (t) { return !t.isExample; })
            .map(function (t, idx) {
              return Object.assign({}, t, {
                label: t.label || 'Small test #' + (idx + 1),
                sizeSummary: t.sizeSummary || describeInputSize(t.input, params)
              });
            })
        : smallRandomPool;

    var finalTests = savedExamples.concat(smallEdgeTests, baseSmallTests);
    if (savedExamples.length === 0 && finalTests.length > 0) {
      finalTests[0].isExample = true;
      finalTests[0].label = 'Example 1';
      if (finalTests[1]) {
        finalTests[1].isExample = true;
        finalTests[1].label = 'Example 2';
      }
    }

    __reply({
      status: 'ok',
      verificationStatus: verified ? 'verified' : 'unverified',
      verificationNote: verified
        ? 'Verified against ' + savedExamples.length + ' example(s), ' + validRandomCount + ' small random tests, and ' + verifiedSeedTests.length + ' large seed test(s).'
        : issues.join(' | '),
      checkedRandomCount: validRandomCount,
      tests: finalTests,
      seedTests: verifiedSeedTests,
      tierWarnings: warnings
    });
  } catch (err) {
    __reply({
      status: 'error',
      verificationStatus: 'unverified',
      verificationNote: (err && err.message) || 'Verification failed in sandboxed worker.',
      checkedRandomCount: 0,
      tests: [],
      seedTests: [],
      tierWarnings: [(err && err.message) || 'Could not generate tiered tests.']
    });
  }
`;

// Lazy-assembled worker scripts (so Node unit tests never hit Vite ?raw imports)
let cachedDirectWorkerScript = null;
let cachedDryRunWorkerScript = null;
let cachedSeedWorkerScript = null;
let cachedVerifyWorkerScript = null;

async function getDirectWorkerScript() {
  if (!cachedDirectWorkerScript) {
    cachedDirectWorkerScript = buildSandboxedWorkerScript(
      await getTreeHelperBundle(),
      CODE_RUNNER_BODY
    );
  }
  return cachedDirectWorkerScript;
}

async function getDryRunWorkerScript() {
  if (!cachedDryRunWorkerScript) {
    cachedDryRunWorkerScript = buildSandboxedWorkerScript(
      await getTreeHelperBundle(),
      DRY_RUN_BODY
    );
  }
  return cachedDryRunWorkerScript;
}

async function getSeedWorkerScript() {
  if (!cachedSeedWorkerScript) {
    cachedSeedWorkerScript = buildSandboxedWorkerScript(
      await getSeedHelperBundle(),
      CODE_RUNNER_BODY
    );
  }
  return cachedSeedWorkerScript;
}

async function getVerifyWorkerScript() {
  if (!cachedVerifyWorkerScript) {
    cachedVerifyWorkerScript = buildSandboxedWorkerScript(
      await getVerifyHelperBundle(),
      VERIFY_TESTS_BODY
    );
  }
  return cachedVerifyWorkerScript;
}

// ---------- Opaque-origin sandbox iframe lifecycle (fail-closed) ----------

let activeIframe = null;
let readyPromise = null;
const pendingRuns = new Map(); // runNonce -> { resolve, timer, onError }

function generateRunNonce() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function teardownSandboxFrame(errorMessage = null) {
  if (activeIframe) {
    try {
      activeIframe.remove();
    } catch {
      // ignore
    }
  }
  activeIframe = null;
  readyPromise = null;

  if (errorMessage) {
    for (const [nonce, entry] of Array.from(pendingRuns.entries())) {
      pendingRuns.delete(nonce);
      clearTimeout(entry.timer);
      entry.resolve(entry.onError('SandboxError', errorMessage));
    }
  }
}

let messageListenerAttached = false;

function attachGlobalMessageListener() {
  if (messageListenerAttached || typeof window === 'undefined') return;
  messageListenerAttached = true;

  window.addEventListener('message', (event) => {
    // Only trust messages originating from our currently active sandbox iframe
    if (!activeIframe || event.source !== activeIframe.contentWindow) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;

    if (data.type === 'sandbox:result' && typeof data.runNonce === 'string') {
      const entry = pendingRuns.get(data.runNonce);
      if (!entry) return;
      pendingRuns.delete(data.runNonce);
      clearTimeout(entry.timer);
      entry.resolve(data.result);
      return;
    }

    if (
      data.type === 'sandbox:worker-error' &&
      typeof data.runNonce === 'string'
    ) {
      const entry = pendingRuns.get(data.runNonce);
      if (!entry) return;
      pendingRuns.delete(data.runNonce);
      clearTimeout(entry.timer);
      entry.resolve(
        entry.onError(
          'WorkerError',
          data.message || 'Code execution failed in sandboxed worker.'
        )
      );
    }
  });
}

function ensureSandboxReady() {
  if (typeof window === 'undefined' || typeof document === 'undefined' || !document.body) {
    return Promise.reject(
      new Error('Code sandbox requires a browser environment.')
    );
  }

  attachGlobalMessageListener();

  if (readyPromise && activeIframe && activeIframe.isConnected) {
    return readyPromise;
  }

  teardownSandboxFrame();

  readyPromise = new Promise((resolve, reject) => {
    const iframe = document.createElement('iframe');
    // Opaque null origin: allow-scripts ONLY (NEVER allow-same-origin)
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('title', 'Code execution sandbox');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.display = 'none';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.style.position = 'absolute';

    activeIframe = iframe;

    let settled = false;

    let postLoadTimer = null;

    const cleanupBoot = () => {
      clearTimeout(bootTimer);
      if (postLoadTimer) clearTimeout(postLoadTimer);
      window.removeEventListener('message', onReadyMessage);
    };

    const failBoot = (reason) => {
      if (settled) return;
      settled = true;
      cleanupBoot();
      if (activeIframe === iframe) {
        teardownSandboxFrame();
      } else {
        try {
          iframe.remove();
        } catch {
          // ignore
        }
      }
      reject(new Error(reason));
    };

    const onReadyMessage = (event) => {
      if (event.source !== iframe.contentWindow) return;
      if (event.data && event.data.type === 'sandbox:ready') {
        if (settled) return;
        settled = true;
        cleanupBoot();
        resolve(iframe);
      }
    };

    const bootTimer = setTimeout(() => {
      failBoot(
        'Code sandbox could not start (timed out loading /sandbox.html). Execution was blocked for safety.'
      );
    }, SANDBOX_BOOT_TIMEOUT_MS);

    iframe.addEventListener('load', () => {
      if (settled) return;
      // sandbox.html posts sandbox:ready synchronously before load; allow a short
      // grace window for message delivery, then fail closed if /sandbox.html 404'd.
      postLoadTimer = setTimeout(() => {
        failBoot(
          'Code sandbox did not respond (/sandbox.html may be missing or blocked). Execution was blocked for safety.'
        );
      }, 500);
    });

    iframe.addEventListener('error', () => {
      failBoot(
        'Code sandbox failed to load (/sandbox.html). Execution was blocked for safety.'
      );
    });

    window.addEventListener('message', onReadyMessage);
    iframe.src = SANDBOX_IFRAME_PATH;
    document.body.appendChild(iframe);
  });

  return readyPromise;
}

/**
 * Executes a prepared sandbox worker script inside `/sandbox.html` with a strict
 * timeout. Fails closed with `SandboxError` if the sandbox cannot start —
 * NEVER falls back to unsandboxed execution.
 */
async function executeInSandbox({
  workerScript,
  payload,
  timeoutMs,
  onTimeout,
  onError,
}) {
  let iframe;
  try {
    iframe = await ensureSandboxReady();
  } catch (err) {
    return onError(
      'SandboxError',
      err?.message ||
        'Code sandbox could not start. Execution was blocked for safety.'
    );
  }

  if (!iframe.contentWindow) {
    teardownSandboxFrame();
    return onError(
      'SandboxError',
      'Code sandbox window is unavailable. Execution was blocked for safety.'
    );
  }

  return new Promise((resolve) => {
    const runNonce = generateRunNonce();

    const timer = setTimeout(() => {
      pendingRuns.delete(runNonce);
      try {
        iframe.contentWindow?.postMessage(
          { type: 'sandbox:abort', runNonce },
          '*'
        );
      } catch {
        // ignore
      }
      // If no other runs are active, destroy the iframe too so nothing can linger
      if (pendingRuns.size === 0 && activeIframe === iframe) {
        teardownSandboxFrame();
      }
      resolve(onTimeout());
    }, timeoutMs);

    pendingRuns.set(runNonce, { resolve, timer, onError });

    try {
      iframe.contentWindow.postMessage(
        {
          type: 'sandbox:exec',
          runNonce,
          workerScript,
          payload,
        },
        '*'
      );
    } catch (err) {
      pendingRuns.delete(runNonce);
      clearTimeout(timer);
      teardownSandboxFrame();
      resolve(
        onError(
          'SandboxError',
          err?.message ||
            'Could not communicate with code sandbox. Execution was blocked for safety.'
        )
      );
    }
  });
}

// ---------- Public execution helpers ----------

export async function runCodeInSandbox(
  { code, functionName = '', args = [], params = [], returnType = '' },
  timeoutMs = 3000
) {
  let workerScript;
  try {
    workerScript = await getDirectWorkerScript();
  } catch (err) {
    return {
      status: 'error',
      errorName: 'SandboxError',
      error:
        err?.message ||
        'Could not prepare sandbox helpers. Execution was blocked for safety.',
      logs: [],
      runtimeMs: 0,
    };
  }

  return executeInSandbox({
    workerScript,
    payload: { mode: 'direct', code, functionName, args, params, returnType },
    timeoutMs,
    onTimeout: () => ({
      status: 'timeout',
      errorName: 'TimeLimitExceeded',
      error: `Time Limit Exceeded (${timeoutMs / 1000}s) — your solution was too slow or entered an infinite loop.`,
      logs: [],
      runtimeMs: timeoutMs,
    }),
    onError: (errorName, error) => ({
      status: 'error',
      errorName,
      error,
      logs: [],
      runtimeMs: 0,
    }),
  });
}

export async function runSeedTestInSandbox(
  {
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
  },
  timeoutMs = 3000
) {
  let workerScript;
  try {
    workerScript = await getSeedWorkerScript();
  } catch (err) {
    return {
      status: 'error',
      errorName: 'SandboxError',
      error:
        err?.message ||
        'Could not prepare sandbox helpers. Execution was blocked for safety.',
      logs: [],
      runtimeMs: 0,
    };
  }

  return executeInSandbox({
    workerScript,
    payload: {
      mode: 'seed',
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
    timeoutMs,
    onTimeout: () => ({
      status: 'timeout',
      errorName: 'TimeLimitExceeded',
      error: `Time Limit Exceeded (${timeoutMs / 1000}s) — your solution was too slow or entered an infinite loop.`,
      logs: [],
      runtimeMs: timeoutMs,
    }),
    onError: (errorName, error) => ({
      status: 'error',
      errorName,
      error,
      logs: [],
      runtimeMs: 0,
    }),
  });
}

export async function runDryRunInstrumentedInSandbox(
  { instrumentedCode, targetName, args = [], params = [], returnType = '' },
  timeoutMs = 3000
) {
  let workerScript;
  try {
    workerScript = await getDryRunWorkerScript();
  } catch (err) {
    return {
      phase: 'done',
      status: 'error',
      errorName: 'SandboxError',
      error:
        err?.message ||
        'Could not prepare dry run sandbox helpers. Execution was blocked for safety.',
      steps: [],
      truncated: false,
      runtimeMs: 0,
    };
  }

  return executeInSandbox({
    workerScript,
    payload: { instrumentedCode, targetName, args, params, returnType },
    timeoutMs,
    onTimeout: () => ({
      phase: 'done',
      status: 'timeout',
      errorName: 'TimeLimitExceeded',
      error: `Dry run timed out after ${timeoutMs / 1000}s — possible infinite loop.`,
      steps: [],
      truncated: false,
      runtimeMs: timeoutMs,
    }),
    onError: (errorName, error) => ({
      phase: 'done',
      status: 'error',
      errorName,
      error,
      steps: [],
      truncated: false,
      runtimeMs: 0,
    }),
  });
}

export async function verifyBundleInSandbox(payload, timeoutMs = 3000) {
  let workerScript;
  try {
    workerScript = await getVerifyWorkerScript();
  } catch (err) {
    return {
      status: 'error',
      errorName: 'SandboxError',
      verificationStatus: 'unverified',
      verificationNote:
        err?.message ||
        'Could not prepare verification sandbox helpers. Execution was blocked for safety.',
      checkedRandomCount: 0,
      tests: [],
      seedTests: [],
      tierWarnings: [
        err?.message || 'Could not prepare verification sandbox helpers.',
      ],
    };
  }

  return executeInSandbox({
    workerScript,
    payload,
    timeoutMs,
    onTimeout: () => ({
      status: 'timeout',
      verificationStatus: 'unverified',
      verificationNote: `Verification timed out after ${timeoutMs / 1000}s in sandboxed Web Worker.`,
      checkedRandomCount: 0,
      tests: [],
      seedTests: [],
      tierWarnings: [],
    }),
    onError: (errorName, error) => ({
      status: 'error',
      errorName,
      verificationStatus: 'unverified',
      verificationNote: error || 'Verification sandbox failed.',
      checkedRandomCount: 0,
      tests: [],
      seedTests: [],
      tierWarnings: [error || 'Verification sandbox failed.'],
    }),
  });
}

export function resetSandboxForTests() {
  teardownSandboxFrame();
}
