/**
 * Java (self-hosted teavm-javac) starter code generator, multi-file single-compile
 * test harness builder, input serializer, random-marker output parser, and
 * unsupported-feature diagnostic formatter.
 *
 * Security & correctness guarantees:
 * 1. Numbers beyond 32-bit signed int automatically promote to `long` / `long[]`
 *    / `long[][]` / `TreeNode.val` as `long` (and runtime input checks reject
 *    silent 32-bit truncation).
 * 2. Every test run uses a fresh cryptographically random 128-bit marker passed
 *    into Main.main(args) and wiped from `args` BEFORE calling user code, so
 *    user `System.out.println` can NEVER forge a return value.
 * 3. User code compiles as its own `Solution.java` file so compiler diagnostics
 *    report exact Monaco editor line numbers.
 */

import {
  INT32_MAX,
  INT32_MIN,
  detectCppNumericWidths,
  exceedsInt32,
} from './cppHarness.js';

export { INT32_MAX, INT32_MIN, exceedsInt32 };

export function detectJavaNumericWidths(problem = {}, extraCases = []) {
  return detectCppNumericWidths(problem, extraCases);
}

function javaTypeFor(type, is64 = false) {
  const num = is64 ? 'long' : 'int';
  switch (type) {
    case 'int':
      return num;
    case 'boolean':
      return 'boolean';
    case 'string':
      return 'String';
    case 'int[]':
      return `${num}[]`;
    case 'string[]':
      return 'String[]';
    case 'int[][]':
      return `${num}[][]`;
    case 'tree':
      return 'TreeNode';
    default:
      return num;
  }
}

export function buildJavaStarterCode(problem = {}) {
  const fnName = problem?.functionName || 'solve';
  const params = Array.isArray(problem?.params) ? problem.params : [];
  const returnType = problem?.returnType || '';
  const { paramUses64, returnUses64, treeUses64 } =
    detectJavaNumericWidths(problem);

  const usesTree =
    returnType === 'tree' || params.some((p) => p?.type === 'tree');
  const treeValType = treeUses64 ? 'long' : 'int';

  const treeComment = usesTree
    ? `/*
 * TreeNode is already defined for you:
 * public class TreeNode {
 *     public ${treeValType} val;
 *     public TreeNode left;
 *     public TreeNode right;
 *     public TreeNode(${treeValType} x) { this.val = x; }
 *     public TreeNode(${treeValType} x, TreeNode l, TreeNode r) {
 *         this.val = x; this.left = l; this.right = r;
 *     }
 * }
 */\n\n`
    : '';

  const javaRet = returnType ? javaTypeFor(returnType, returnUses64) : 'void';
  const javaParams = params
    .map((p) => `${javaTypeFor(p.type, paramUses64[p.name])} ${p.name}`)
    .join(', ');

  return `import java.util.*;

${treeComment}public class Solution {
    public ${javaRet} ${fnName}(${javaParams}) {
        // Write your Java solution here
    }
}
`;
}

/**
 * Generates a cryptographically random 128-bit marker token for one test run so
 * user `System.out.println` output can never fake or spoof the serialized result.
 */
export function generateJavaRunMarker() {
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
  return `__SG_JAVA_${hex}__`;
}

/**
 * Serializes a single test's typed arguments into a compact string payload for
 * Main.java. Uses UTF-16 `.length` for strings so Java `String.substring()`
 * slices exact characters (including newlines and Unicode).
 */
