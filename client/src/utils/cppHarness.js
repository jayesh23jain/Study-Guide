/**
 * C++23 (gnu++23) starter code generator, bits/stdc++.h compatibility header,
 * single-compile test harness builder, stdin serializer, random-marker output
 * parser, and compiler diagnostic formatter.
 *
 * Security & correctness guarantees:
 * 1. Numbers beyond 32-bit signed int automatically promote to `long long`
 *    (and runtime stdin checks reject silent 32-bit truncation).
 * 2. Every test run uses a fresh cryptographically random 128-bit marker passed
 *    via stdin (drained BEFORE user code executes), so user `cout`/`printf` can
 *    NEVER forge a return value.
 * 3. `#line 1 "solution.cpp"` maps compiler diagnostics back to the user's exact
 *    Monaco editor line numbers.
 */

import { extractParamBounds } from './testTierPlanner.js';

export const INT32_MIN = -2147483648;
export const INT32_MAX = 2147483647;

export const BITS_STDCPP_HEADER = `#ifndef STUDY_GUIDE_BITS_STDCPP_H
#define STUDY_GUIDE_BITS_STDCPP_H
// Compatibility bits/stdc++.h for LLVM libc++ (Clang 22 WebAssembly, gnu++23)
#include <algorithm>
#include <array>
#include <bit>
#include <bitset>
#include <cassert>
#include <cctype>
#include <cerrno>
#include <cfloat>
#include <charconv>
#include <chrono>
#include <cinttypes>
#include <climits>
#include <cmath>
#include <compare>
#include <complex>
#include <concepts>
#include <cstdarg>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <deque>
#include <forward_list>
#include <functional>
#include <initializer_list>
#include <iomanip>
#include <ios>
#include <iosfwd>
#include <iostream>
#include <istream>
#include <iterator>
#include <limits>
#include <list>
#include <map>
#include <memory>
#include <new>
#include <numbers>
#include <numeric>
#include <optional>
#include <ostream>
#include <queue>
#include <random>
#include <ranges>
#include <ratio>
#include <regex>
#include <set>
#include <span>
#include <sstream>
#include <stack>
#include <stdexcept>
#include <streambuf>
#include <string>
#include <string_view>
#include <tuple>
#include <type_traits>
#include <typeinfo>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <valarray>
#include <variant>
#include <vector>
#endif
`;

export function exceedsInt32(value) {
  if (typeof value === 'number') {
    return !Number.isFinite(value) || value < INT32_MIN || value > INT32_MAX;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (exceedsInt32(value[i])) return true;
    }
  }
  return false;
}

/**
 * Inspects constraints, examples, stored tests, and any extra cases to determine
 * which numeric parameters and return values require 64-bit `long long` instead
 * of 32-bit `int` so values and sums never silently overflow.
 */
