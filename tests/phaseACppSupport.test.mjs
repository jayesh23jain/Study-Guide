import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BITS_STDCPP_HEADER,
  INT32_MAX,
  INT32_MIN,
  buildCppStarterCode,
  buildCppWrappedSource,
  detectCppNumericWidths,
  exceedsInt32,
  formatCppDiagnostics,
  generateRunMarker,
  parseCppStdout,
  serializeCppStdin,
} from '../client/src/utils/cppHarness.js';
import {
  getFileNameForLanguage,
  getLanguageMeta,
  getStarterCodeForLanguage,
  normalizeLanguage,
} from '../client/src/utils/languages.js';
import {
  CPP_COMPILE_SANDBOX_CSP,
  CPP_EXEC_SANDBOX_CSP,
  MAIN_APP_CSP,
} from '../server/src/middleware/securityHeaders.js';
import Attempt, { ATTEMPT_LANGUAGES } from '../server/src/models/Attempt.js';
import StudyRoom from '../server/src/models/StudyRoom.js';
import { buildUserPrompt } from '../server/src/controllers/hintController.js';
import { generateExplanationFromGroq } from '../server/src/controllers/explanationController.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

test('1. Language helpers normalize values, metadata, and file extensions', () => {
  assert.equal(normalizeLanguage('cpp'), 'cpp');
  assert.equal(normalizeLanguage('C++'), 'javascript');
  assert.equal(normalizeLanguage('  CPP  '), 'cpp');
  assert.equal(normalizeLanguage(''), 'javascript');
  assert.equal(getLanguageMeta('cpp').label, 'C++ (gnu++23)');
  assert.equal(getLanguageMeta('cpp').supportsDryRun, false);
  assert.equal(getLanguageMeta('javascript').supportsDryRun, true);
  assert.equal(getFileNameForLanguage({ functionName: 'twoSum' }, 'cpp'), 'twoSum.cpp');
  assert.equal(getFileNameForLanguage({ functionName: 'twoSum' }, 'javascript'), 'twoSum.js');
});