export function serializeJavaInput({ params = [], args = [] }) {
  const parts = [];

  const pushString = (str) => {
    const s = String(str ?? '');
    parts.push(String(s.length));
    parts.push(s);
  };

  for (let i = 0; i < params.length; i++) {
    const p = params[i];
    const val = args[i];

    if (p.type === 'int') {
      parts.push(String(Math.trunc(Number(val ?? 0))));
    } else if (p.type === 'boolean') {
      parts.push(val ? '1' : '0');
    } else if (p.type === 'string') {
      pushString(val);
    } else if (p.type === 'int[]') {
      const arr = Array.isArray(val) ? val : [];
      parts.push(String(arr.length));
      if (arr.length > 0) {
        parts.push(arr.map((n) => String(Math.trunc(Number(n)))).join(' '));
      }
    } else if (p.type === 'string[]') {
      const arr = Array.isArray(val) ? val : [];
      parts.push(String(arr.length));
      for (let j = 0; j < arr.length; j++) {
        pushString(arr[j]);
      }
    } else if (p.type === 'int[][]') {
      const mat = Array.isArray(val) ? val : [];
      parts.push(String(mat.length));
      for (let r = 0; r < mat.length; r++) {
        const row = Array.isArray(mat[r]) ? mat[r] : [];
        parts.push(String(row.length));
        if (row.length > 0) {
          parts.push(row.map((n) => String(Math.trunc(Number(n)))).join(' '));
        }
      }
    } else if (p.type === 'tree') {
      const arr = Array.isArray(val) ? val : [];
      parts.push(String(arr.length));
      if (arr.length > 0) {
        parts.push(
          arr
            .map((v) =>
              v === null || v === undefined ? 'N' : String(Math.trunc(Number(v)))
            )
            .join(' ')
        );
      }
    }
  }

  return `${parts.join('\n')}\n`;
}

/**
 * Parses raw stdout from the TeaVM execution worker using the unique per-run
 * `marker`, cleanly separating user System.out output from the return value.
 */
export function parseJavaStdout(rawStdout, marker) {
  const text = String(rawStdout || '');
  const beginTag = `${marker}:RESULT:`;
  const endTag = `\n${marker}:END`;

  const startIdx = text.lastIndexOf(beginTag);
  if (startIdx === -1) {
    return {
      ok: false,
      error:
        'Program exited without returning a result (did your code throw an uncaught exception or exit early?).',
      userStdout: text.trimEnd(),
    };
  }

  const endIdx = text.indexOf(endTag, startIdx + beginTag.length);
  if (endIdx === -1) {
    return {
      ok: false,
      error: 'Incomplete result marker from Java program output.',
      userStdout: text.slice(0, startIdx).trimEnd(),
    };
  }

  const userStdout = text.slice(0, startIdx).replace(/\r?\n$/, '');
  const payloadStr = text.slice(startIdx + beginTag.length, endIdx);

  const colonIdx = payloadStr.indexOf(':');
  if (colonIdx === -1) {
    return {
      ok: false,
      error: 'Malformed result header from Java harness.',
      userStdout,
    };
  }

  const returnBits = Number(payloadStr.slice(0, colonIdx)) || 0;
  const jsonText = payloadStr.slice(colonIdx + 1);

  try {
    const value = JSON.parse(jsonText);
    return {
      ok: true,
      value,
      returnBits,
      userStdout,
    };
  } catch (err) {
    return {
      ok: false,
      error: `Could not parse Java return value: ${err.message}`,
      userStdout,
    };
  }
}

/**
 * Builds the Java source files (`Solution.java`, optional `TreeNode.java`, and
 * `Main.java` harness) for single-compile TeaVM execution.
 */