export function detectCppNumericWidths(problem = {}, extraCases = []) {
  const params = Array.isArray(problem?.params) ? problem.params : [];
  const constraints = Array.isArray(problem?.constraints)
    ? problem.constraints
    : [];
  const boundsMap = extractParamBounds(params, constraints);
  const allCases = [
    ...(Array.isArray(problem?.examples) ? problem.examples : []),
    ...(Array.isArray(problem?.tests) ? problem.tests : []),
    ...(Array.isArray(extraCases) ? extraCases : []),
  ];

  const paramUses64 = {};
  let treeUses64 = false;
  let maxAggregateBound = 0;

  for (const p of params) {
    const b = boundsMap[p.name] || {};
    let wide = false;

    if (
      (typeof b.min === 'number' && exceedsInt32(b.min)) ||
      (typeof b.max === 'number' && exceedsInt32(b.max))
    ) {
      wide = true;
    }

    // Track worst-case sum magnitude (maxLength * maxAbsVal) for returnType overflow detection
    if (
      (p.type === 'int[]' || p.type === 'int[][]' || p.type === 'tree') &&
      typeof b.maxLength === 'number'
    ) {
      const maxAbs = Math.max(
        Math.abs(typeof b.min === 'number' ? b.min : 0),
        Math.abs(typeof b.max === 'number' ? b.max : 0)
      );
      if (maxAbs > 0) {
        const estSum = b.maxLength * maxAbs;
        if (estSum > maxAggregateBound) maxAggregateBound = estSum;
      }
    }

    if (!wide) {
      for (const tc of allCases) {
        if (tc?.input && exceedsInt32(tc.input[p.name])) {
          wide = true;
          break;
        }
      }
    }

    paramUses64[p.name] = wide;
    if (p.type === 'tree' && wide) {
      treeUses64 = true;
    }
  }

  let returnUses64 = false;
  const retType = String(problem?.returnType || '');
  if (
    retType === 'int' ||
    retType === 'int[]' ||
    retType === 'int[][]' ||
    retType === 'tree'
  ) {
    for (const tc of allCases) {
      if (tc && tc.expected !== undefined && exceedsInt32(tc.expected)) {
        returnUses64 = true;
        break;
      }
    }

    // If a scalar/array int return can accumulate sums beyond 32-bit int
    // (or statement explicitly mentions 64-bit / long / large product/sum), promote to long long
    if (!returnUses64 && retType === 'int' && maxAggregateBound > INT32_MAX) {
      returnUses64 = true;
    }
    if (
      !returnUses64 &&
      /\b(?:64-bit|long\s+long|exceed\s+32-bit|fit\s+in\s+a\s+64-bit)\b/i.test(
        `${problem?.statement || ''}\n${constraints.map((c) => c.description || '').join('\n')}`
      )
    ) {
      returnUses64 = true;
    }

    if (retType === 'tree' && returnUses64) {
      treeUses64 = true;
    }
  }

  // Keep TreeNode::val consistent if any tree param or tree return needs 64-bit
  if (treeUses64) {
    for (const p of params) {
      if (p.type === 'tree') paramUses64[p.name] = true;
    }
    if (retType === 'tree') returnUses64 = true;
  }

  return { paramUses64, returnUses64, treeUses64 };
}

function cppTypeFor(type, is64 = false, asParam = false) {
  const num = is64 ? 'long long' : 'int';
  switch (type) {
    case 'int':
      return num;
    case 'boolean':
      return 'bool';
    case 'string':
      return asParam ? 'string' : 'string';
    case 'int[]':
      return asParam ? `vector<${num}>&` : `vector<${num}>`;
    case 'string[]':
      return asParam ? 'vector<string>&' : 'vector<string>';
    case 'int[][]':
      return asParam ? `vector<vector<${num}>>&` : `vector<vector<${num}>>`;
    case 'tree':
      return 'TreeNode*';
    default:
      return num;
  }
}

function cppStorageTypeFor(type, is64 = false) {
  return cppTypeFor(type, is64, false);
}

export function buildCppStarterCode(problem = {}) {
  const fnName = problem?.functionName || 'solve';
  const params = Array.isArray(problem?.params) ? problem.params : [];
  const returnType = problem?.returnType || '';
  const { paramUses64, returnUses64, treeUses64 } =
    detectCppNumericWidths(problem);

  const usesTree =
    returnType === 'tree' || params.some((p) => p?.type === 'tree');
  const treeValType = treeUses64 ? 'long long' : 'int';

  const treeComment = usesTree
    ? `/*
 * TreeNode is already defined for you:
 * struct TreeNode {
 *     ${treeValType} val;
 *     TreeNode *left;
 *     TreeNode *right;
 *     TreeNode(${treeValType} x = 0, TreeNode *l = nullptr, TreeNode *r = nullptr)
 *         : val(x), left(l), right(r) {}
 * };
 */\n\n`
    : '';

  const cppRet = returnType ? cppTypeFor(returnType, returnUses64, false) : 'void';
  const cppParams = params
    .map((p) => `${cppTypeFor(p.type, paramUses64[p.name], true)} ${p.name}`)
    .join(', ');

  return `#include <bits/stdc++.h>
using namespace std;

${treeComment}${cppRet} ${fnName}(${cppParams}) {
    // Write your C++23 solution here
}
`;
}

/**
 * Generates a cryptographically random 128-bit marker token for one test run so
 * user `cout`/`printf` output can never fake or spoof the serialized return value.
 */
export function generateRunMarker() {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `__SG_CPP_${hex}__`;
}

/**
 * Serializes a single test's arguments + per-run random marker into a compact,
 * fast-to-parse stdin payload for the compiled C++ harness.
 */