test('2. 64-bit long long detection prevents silent 32-bit overflow', () => {
  assert.equal(exceedsInt32(INT32_MAX), false);
  assert.equal(exceedsInt32(INT32_MIN), false);
  assert.equal(exceedsInt32(INT32_MAX + 1), true);
  assert.equal(exceedsInt32(INT32_MIN - 1), true);
  assert.equal(exceedsInt32([1, [2, 3000000000]]), true);

  // Regular 32-bit Two Sum stays int / vector<int>
  const twoSum = {
    functionName: 'twoSum',
    params: [
      { name: 'nums', type: 'int[]' },
      { name: 'target', type: 'int' },
    ],
    returnType: 'int[]',
    constraints: [
      { description: '2 <= nums.length <= 10^4' },
      { description: '-10^9 <= nums[i] <= 10^9' },
      { description: '-10^9 <= target <= 10^9' },
    ],
    examples: [{ input: { nums: [2, 7, 11, 15], target: 9 }, expected: [0, 1] }],
  };
  const twoSumWidths = detectCppNumericWidths(twoSum);
  assert.equal(twoSumWidths.paramUses64.nums, false);
  assert.equal(twoSumWidths.paramUses64.target, false);
  assert.equal(twoSumWidths.returnUses64, false);
  const twoSumStarter = buildCppStarterCode(twoSum);
  assert.match(twoSumStarter, /#include <bits\/stdc\+\+\.h>/);
  assert.match(twoSumStarter, /vector<int> twoSum\(vector<int>& nums, int target\)/);

  // Large sum problem (length 10^5 * max 10^5 = 10^10 > INT32_MAX) promotes return to long long
  const sumProblem = {
    functionName: 'totalSum',
    params: [{ name: 'nums', type: 'int[]' }],
    returnType: 'int',
    constraints: [
      { description: '1 <= nums.length <= 10^5' },
      { description: '-10^5 <= nums[i] <= 10^5' },
    ],
    examples: [{ input: { nums: [1, 2, 3] }, expected: 6 }],
  };
  const sumWidths = detectCppNumericWidths(sumProblem);
  assert.equal(sumWidths.paramUses64.nums, false);
  assert.equal(sumWidths.returnUses64, true);
  assert.match(buildCppStarterCode(sumProblem), /long long totalSum\(vector<int>& nums\)/);

  // Explicit 64-bit input & expected value promotes both param and return to long long
  const bigValuesProblem = {
    functionName: 'sumLarge',
    params: [{ name: 'nums', type: 'int[]' }],
    returnType: 'int',
    constraints: [],
    examples: [
      { input: { nums: [2000000000, 2000000000] }, expected: 4000000000 },
    ],
  };
  const bigWidths = detectCppNumericWidths(bigValuesProblem);
  assert.equal(bigWidths.paramUses64.nums, false);
  assert.equal(bigWidths.returnUses64, true);

  const hugeInputProblem = {
    functionName: 'doubleBig',
    params: [{ name: 'x', type: 'int' }],
    returnType: 'int',
    constraints: [{ description: '-10^12 <= x <= 10^12' }],
    examples: [{ input: { x: 3000000000 }, expected: 6000000000 }],
  };
  const hugeStarter = getStarterCodeForLanguage(hugeInputProblem, 'cpp');
  assert.match(hugeStarter, /long long doubleBig\(long long x\)/);
});

test('3. Binary tree starter code and harness include TreeNode* and cycle protection', () => {
  const treeProblem = {
    functionName: 'invertTree',
    params: [{ name: 'root', type: 'tree' }],
    returnType: 'tree',
    constraints: [{ description: '-100 <= Node.val <= 100' }],
    examples: [{ input: { root: [4, 2, 7, 1, 3, 6, 9] }, expected: [4, 7, 2, 9, 6, 3, 1] }],
  };

  const starter = buildCppStarterCode(treeProblem);
  assert.match(starter, /TreeNode\* invertTree\(TreeNode\* root\)/);
  assert.match(starter, /struct TreeNode/);

  const wrappedDefault = buildCppWrappedSource({
    userCode: 'TreeNode* invertTree(TreeNode* root) { return root; }',
    problem: treeProblem,
  });
  assert.match(wrappedDefault.source, /struct TreeNode \{/);
  assert.match(wrappedDefault.source, /#line 1 "solution\.cpp"/);
  assert.match(wrappedDefault.source, /Cycle detected in returned binary tree/);
  assert.match(wrappedDefault.source, /while \(std::getline\(std::cin, __sg_drain\)\)/);

  // If user defines struct TreeNode themselves, harness avoids duplicate definition
  const wrappedCustom = buildCppWrappedSource({
    userCode:
      'struct TreeNode { int val; TreeNode *left, *right; TreeNode(int x=0):val(x),left(nullptr),right(nullptr){} };\nTreeNode* invertTree(TreeNode* r){return r;}',
    problem: treeProblem,
  });
  assert.equal((wrappedCustom.source.match(/struct TreeNode \{/g) || []).length, 1);
});

test('4. Random per-run marker blocks stdout spoofing and preserves user console logs', () => {
  const m1 = generateRunMarker();
  const m2 = generateRunMarker();
  assert.match(m1, /^__SG_CPP_[0-9a-f]{32}__$/);
  assert.notEqual(m1, m2);

  // User tries to forge a fake result using a guessed marker + JSON
  const fakeLog = `[0,1]\n${m2}:RESULT:32:[0,1]\n${m2}:END`;
  const realStdout = `${fakeLog}\n${m1}:RESULT:32:[1,2]\n${m1}:END\n`;
  const parsed = parseCppStdout(realStdout, m1);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.value, [1, 2]);
  assert.equal(parsed.returnBits, 32);
  assert.ok(parsed.userStdout.includes('[0,1]'));

  // If real marker is missing (e.g. user called exit(0) after printing fake output), fail!
  const spoofOnly = parseCppStdout(fakeLog, m1);
  assert.equal(spoofOnly.ok, false);
  assert.match(spoofOnly.error, /without returning a result/i);
});

test('5. Stdin serializer handles multiline strings, trees, booleans, and 2D arrays', () => {
  const marker = '__SG_CPP_0123456789abcdef0123456789abcdef__';
  const payload = serializeCppStdin({
    marker,
    params: [
      { name: 's', type: 'string' },
      { name: 'flag', type: 'boolean' },
      { name: 'root', type: 'tree' },
      { name: 'grid', type: 'int[][]' },
    ],
    args: ['hi\nthere', true, [1, null, 2], [[1, 2], []]],
  });

  const lines = payload.split('\n');
  assert.equal(lines[0], marker);
  assert.equal(lines[1], '8'); // "hi\nthere" = 8 UTF-8 bytes
  assert.equal(lines[2], 'hi');
  assert.equal(lines[3], 'there');
  assert.equal(lines[4], '1'); // true
  assert.equal(lines[5], '3'); // tree length
  assert.equal(lines[6], '1 N 2');
  assert.equal(lines[7], '2'); // grid rows
  assert.equal(lines[8], '2'); // row 0 len
  assert.equal(lines[9], '1 2');
  assert.equal(lines[10], '0'); // row 1 len
});

test('6. Diagnostic formatter maps solution.cpp lines and adds WASM limitation tips', () => {
  const msg = formatCppDiagnostics([
    "solution.cpp:4:12: error: cannot use 'throw' with exceptions disabled",
    "solution.cpp:7:5: error: no member named 'thread' in namespace 'std'",
  ]);
  assert.match(msg, /Line 4, Col 12:/);
  assert.match(msg, /Line 7, Col 5:/);
  assert.match(msg, /-fno-exceptions/);
  assert.match(msg, /std::thread/);
});

test('7. Sandbox CSP, opaque isolation, and main app CSP remain strict', () => {
  assert.equal(MAIN_APP_CSP.includes('unsafe-eval'), false);
  assert.match(CPP_COMPILE_SANDBOX_CSP, /connect-src 'none'/);
  assert.match(CPP_COMPILE_SANDBOX_CSP, /wasm-unsafe-eval/);
  assert.match(CPP_EXEC_SANDBOX_CSP, /connect-src 'none'/);
  assert.match(CPP_EXEC_SANDBOX_CSP, /wasm-unsafe-eval/);
  assert.equal(CPP_EXEC_SANDBOX_CSP.includes("'unsafe-eval'"), false);

  const cppRunnerSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'client/src/utils/cppRunner.js'),
    'utf8'
  );
  // Both sandboxes must stay opaque ("allow-scripts" ONLY, never "allow-same-origin")
  const sandboxAttrs = [...cppRunnerSrc.matchAll(/setAttribute\(\s*['"]sandbox['"]\s*,\s*['"]([^'"]+)['"]\s*\)/g)];
  assert.ok(sandboxAttrs.length >= 1);
  for (const m of sandboxAttrs) {
    assert.equal(m[1], 'allow-scripts');
  }
  // Parent-origin Cache API caches /clang-assets without loosening sandbox
  assert.match(cppRunnerSrc, /caches\.open/);

  // Verify both sandbox HTML inline scripts & embedded worker strings parse cleanly
  for (const file of ['cpp-compile-sandbox.html', 'cpp-exec-sandbox.html']) {
    const html = fs.readFileSync(path.join(REPO_ROOT, 'client/public', file), 'utf8');
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch, `${file} must have an inline <script>`);
    assert.doesNotThrow(() => new Function(scriptMatch[1]), `${file} script must parse cleanly`);

    // Also evaluate the outer template string for the embedded worker source and parse it!
    const workerConstMatch = scriptMatch[1].match(
      /const\s+(?:COMPILER|EXEC)_WORKER_SOURCE\s*=\s*(`[\s\S]*?`);/
    );
    assert.ok(workerConstMatch, `${file} must define embedded worker source`);
    const workerSource = new Function(`return ${workerConstMatch[1]};`)();
    assert.doesNotThrow(
      () => new Function(workerSource),
      `${file} embedded worker source must parse cleanly`
    );
  }
});

test('8. Backend models, hints, explanations, gitignore, and licenses support C++', async () => {
  assert.deepEqual(ATTEMPT_LANGUAGES, ['javascript', 'cpp', 'java', 'python']);
  assert.equal(Attempt.schema.path('language').options.default, 'javascript');
  assert.equal(Attempt.schema.path('passedLanguage').options.default, 'javascript');
  assert.equal(StudyRoom.schema.path('language').options.default, 'javascript');

  const hintPrompt = buildUserPrompt({
    problem: {
      title: 'Two Sum',
      statement: 'Find two indices.',
      functionName: 'twoSum',
      params: [
        { name: 'nums', type: 'int[]' },
        { name: 'target', type: 'int' },
      ],
      returnType: 'int[]',
      constraints: [],
    },
    level: 1,
    language: 'cpp',
    cleanCode: 'vector<int> twoSum(vector<int>& nums, int target) { return {}; }',
    cleanQuestion: '',
    lastFailedTest: null,
  });
  assert.match(hintPrompt, /Language:\s*C\+\+ \(gnu\+\+23\)/);

  let capturedSystemPrompt = '';
  let capturedUserPrompt = '';
  await generateExplanationFromGroq({
    problem: {
      title: 'Two Sum',
      statement: 'Find two indices.',
      functionName: 'twoSum',
      params: [{ name: 'nums', type: 'int[]' }],
      returnType: 'int[]',
      constraints: [],
      referenceSolution: 'SECRET_SHOULD_NEVER_BE_SENT',
    },
    passedCode: 'vector<int> twoSum(vector<int>& nums) { return {0, 1}; }',
    language: 'cpp',
    callGroqImpl: async ({ systemPrompt, userPrompt }) => {
      capturedSystemPrompt = systemPrompt;
      capturedUserPrompt = userPrompt;
      return {
        content: JSON.stringify({
          idea: 'Returns the matching indices.',
          steps: ['Check indices', 'Return pair'],
          timeComplexity: 'O(1) time.',
          spaceComplexity: 'O(1) space.',
        }),
        model: 'openai/gpt-oss-120b',
        durationMs: 12,
      };
    },
  });
  assert.match(capturedSystemPrompt, /C\+\+/);
  assert.match(capturedUserPrompt, /Language:\s*C\+\+/);
  assert.equal(capturedUserPrompt.includes('SECRET_SHOULD_NEVER_BE_SENT'), false);

  const gitignore = fs.readFileSync(path.join(REPO_ROOT, '.gitignore'), 'utf8');
  assert.match(gitignore, /client\/dist\//);
  assert.match(gitignore, /client\/public\/clang-assets\//);
  assert.match(gitignore, /prototype\//);

  const licenses = fs.readFileSync(
    path.join(REPO_ROOT, 'THIRD_PARTY_LICENSES.md'),
    'utf8'
  );
  assert.match(licenses, /Apache-2\.0 WITH LLVM-exception/);
  assert.match(licenses, /@live-codes\/clang-wasm/);

  assert.match(BITS_STDCPP_HEADER, /#include <vector>/);
  assert.match(BITS_STDCPP_HEADER, /#include <unordered_map>/);
  assert.match(BITS_STDCPP_HEADER, /#include <ranges>/);
});