export function buildJavaSourceFiles({
  userCode = '',
  problem = {},
  extraCases = [],
}) {
  const fnName = String(problem?.functionName || '').trim();
  const params = Array.isArray(problem?.params) ? problem.params : [];
  const returnType = String(problem?.returnType || '').trim();

  if (!fnName) {
    throw new Error('This problem has no function signature yet.');
  }

  const { paramUses64, returnUses64, treeUses64 } = detectJavaNumericWidths(
    problem,
    extraCases
  );
  const usesTree =
    returnType === 'tree' || params.some((p) => p?.type === 'tree');
  const userDefinedTreeNode = /\bclass\s+TreeNode\b/.test(userCode);
  const treeValType = treeUses64 ? 'long' : 'int';

  const files = [
    {
      fileName: 'Solution.java',
      source: String(userCode || ''),
    },
  ];

  if (usesTree && !userDefinedTreeNode) {
    files.push({
      fileName: 'TreeNode.java',
      source: `public class TreeNode {
    public ${treeValType} val;
    public TreeNode left;
    public TreeNode right;

    public TreeNode() {
        this.val = 0;
    }

    public TreeNode(${treeValType} val) {
        this.val = val;
    }

    public TreeNode(${treeValType} val, TreeNode left, TreeNode right) {
        this.val = val;
        this.left = left;
        this.right = right;
    }
}
`,
    });
  }

  const readParamLines = [];
  const callArgNames = [];

  for (let i = 0; i < params.length; i++) {
    const p = params[i];
    const vName = `__sgArg${i}`;
    callArgNames.push(vName);
    const is64 = Boolean(paramUses64[p.name]);

    if (p.type === 'int') {
      readParamLines.push(
        is64
          ? `        long ${vName} = reader.readI64();`
          : `        int ${vName} = reader.readI32("${p.name}");`
      );
    } else if (p.type === 'boolean') {
      readParamLines.push(`        boolean ${vName} = (reader.readI64() != 0L);`);
    } else if (p.type === 'string') {
      readParamLines.push(`        String ${vName} = reader.readString();`);
    } else if (p.type === 'int[]') {
      readParamLines.push(
        is64
          ? `        long[] ${vName} = reader.readI64Array();`
          : `        int[] ${vName} = reader.readI32Array("${p.name}");`
      );
    } else if (p.type === 'string[]') {
      readParamLines.push(
        `        String[] ${vName} = reader.readStringArray();`
      );
    } else if (p.type === 'int[][]') {
      readParamLines.push(
        is64
          ? `        long[][] ${vName} = reader.readI64Matrix();`
          : `        int[][] ${vName} = reader.readI32Matrix("${p.name}");`
      );
    } else if (p.type === 'tree') {
      readParamLines.push(
        `        TreeNode ${vName} = readTree(reader, "${p.name}", ${is64 ? 'true' : 'false'});`
      );
    }
  }

  const treeHelpers = usesTree
    ? `
    private static TreeNode readTree(InputReader reader, String name, boolean allow64) {
        int n = (int) reader.readI64();
        if (n <= 0) return null;
        String[] tokens = reader.readLineRaw().trim().split("\\\\s+");
        if (tokens.length == 0 || tokens[0].equals("N") || tokens[0].isEmpty()) return null;
        long[] vals = new long[n];
        boolean[] isNull = new boolean[n];
        for (int i = 0; i < n && i < tokens.length; i++) {
            if (tokens[i].equals("N")) {
                isNull[i] = true;
            } else {
                long v = Long.parseLong(tokens[i]);
                if (!allow64 && (v < Integer.MIN_VALUE || v > Integer.MAX_VALUE)) {
                    throw new IllegalArgumentException(
                        "Overflow error: tree node value " + v + " in " + name + " exceeds 32-bit int range; use long."
                    );
                }
                vals[i] = v;
            }
        }
        if (isNull[0]) return null;
        TreeNode root = new TreeNode(${treeUses64 ? 'vals[0]' : '(int) vals[0]'});
        ArrayList<TreeNode> q = new ArrayList<>();
        q.add(root);
        int head = 0;
        int idx = 1;
        while (head < q.size() && idx < n) {
            TreeNode cur = q.get(head++);
            if (!isNull[idx]) {
                cur.left = new TreeNode(${treeUses64 ? 'vals[idx]' : '(int) vals[idx]'});
                q.add(cur.left);
            }
            idx++;
            if (idx < n) {
                if (!isNull[idx]) {
                    cur.right = new TreeNode(${treeUses64 ? 'vals[idx]' : '(int) vals[idx]'});
                    q.add(cur.right);
                }
                idx++;
            }
        }
        return root;
    }

    private static void writeJson(TreeNode root, StringBuilder out) {
        if (root == null) {
            out.append("[]");
            return;
        }
        IdentityHashMap<TreeNode, Boolean> visited = new IdentityHashMap<>();
        ArrayList<Long> arr = new ArrayList<>();
        ArrayList<TreeNode> q = new ArrayList<>();
        q.add(root);
        int head = 0;
        final int MAX_NODES = 1500000;
        while (head < q.size()) {
            TreeNode cur = q.get(head++);
            if (cur == null) {
                arr.add(null);
                continue;
            }
            if (visited.put(cur, Boolean.TRUE) != null) {
                throw new IllegalStateException(
                    "Cycle detected in returned binary tree — cannot serialize to level-order array."
                );
            }
            if (visited.size() > MAX_NODES) {
                throw new IllegalStateException("Returned binary tree exceeds maximum node limit.");
            }
            arr.add((long) cur.val);
            q.add(cur.left);
            q.add(cur.right);
        }
        int end = arr.size();
        while (end > 0 && arr.get(end - 1) == null) end--;
        out.append('[');
        for (int i = 0; i < end; i++) {
            if (i > 0) out.append(',');
            Long v = arr.get(i);
            out.append(v == null ? "null" : v.toString());
        }
        out.append(']');
    }

    private static int resultBits(TreeNode ignored) { return ${treeUses64 ? 64 : 32}; }
`
    : '';

  const callExpr = `sol.${fnName}(${callArgNames.join(', ')})`;
  const invokeBlock = returnType
    ? `        var __sgResult = ${callExpr};
        System.out.flush();
        StringBuilder __sgJson = new StringBuilder();
        writeJson(__sgResult, __sgJson);
        int __sgBits = resultBits(__sgResult);
        System.out.println("\\n" + marker + ":RESULT:" + __sgBits + ":" + __sgJson.toString() + "\\n" + marker + ":END");
        System.out.flush();`
    : `        ${callExpr};
        System.out.flush();
        System.out.println("\\n" + marker + ":RESULT:0:null\\n" + marker + ":END");
        System.out.flush();`;

  const mainSource = `import java.util.*;

public class Main {
    private static final class InputReader {
        private final String data;
        private int pos = 0;

        InputReader(String data) {
            this.data = data == null ? "" : data;
        }

        String readLineRaw() {
            int len = data.length();
            if (pos >= len) return "";
            int nl = data.indexOf('\\n', pos);
            String line;
            if (nl == -1) {
                line = data.substring(pos);
                pos = len;
            } else {
                line = data.substring(pos, nl);
                pos = nl + 1;
            }
            if (!line.isEmpty() && line.charAt(line.length() - 1) == '\\r') {
                line = line.substring(0, line.length() - 1);
            }
            return line;
        }

        long readI64() {
            String line = readLineRaw().trim();
            while (line.isEmpty() && pos < data.length()) {
                line = readLineRaw().trim();
            }
            return Long.parseLong(line);
        }

        int readI32(String name) {
            long v = readI64();
            if (v < Integer.MIN_VALUE || v > Integer.MAX_VALUE) {
                throw new IllegalArgumentException(
                    "Overflow error: input value " + v + " for parameter " + name + " exceeds 32-bit int range; use long."
                );
            }
            return (int) v;
        }

        String readString() {
            int charLen = (int) readI64();
            if (charLen <= 0) {
                readLineRaw();
                return "";
            }
            int end = Math.min(data.length(), pos + charLen);
            String s = data.substring(pos, end);
            pos = end;
            if (pos < data.length() && data.charAt(pos) == '\\r') pos++;
            if (pos < data.length() && data.charAt(pos) == '\\n') pos++;
            return s;
        }

        long[] readI64Array() {
            int n = (int) readI64();
            long[] arr = new long[Math.max(0, n)];
            if (n <= 0) return arr;
            String line = readLineRaw().trim();
            String[] toks = line.split("\\\\s+");
            for (int i = 0; i < n && i < toks.length; i++) {
                arr[i] = Long.parseLong(toks[i]);
            }
            return arr;
        }

        int[] readI32Array(String name) {
            int n = (int) readI64();
            int[] arr = new int[Math.max(0, n)];
            if (n <= 0) return arr;
            String line = readLineRaw().trim();
            String[] toks = line.split("\\\\s+");
            for (int i = 0; i < n && i < toks.length; i++) {
                long v = Long.parseLong(toks[i]);
                if (v < Integer.MIN_VALUE || v > Integer.MAX_VALUE) {
                    throw new IllegalArgumentException(
                        "Overflow error: input value " + v + " in " + name + " exceeds 32-bit int range; use long[]."
                    );
                }
                arr[i] = (int) v;
            }
            return arr;
        }

        String[] readStringArray() {
            int n = (int) readI64();
            String[] arr = new String[Math.max(0, n)];
            for (int i = 0; i < n; i++) {
                arr[i] = readString();
            }
            return arr;
        }

        long[][] readI64Matrix() {
            int rows = (int) readI64();
            long[][] mat = new long[Math.max(0, rows)][];
            for (int r = 0; r < rows; r++) {
                mat[r] = readI64Array();
            }
            return mat;
        }

        int[][] readI32Matrix(String name) {
            int rows = (int) readI64();
            int[][] mat = new int[Math.max(0, rows)][];
            for (int r = 0; r < rows; r++) {
                mat[r] = readI32Array(name);
            }
            return mat;
        }
    }

    private static void writeJson(int v, StringBuilder out) { out.append(v); }
    private static void writeJson(long v, StringBuilder out) { out.append(v); }
    private static void writeJson(boolean v, StringBuilder out) { out.append(v ? "true" : "false"); }
    private static void writeJson(String s, StringBuilder out) {
        if (s == null) { out.append("null"); return; }
        out.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': out.append("\\\\\\""); break;
                case '\\\\': out.append("\\\\\\\\"); break;
                case '\\b': out.append("\\\\b"); break;
                case '\\f': out.append("\\\\f"); break;
                case '\\n': out.append("\\\\n"); break;
                case '\\r': out.append("\\\\r"); break;
                case '\\t': out.append("\\\\t"); break;
                default:
                    if (c < 0x20) {
                        final String hex = "0123456789abcdef";
                        out.append("\\\\u00");
                        out.append(hex.charAt((c >> 4) & 0xF));
                        out.append(hex.charAt(c & 0xF));
                    } else {
                        out.append(c);
                    }
            }
        }
        out.append('"');
    }

    private static void writeJson(int[] arr, StringBuilder out) {
        if (arr == null) { out.append("null"); return; }
        out.append('[');
        for (int i = 0; i < arr.length; i++) {
            if (i > 0) out.append(',');
            out.append(arr[i]);
        }
        out.append(']');
    }

    private static void writeJson(long[] arr, StringBuilder out) {
        if (arr == null) { out.append("null"); return; }
        out.append('[');
        for (int i = 0; i < arr.length; i++) {
            if (i > 0) out.append(',');
            out.append(arr[i]);
        }
        out.append(']');
    }

    private static void writeJson(String[] arr, StringBuilder out) {
        if (arr == null) { out.append("null"); return; }
        out.append('[');
        for (int i = 0; i < arr.length; i++) {
            if (i > 0) out.append(',');
            writeJson(arr[i], out);
        }
        out.append(']');
    }

    private static void writeJson(int[][] mat, StringBuilder out) {
        if (mat == null) { out.append("null"); return; }
        out.append('[');
        for (int i = 0; i < mat.length; i++) {
            if (i > 0) out.append(',');
            writeJson(mat[i], out);
        }
        out.append(']');
    }

    private static void writeJson(long[][] mat, StringBuilder out) {
        if (mat == null) { out.append("null"); return; }
        out.append('[');
        for (int i = 0; i < mat.length; i++) {
            if (i > 0) out.append(',');
            writeJson(mat[i], out);
        }
        out.append(']');
    }

    private static void writeJson(List<?> list, StringBuilder out) {
        if (list == null) { out.append("null"); return; }
        out.append('[');
        for (int i = 0; i < list.size(); i++) {
            if (i > 0) out.append(',');
            writeJson(list.get(i), out);
        }
        out.append(']');
    }

    private static void writeJson(Object obj, StringBuilder out) {
        if (obj == null) { out.append("null"); return; }
        if (obj instanceof Integer) { out.append(((Integer) obj).intValue()); return; }
        if (obj instanceof Long) { out.append(((Long) obj).longValue()); return; }
        if (obj instanceof Boolean) { out.append(((Boolean) obj).booleanValue() ? "true" : "false"); return; }
        if (obj instanceof String) { writeJson((String) obj, out); return; }
        if (obj instanceof int[]) { writeJson((int[]) obj, out); return; }
        if (obj instanceof long[]) { writeJson((long[]) obj, out); return; }
        if (obj instanceof String[]) { writeJson((String[]) obj, out); return; }
        if (obj instanceof int[][]) { writeJson((int[][]) obj, out); return; }
        if (obj instanceof long[][]) { writeJson((long[][]) obj, out); return; }
        if (obj instanceof List) { writeJson((List<?>) obj, out); return; }
        writeJson(String.valueOf(obj), out);
    }

    private static int resultBits(int ignored) { return 32; }
    private static int resultBits(long ignored) { return 64; }
    private static int resultBits(int[] ignored) { return 32; }
    private static int resultBits(long[] ignored) { return 64; }
    private static int resultBits(int[][] ignored) { return 32; }
    private static int resultBits(long[][] ignored) { return 64; }
    private static int resultBits(Object ignored) { return 0; }
${treeHelpers}
    public static void main(String[] args) {
        if (args == null || args.length < 2) {
            throw new IllegalStateException("Harness error: missing run marker or input payload.");
        }
        String marker = args[0];
        String payload = args[1];
        // Wipe args BEFORE user code runs so user code can never inspect the run marker
        args[0] = null;
        args[1] = null;

        InputReader reader = new InputReader(payload);
${readParamLines.join('\n')}

        Solution sol = new Solution();
${invokeBlock}
    }
}
`;

  files.push({
    fileName: 'Main.java',
    source: mainSource,
  });

  return {
    files,
    widths: { paramUses64, returnUses64, treeUses64 },
  };
}