export function serializeCppStdin({ marker, params = [], args = [] }) {
  const encoder = new TextEncoder();
  const lines = [String(marker)];

  const pushString = (str) => {
    const s = String(str ?? '');
    const byteLen = encoder.encode(s).length;
    lines.push(String(byteLen));
    lines.push(s);
  };

  for (let i = 0; i < params.length; i++) {
    const p = params[i];
    const val = args[i];

    if (p.type === 'int') {
      lines.push(String(Math.trunc(Number(val ?? 0))));
    } else if (p.type === 'boolean') {
      lines.push(val ? '1' : '0');
    } else if (p.type === 'string') {
      pushString(val);
    } else if (p.type === 'int[]') {
      const arr = Array.isArray(val) ? val : [];
      lines.push(String(arr.length));
      if (arr.length > 0) {
        lines.push(arr.map((n) => String(Math.trunc(Number(n)))).join(' '));
      }
    } else if (p.type === 'string[]') {
      const arr = Array.isArray(val) ? val : [];
      lines.push(String(arr.length));
      for (let j = 0; j < arr.length; j++) {
        pushString(arr[j]);
      }
    } else if (p.type === 'int[][]') {
      const mat = Array.isArray(val) ? val : [];
      lines.push(String(mat.length));
      for (let r = 0; r < mat.length; r++) {
        const row = Array.isArray(mat[r]) ? mat[r] : [];
        lines.push(String(row.length));
        if (row.length > 0) {
          lines.push(row.map((n) => String(Math.trunc(Number(n)))).join(' '));
        }
      }
    } else if (p.type === 'tree') {
      const arr = Array.isArray(val) ? val : [];
      lines.push(String(arr.length));
      if (arr.length > 0) {
        lines.push(
          arr
            .map((v) => (v === null || v === undefined ? 'N' : String(Math.trunc(Number(v)))))
            .join(' ')
        );
      }
    }
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Parses the raw stdout from the WASI execution worker using the unique per-run
 * `marker`, separating user console logs from the harness's structured return value.
 */
export function parseCppStdout(rawStdout, marker) {
  const text = String(rawStdout || '');
  const beginTag = `${marker}:RESULT:`;
  const endTag = `\n${marker}:END`;

  const startIdx = text.lastIndexOf(beginTag);
  if (startIdx === -1) {
    return {
      ok: false,
      error:
        'Program exited without returning a result (did your code call exit() or abort early?).',
      userStdout: text.trimEnd(),
    };
  }

  const endIdx = text.indexOf(endTag, startIdx + beginTag.length);
  if (endIdx === -1) {
    return {
      ok: false,
      error: 'Incomplete result marker from program output.',
      userStdout: text.slice(0, startIdx).trimEnd(),
    };
  }

  const userStdout = text.slice(0, startIdx).replace(/\r?\n$/, '');
  const payloadStr = text.slice(startIdx + beginTag.length, endIdx);

  // Check optional bit-width header (e.g. "32:<json>" or "64:<json>" or "0:<json>")
  const colonIdx = payloadStr.indexOf(':');
  if (colonIdx === -1) {
    return {
      ok: false,
      error: 'Malformed result header from C++ harness.',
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
      error: `Could not parse C++ return value: ${err.message}`,
      userStdout,
    };
  }
}

/**
 * Wraps the user's C++23 solution with a generated `main()` harness that:
 * - Pre-defines `TreeNode` (unless the user already defined `struct TreeNode`)
 * - Maps compiler diagnostics to user lines via `#line 1 "solution.cpp"`
 * - Reads the per-run random marker and all typed inputs from stdin BEFORE calling
 *   the user's function (with explicit 32-bit overflow guards — never silent truncation!)
 * - Serializes any `int`/`long long`/`bool`/`string`/`vector`/`TreeNode*` return value
 *   (with cycle detection for trees) framed by the random marker.
 */
export function buildCppWrappedSource({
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

  const { paramUses64, returnUses64, treeUses64 } = detectCppNumericWidths(
    problem,
    extraCases
  );
  const usesTree =
    returnType === 'tree' || params.some((p) => p?.type === 'tree');
  const userDefinedTreeNode = /\b(?:struct|class)\s+TreeNode\b/.test(userCode);
  const treeValType = treeUses64 ? 'long long' : 'int';

  const treeStructDef =
    usesTree && !userDefinedTreeNode
      ? `struct TreeNode {
    ${treeValType} val;
    TreeNode *left;
    TreeNode *right;
    TreeNode() : val(0), left(nullptr), right(nullptr) {}
    TreeNode(${treeValType} x) : val(x), left(nullptr), right(nullptr) {}
    TreeNode(${treeValType} x, TreeNode *l, TreeNode *r) : val(x), left(l), right(r) {}
};
`
      : '';

  const readParamLines = [];
  const callArgNames = [];

  for (let i = 0; i < params.length; i++) {
    const p = params[i];
    const vName = `__sg_arg_${i}`;
    callArgNames.push(vName);
    const is64 = Boolean(paramUses64[p.name]);
    const storageType = cppStorageTypeFor(p.type, is64);

    if (p.type === 'int') {
      readParamLines.push(
        is64
          ? `    long long ${vName} = __sg_read_i64();`
          : `    int ${vName} = __sg_read_i32("${p.name}");`
      );
    } else if (p.type === 'boolean') {
      readParamLines.push(`    bool ${vName} = (__sg_read_i64() != 0);`);
    } else if (p.type === 'string') {
      readParamLines.push(`    std::string ${vName} = __sg_read_string();`);
    } else if (p.type === 'int[]') {
      readParamLines.push(
        is64
          ? `    std::vector<long long> ${vName} = __sg_read_i64_vec();`
          : `    std::vector<int> ${vName} = __sg_read_i32_vec("${p.name}");`
      );
    } else if (p.type === 'string[]') {
      readParamLines.push(
        `    std::vector<std::string> ${vName} = __sg_read_string_vec();`
      );
    } else if (p.type === 'int[][]') {
      readParamLines.push(
        is64
          ? `    std::vector<std::vector<long long>> ${vName} = __sg_read_i64_mat();`
          : `    std::vector<std::vector<int>> ${vName} = __sg_read_i32_mat("${p.name}");`
      );
    } else if (p.type === 'tree') {
      readParamLines.push(
        `    ${storageType} ${vName} = __sg_read_tree("${p.name}", ${is64 ? 'true' : 'false'});`
      );
    }
  }

  const treeHelpers = usesTree
    ? `
static TreeNode* __sg_read_tree(const char* name, bool allow64) {
    long long n = __sg_read_i64();
    if (n <= 0) return nullptr;
    std::vector<std::optional<long long>> vals;
    vals.reserve((size_t)n);
    for (long long i = 0; i < n; ++i) {
        std::string tok;
        if (!(std::cin >> tok)) {
            std::cerr << "Harness error: unexpected EOF reading tree " << name << "\\n";
            std::exit(2);
        }
        if (tok == "N") {
            vals.push_back(std::nullopt);
        } else {
            long long v = std::strtoll(tok.c_str(), nullptr, 10);
            if (!allow64 && (v < INT_MIN || v > INT_MAX)) {
                std::cerr << "Overflow error: tree node value " << v << " in " << name << " exceeds 32-bit int range; use long long.\\n";
                std::exit(2);
            }
            vals.push_back(v);
        }
    }
    if (vals.empty() || !vals[0].has_value()) return nullptr;
    TreeNode* root = new TreeNode(static_cast<decltype(TreeNode::val)>(*vals[0]));
    std::queue<TreeNode*> q;
    q.push(root);
    size_t idx = 1;
    while (!q.empty() && idx < vals.size()) {
        TreeNode* cur = q.front();
        q.pop();
        if (vals[idx].has_value()) {
            cur->left = new TreeNode(static_cast<decltype(TreeNode::val)>(*vals[idx]));
            q.push(cur->left);
        }
        idx++;
        if (idx < vals.size()) {
            if (vals[idx].has_value()) {
                cur->right = new TreeNode(static_cast<decltype(TreeNode::val)>(*vals[idx]));
                q.push(cur->right);
            }
            idx++;
        }
    }
    return root;
}

static void __sg_write_json(const TreeNode* root, std::string& out) {
    if (!root) {
        out += "[]";
        return;
    }
    std::unordered_set<const TreeNode*> visited;
    std::vector<std::optional<long long>> arr;
    std::queue<const TreeNode*> q;
    q.push(root);
    const size_t MAX_NODES = 1500000;
    while (!q.empty()) {
        const TreeNode* cur = q.front();
        q.pop();
        if (!cur) {
            arr.push_back(std::nullopt);
            continue;
        }
        if (!visited.insert(cur).second) {
            std::cerr << "Cycle detected in returned binary tree — cannot serialize to level-order array.\\n";
            std::exit(3);
        }
        if (visited.size() > MAX_NODES) {
            std::cerr << "Returned binary tree exceeds maximum node limit.\\n";
            std::exit(3);
        }
        arr.push_back(static_cast<long long>(cur->val));
        q.push(cur->left);
        q.push(cur->right);
    }
    while (!arr.empty() && !arr.back().has_value()) arr.pop_back();
    out.push_back('[');
    for (size_t i = 0; i < arr.size(); ++i) {
        if (i > 0) out.push_back(',');
        if (arr[i].has_value()) out += std::to_string(*arr[i]);
        else out += "null";
    }
    out.push_back(']');
}
`
    : '';

  const callExpr = `${fnName}(${callArgNames.join(', ')})`;
  const invokeBlock = returnType
    ? `    auto __sg_result = ${callExpr};
    std::cout.flush();
    std::string __sg_json;
    __sg_write_json(__sg_result, __sg_json);
    int __sg_bits = __sg_result_bits(__sg_result);
    std::cout << "\\n" << __sg_marker << ":RESULT:" << __sg_bits << ":" << __sg_json << "\\n" << __sg_marker << ":END\\n";
    std::cout.flush();`
    : `    ${callExpr};
    std::cout.flush();
    std::cout << "\\n" << __sg_marker << ":RESULT:0:null\\n" << __sg_marker << ":END\\n";
    std::cout.flush();`;

  const source = `#include <bits/stdc++.h>
using namespace std;

${treeStructDef}
#line 1 "solution.cpp"
${userCode}
#line 1 "harness.cpp"

namespace {

static std::string __sg_read_line_raw() {
    std::string line;
    if (!std::getline(std::cin, line)) {
        std::cerr << "Harness error: unexpected EOF reading line.\\n";
        std::exit(2);
    }
    if (!line.empty() && line.back() == '\\r') line.pop_back();
    return line;
}

static long long __sg_read_i64() {
    long long v = 0;
    if (!(std::cin >> v)) {
        std::cerr << "Harness error: failed to parse integer input.\\n";
        std::exit(2);
    }
    return v;
}

static int __sg_read_i32(const char* name) {
    long long v = __sg_read_i64();
    if (v < INT_MIN || v > INT_MAX) {
        std::cerr << "Overflow error: input value " << v << " for parameter " << name << " exceeds 32-bit int range; use long long.\\n";
        std::exit(2);
    }
    return static_cast<int>(v);
}

static std::string __sg_read_string() {
    long long len = __sg_read_i64();
    // Consume the single newline immediately after byte length
    int ch = std::cin.get();
    if (ch == '\\r') std::cin.get();
    std::string s((size_t)(len > 0 ? len : 0), '\\0');
    if (len > 0) {
        std::cin.read(&s[0], len);
    }
    return s;
}

static std::vector<long long> __sg_read_i64_vec() {
    long long n = __sg_read_i64();
    std::vector<long long> v;
    if (n > 0) {
        v.resize((size_t)n);
        for (long long i = 0; i < n; ++i) v[(size_t)i] = __sg_read_i64();
    }
    return v;
}

static std::vector<int> __sg_read_i32_vec(const char* name) {
    long long n = __sg_read_i64();
    std::vector<int> v;
    if (n > 0) {
        v.resize((size_t)n);
        for (long long i = 0; i < n; ++i) v[(size_t)i] = __sg_read_i32(name);
    }
    return v;
}

static std::vector<std::string> __sg_read_string_vec() {
    long long n = __sg_read_i64();
    std::vector<std::string> v;
    if (n > 0) {
        v.reserve((size_t)n);
        for (long long i = 0; i < n; ++i) v.push_back(__sg_read_string());
    }
    return v;
}

static std::vector<std::vector<long long>> __sg_read_i64_mat() {
    long long rows = __sg_read_i64();
    std::vector<std::vector<long long>> m;
    if (rows > 0) {
        m.reserve((size_t)rows);
        for (long long r = 0; r < rows; ++r) m.push_back(__sg_read_i64_vec());
    }
    return m;
}

static std::vector<std::vector<int>> __sg_read_i32_mat(const char* name) {
    long long rows = __sg_read_i64();
    std::vector<std::vector<int>> m;
    if (rows > 0) {
        m.reserve((size_t)rows);
        for (long long r = 0; r < rows; ++r) m.push_back(__sg_read_i32_vec(name));
    }
    return m;
}

static void __sg_write_json(int v, std::string& out) { out += std::to_string(v); }
static void __sg_write_json(long long v, std::string& out) { out += std::to_string(v); }
static void __sg_write_json(long v, std::string& out) { out += std::to_string(v); }
static void __sg_write_json(unsigned int v, std::string& out) { out += std::to_string(v); }
static void __sg_write_json(unsigned long long v, std::string& out) { out += std::to_string(v); }
static void __sg_write_json(bool v, std::string& out) { out += (v ? "true" : "false"); }
static void __sg_write_json(const std::string& s, std::string& out) {
    out.push_back('"');
    for (unsigned char c : s) {
        switch (c) {
            case '"': out += "\\\\\\""; break;
            case '\\\\': out += "\\\\\\\\"; break;
            case '\\b': out += "\\\\b"; break;
            case '\\f': out += "\\\\f"; break;
            case '\\n': out += "\\\\n"; break;
            case '\\r': out += "\\\\r"; break;
            case '\\t': out += "\\\\t"; break;
            default:
                if (c < 0x20) {
                    char buf[8];
                    std::snprintf(buf, sizeof(buf), "\\\\u%04x", (unsigned)c);
                    out += buf;
                } else {
                    out.push_back((char)c);
                }
        }
    }
    out.push_back('"');
}

template <typename T>
static void __sg_write_json(const std::vector<T>& vec, std::string& out) {
    out.push_back('[');
    for (size_t i = 0; i < vec.size(); ++i) {
        if (i > 0) out.push_back(',');
        __sg_write_json(vec[i], out);
    }
    out.push_back(']');
}

static int __sg_result_bits(int) { return 32; }
static int __sg_result_bits(long long) { return 64; }
static int __sg_result_bits(long) { return (int)(sizeof(long) * 8); }
static int __sg_result_bits(const std::vector<int>&) { return 32; }
static int __sg_result_bits(const std::vector<long long>&) { return 64; }
static int __sg_result_bits(const std::vector<std::vector<int>>&) { return 32; }
static int __sg_result_bits(const std::vector<std::vector<long long>>&) { return 64; }
template <typename T>
static int __sg_result_bits(const T&) { return 0; }
${treeHelpers}
} // namespace

int main() {
    std::ios::sync_with_stdio(false);
    std::cin.tie(nullptr);

    // Read the per-run random marker and all arguments BEFORE running user code
    // so user code sees EOF on std::cin and can never read the marker.
    std::string __sg_marker = __sg_read_line_raw();
${readParamLines.join('\n')}
    std::string __sg_drain;
    while (std::getline(std::cin, __sg_drain)) {}

${invokeBlock}
    return 0;
}
`;

  return {
    source,
    widths: { paramUses64, returnUses64, treeUses64 },
  };
}

/**
 * Formats Clang C++ diagnostics cleanly with friendly hints for WebAssembly limits.
 */
export function formatCppDiagnostics(errors = []) {
  const lines = (Array.isArray(errors) ? errors : [String(errors || '')])
    .map((e) => String(e || '').trim())
    .filter(Boolean);

  const formatted = lines.map((line) =>
    line.replace(/\bsolution\.cpp:(\d+):(\d+):/g, 'Line $1, Col $2:')
  );

  const joined = formatted.join('\n');
  const tips = [];

  if (/cannot use '(?:throw|try)' with exceptions disabled/i.test(joined)) {
    tips.push(
      'Tip: C++ exceptions (try/throw/catch) are disabled in the browser WebAssembly runtime (-fno-exceptions). Use return values or conditionals instead.'
    );
  }
  if (
    /\b(?:std::thread|pthread|<thread>)\b|no member named 'thread' in namespace 'std'/i.test(
      joined
    )
  ) {
    tips.push(
      'Tip: Multithreading (std::thread) is not supported in the single-threaded browser WebAssembly runtime.'
    );
  }
  if (/redefinition of '(?:struct|class) TreeNode'/i.test(joined)) {
    tips.push(
      'Tip: struct TreeNode is already defined for you by the runner — remove the duplicate definition.'
    );
  }

  return tips.length > 0 ? `${joined}\n\n${tips.join('\n')}` : joined;
}
