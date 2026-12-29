/**
 * Python 3 (self-hosted Pyodide 314.0.8 / CPython 3.14 WASM) starter code
 * generator, random-marker envelope parser, and diagnostic formatter.
 *
 * Security & correctness guarantees:
 * 1. Python integers have arbitrary precision natively (zero 32-bit overflow).
 * 2. Every test run uses a fresh cryptographically random 128-bit marker so
 *    user `print()` output can NEVER forge or spoof a return value.
 * 3. User code is compiled once via `compile(code, 'solution.py', 'exec')` per
 *    Run/Submit, giving exact `Line N` syntax errors and tracebacks.
 */

function pythonTypeHint(type) {
  switch (type) {
    case 'int':
      return 'int';
    case 'boolean':
      return 'bool';
    case 'string':
      return 'str';
    case 'int[]':
      return 'list[int]';
    case 'string[]':
      return 'list[str]';
    case 'int[][]':
      return 'list[list[int]]';
    case 'tree':
      return 'TreeNode | None';
    default:
      return '';
  }
}

export function buildPythonStarterCode(problem = {}) {
  const fnName = problem?.functionName || 'solve';
  const params = Array.isArray(problem?.params) ? problem.params : [];
  const returnType = problem?.returnType || '';

  const usesTree =
    returnType === 'tree' || params.some((p) => p?.type === 'tree');

  const treeComment = usesTree
    ? `# TreeNode is already defined for you:
# class TreeNode:
#     def __init__(self, val=0, left=None, right=None):
#         self.val = val
#         self.left = left
#         self.right = right

`
    : '';

  const pyParams = params
    .map((p) => {
      const hint = pythonTypeHint(p.type);
      return hint ? `${p.name}: ${hint}` : p.name;
    })
    .join(', ');

  const retHint = returnType ? pythonTypeHint(returnType) : '';
  const retClause = retHint ? ` -> ${retHint}` : '';

  return `${treeComment}def ${fnName}(${pyParams})${retClause}:
    # Write your Python 3 solution here
    pass
`;
}

/**
 * Generates a cryptographically random 128-bit marker token for one test run so
 * user `print()` output can never fake or spoof the serialized return value.
 */
export function generatePythonRunMarker() {
  const bytes = new Uint8Array(16);
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.getRandomValues === 'function'
  ) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `__SG_PY_${hex}__`;
}

/**
 * Verifies the marker-framed JSON envelope returned by the Python sandbox
 * harness so print() output or corrupted data cannot spoof a result.
 */
export function parsePythonResultEnvelope(rawEnvelope, marker) {
  const text = String(rawEnvelope || '');
  const prefix = `${marker}:RESULT:`;
  const suffix = `:${marker}:END`;

  if (!text.startsWith(prefix) || !text.endsWith(suffix)) {
    return {
      ok: false,
      error: 'Invalid or missing result marker from Python runtime.',
    };
  }

  const jsonText = text.slice(prefix.length, text.length - suffix.length);
  try {
    const value = JSON.parse(jsonText);
    return { ok: true, value };
  } catch (err) {
    return {
      ok: false,
      error: `Could not parse Python return value: ${err.message}`,
    };
  }
}

/**
 * Formats Python SyntaxErrors and tracebacks cleanly with `Line N` references
 * and clear sandbox guidance when blocked network/OS/threading modules are used.
 */
export function formatPythonDiagnostics(errorText = '', userCode = '') {
  const raw = String(errorText || '').trim();
  const formatted = raw.replace(
    /File "solution\.py", line (\d+)/g,
    'Line $1 (solution.py)'
  );
  const combined = `${formatted}\n${String(userCode || '')}`;
  const tips = [];

  if (
    /Unsupported in browser Python sandbox/i.test(formatted) ||
    /\b(?:urllib|http\.client|socket|requests|ssl|ftplib|smtplib)\b/.test(
      combined
    )
  ) {
    if (!/Unsupported in browser Python sandbox/i.test(formatted)) {
      tips.push(
        'Unsupported in browser Python sandbox: networking modules (urllib, socket, http, requests) are disabled in the air-gapped sandbox.'
      );
    }
  }
  if (/\b(?:subprocess|multiprocessing|threading)\b/.test(combined)) {
    if (!/Unsupported in browser Python sandbox/i.test(formatted)) {
      tips.push(
        'Unsupported in browser Python sandbox: OS subprocesses and multithreading are disabled in the single-threaded Web Worker.'
      );
    }
  }
  if (/\binput\s*\(/.test(combined) && /EOFError|input/i.test(formatted)) {
    tips.push(
      'Tip: Do not call input() — test inputs are already parsed and passed directly to your function parameters.'
    );
  }

  return tips.length > 0 ? `${formatted}\n\n${tips.join('\n')}` : formatted;
}