/**
 * Formats teavm-javac diagnostics cleanly and appends clear user-friendly notes
 * whenever unsupported browser/TeaVM features (files, networking, reflection,
 * threads, desktop UI, stdin Scanner) are used.
 */
export function formatJavaDiagnostics(errors = [], userCode = '') {
  const lines = (Array.isArray(errors) ? errors : [String(errors || '')])
    .map((e) => String(e || '').trim())
    .filter(Boolean);

  const formatted = lines.map((line) =>
    line
      .replace(/^\[(?:javac|teavm)\s+error\]\s*/i, '')
      .replace(/\bSolution\.java:(\d+)\b/g, 'Line $1')
  );

  const joined = formatted.join('\n');
  const combinedCheck = `${joined}\n${String(userCode || '')}`;
  const tips = [];

  if (
    /\b(?:java\.io\.File|java\.nio\.file|FileReader|FileWriter|FileInputStream|FileOutputStream|RandomAccessFile)\b/.test(
      combinedCheck
    )
  ) {
    tips.push(
      'Unsupported in browser Java sandbox: filesystem APIs (java.io.File, java.nio.file) are disabled for security. Use the method parameters directly.'
    );
  }
  if (
    /\b(?:java\.net|HttpClient|HttpURLConnection|Socket|ServerSocket|DatagramSocket|InetAddress)\b/.test(
      combinedCheck
    )
  ) {
    tips.push(
      'Unsupported in browser Java sandbox: networking APIs (java.net.*, HttpClient, Sockets) are blocked in the air-gapped sandbox.'
    );
  }
  if (
    /\b(?:java\.lang\.reflect|getDeclaredMethod|getDeclaredField|Class\.forName)\b/.test(
      combinedCheck
    )
  ) {
    tips.push(
      'Unsupported in TeaVM Java: reflection (java.lang.reflect, Class.forName) is not supported by the browser AOT compiler.'
    );
  }
  if (
    /\b(?:java\.util\.concurrent|ExecutorService|CompletableFuture|ForkJoinPool|parallelStream|new\s+Thread\b|extends\s+Thread\b)\b/.test(
      combinedCheck
    )
  ) {
    tips.push(
      'Unsupported in browser Java sandbox: multithreading (Thread, ExecutorService, parallelStream) is not available in the single-threaded Web Worker.'
    );
  }
  if (
    /\b(?:ProcessBuilder|Runtime\.getRuntime\(\)\.exec|javax\.swing|java\.awt|java\.sql)\b/.test(
      combinedCheck
    )
  ) {
    tips.push(
      'Unsupported in browser Java sandbox: OS processes, Swing/AWT GUI, and JDBC/SQL APIs are not available in TeaVM.'
    );
  }
  if (/\bScanner\s*\(\s*System\.in\s*\)/.test(combinedCheck)) {
    tips.push(
      'Tip: Do not read from System.in — inputs are already parsed and passed directly to your method parameters.'
    );
  }
  if (
    /class Solution is public|cannot find symbol[\s\S]*class Solution/i.test(
      joined
    )
  ) {
    tips.push(
      'Tip: Keep your solution inside `public class Solution` with the exact method name and parameter types from the starter code.'
    );
  }

  return tips.length > 0 ? `${joined}\n\n${tips.join('\n')}` : joined;
}
