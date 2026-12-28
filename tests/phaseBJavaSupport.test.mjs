import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildJavaSourceFiles,
  buildJavaStarterCode,
  detectJavaNumericWidths,
  formatJavaDiagnostics,
  generateJavaRunMarker,
  parseJavaStdout,
  serializeJavaInput,
} from '../client/src/utils/javaHarness.js';
import {
  getFileNameForLanguage,
  getLanguageMeta,
  getStarterCodeForLanguage,
  normalizeLanguage,
} from '../client/src/utils/languages.js';
import {
  JAVA_COMPILE_SANDBOX_CSP,
  JAVA_EXEC_SANDBOX_CSP,
  MAIN_APP_CSP,
} from '../server/src/middleware/securityHeaders.js';
import { buildUserPrompt } from '../server/src/controllers/hintController.js';
import { generateExplanationFromGroq } from '../server/src/controllers/explanationController.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

test('1. Java language metadata, normalization, and Solution.java filename', () => {
  assert.equal(normalizeLanguage('java'), 'java');
  assert.equal(normalizeLanguage('  JAVA  '), 'java');
  assert.equal(getLanguageMeta('java').label, 'Java (TeaVM)');
  assert.equal(getLanguageMeta('java').monacoLanguage, 'java');
  assert.equal(getLanguageMeta('java').supportsDryRun, false);
  assert.equal(
    getFileNameForLanguage({ functionName: 'twoSum' }, 'java'),
    'Solution.java'
  );
});

test('2. 64-bit long promotion prevents silent 32-bit overflow in Java', () => {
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
  const twoSumStarter = buildJavaStarterCode(twoSum);
  assert.match(twoSumStarter, /public class Solution/);
  assert.match(twoSumStarter, /public int\[\] twoSum\(int\[\] nums, int target\)/);

  const bigSum = {
    functionName: 'bigSum',
    params: [{ name: 'nums', type: 'int[]' }],
    returnType: 'int',
    constraints: [
      { description: '1 <= nums.length <= 10^5' },
      { description: '-10^5 <= nums[i] <= 10^5' },
    ],
    examples: [{ input: { nums: [2000000000, 2000000000] }, expected: 4000000000 }],
  };
  const widths = detectJavaNumericWidths(bigSum);
  assert.equal(widths.returnUses64, true);
  assert.match(buildJavaStarterCode(bigSum), /public long bigSum\(int\[\] nums\)/);

  const hugeParam = {
    functionName: 'doubleBig',
    params: [{ name: 'x', type: 'int' }],
    returnType: 'int',
    constraints: [{ description: '-10^12 <= x <= 10^12' }],
    examples: [{ input: { x: 3000000000 }, expected: 6000000000 }],
  };
  assert.match(
    getStarterCodeForLanguage(hugeParam, 'java'),
    /public long doubleBig\(long x\)/
  );
});

test('3. Multi-file Java harness includes Solution.java, optional TreeNode.java, cycle protection, and wipes args before user call', () => {
  const treeProblem = {
    functionName: 'invertTree',
    params: [{ name: 'root', type: 'tree' }],
    returnType: 'tree',
    constraints: [{ description: '-100 <= Node.val <= 100' }],
    examples: [
      { input: { root: [4, 2, 7, 1, 3, 6, 9] }, expected: [4, 7, 2, 9, 6, 3, 1] },
    ],
  };

  const starter = buildJavaStarterCode(treeProblem);
  assert.match(starter, /public TreeNode invertTree\(TreeNode root\)/);
  assert.match(starter, /public class TreeNode/);

  const built = buildJavaSourceFiles({
    userCode:
      'public class Solution { public TreeNode invertTree(TreeNode root) { return root; } }',
    problem: treeProblem,
  });
  const fileNames = built.files.map((f) => f.fileName);
  assert.deepEqual(fileNames, ['Solution.java', 'TreeNode.java', 'Main.java']);

  const mainSrc = built.files.find((f) => f.fileName === 'Main.java').source;
  assert.match(mainSrc, /args\[0\] = null;\s*args\[1\] = null;/);
  assert.match(mainSrc, /IdentityHashMap<TreeNode, Boolean>/);
  assert.match(mainSrc, /Cycle detected in returned binary tree/);

  // Omit duplicate TreeNode.java if user already defined class TreeNode
  const builtCustom = buildJavaSourceFiles({
    userCode:
      'class TreeNode { int val; TreeNode left, right; }\npublic class Solution { public TreeNode invertTree(TreeNode r) { return r; } }',
    problem: treeProblem,
  });
  assert.deepEqual(
    builtCustom.files.map((f) => f.fileName),
    ['Solution.java', 'Main.java']
  );
});

test('4. Random per-run marker blocks Java stdout spoofing and preserves System.out logs', () => {
  const m1 = generateJavaRunMarker();
  const m2 = generateJavaRunMarker();
  assert.match(m1, /^__SG_JAVA_[0-9a-f]{32}__$/);
  assert.notEqual(m1, m2);

  const spoofText = `[9,9]\n${m2}:RESULT:32:[9,9]\n${m2}:END`;
  const realStdout = `${spoofText}\n${m1}:RESULT:32:[0,1]\n${m1}:END\n`;
  const parsed = parseJavaStdout(realStdout, m1);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.value, [0, 1]);
  assert.equal(parsed.returnBits, 32);
  assert.ok(parsed.userStdout.includes('[9,9]'));

  const spoofOnly = parseJavaStdout(spoofText, m1);
  assert.equal(spoofOnly.ok, false);
  assert.match(spoofOnly.error, /without returning a result/i);
});

test('5. Java input serializer handles multiline strings, booleans, trees, and 2D arrays', () => {
  const payload = serializeJavaInput({
    params: [
      { name: 's', type: 'string' },
      { name: 'flag', type: 'boolean' },
      { name: 'root', type: 'tree' },
      { name: 'grid', type: 'int[][]' },
    ],
    args: ['hi\nthere', true, [1, null, 2], [[1, 2], []]],
  });

  const lines = payload.split('\n');
  assert.equal(lines[0], '8');
  assert.equal(lines[1], 'hi');
  assert.equal(lines[2], 'there');
  assert.equal(lines[3], '1');
  assert.equal(lines[4], '3');
  assert.equal(lines[5], '1 N 2');
  assert.equal(lines[6], '2');
  assert.equal(lines[7], '2');
  assert.equal(lines[8], '1 2');
  assert.equal(lines[9], '0');
});

test('6. Java diagnostic formatter maps lines and explains unsupported TeaVM/sandbox APIs', () => {
  const msg = formatJavaDiagnostics(
    [
      '[javac error] Solution.java:5 cannot find symbol: class File',
      '[teavm error] Method java.net.URL.openConnection() was not found',
    ],
    'import java.io.File;\nimport java.net.URL;\nnew Thread(() -> {}).start();'
  );
  assert.match(msg, /Line 5/);
  assert.match(msg, /filesystem APIs/i);
  assert.match(msg, /networking APIs/i);
  assert.match(msg, /multithreading/i);
});

test('7. Java sandboxes stay strictly opaque with connect-src none and clean script syntax', () => {
  assert.equal(MAIN_APP_CSP.includes('unsafe-eval'), false);
  assert.match(JAVA_COMPILE_SANDBOX_CSP, /connect-src 'none'/);
  assert.match(JAVA_COMPILE_SANDBOX_CSP, /wasm-unsafe-eval/);
  assert.match(JAVA_EXEC_SANDBOX_CSP, /connect-src 'none'/);
  assert.match(JAVA_EXEC_SANDBOX_CSP, /wasm-unsafe-eval/);

  const javaRunnerSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'client/src/utils/javaRunner.js'),
    'utf8'
  );
  const sandboxAttrs = [
    ...javaRunnerSrc.matchAll(
      /setAttribute\(\s*['"]sandbox['"]\s*,\s*['"]([^'"]+)['"]\s*\)/g
    ),
  ];
  assert.ok(sandboxAttrs.length >= 1);
  for (const m of sandboxAttrs) {
    assert.equal(m[1], 'allow-scripts');
  }
  assert.match(javaRunnerSrc, /caches\.open/);

  for (const file of ['java-compile-sandbox.html', 'java-exec-sandbox.html']) {
    const html = fs.readFileSync(
      path.join(REPO_ROOT, 'client/public', file),
      'utf8'
    );
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch, `${file} must have an inline <script>`);
    assert.doesNotThrow(
      () => new Function(scriptMatch[1]),
      `${file} inline script must parse cleanly`
    );
    const workerMatch = scriptMatch[1].match(
      /const\s+(?:COMPILER|EXEC)_WORKER_SOURCE\s*=\s*(`[\s\S]*?`);/
    );
    assert.ok(workerMatch, `${file} must define embedded worker source`);
    const workerSource = new Function(`return ${workerMatch[1]};`)();
    assert.doesNotThrow(
      () => new Function(workerSource),
      `${file} embedded worker source must parse cleanly`
    );
  }
});

test('8. Backend hints/explanations, gitignore, prebuild, and licenses support Java (no CheerpJ)', async () => {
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
    language: 'java',
    cleanCode: 'public class Solution { public int[] twoSum(int[] nums, int target) { return new int[]{}; } }',
    cleanQuestion: '',
    lastFailedTest: null,
  });
  assert.match(hintPrompt, /Language:\s*Java/);

  let capturedSys = '';
  let capturedUsr = '';
  await generateExplanationFromGroq({
    problem: {
      title: 'Two Sum',
      statement: 'Find two indices.',
      functionName: 'twoSum',
      params: [{ name: 'nums', type: 'int[]' }],
      returnType: 'int[]',
      constraints: [],
      referenceSolution: 'NEVER_EXPOSE_THIS',
    },
    passedCode: 'public class Solution { public int[] twoSum(int[] nums) { return new int[]{0,1}; } }',
    language: 'java',
    callGroqImpl: async ({ systemPrompt, userPrompt }) => {
      capturedSys = systemPrompt;
      capturedUsr = userPrompt;
      return {
        content: JSON.stringify({
          idea: 'Returns matching indices.',
          steps: ['Check pair', 'Return result'],
          timeComplexity: 'O(1) time.',
          spaceComplexity: 'O(1) space.',
        }),
        model: 'openai/gpt-oss-120b',
        durationMs: 10,
      };
    },
  });
  assert.match(capturedSys, /Java/);
  assert.match(capturedUsr, /Language:\s*Java/);
  assert.equal(capturedUsr.includes('NEVER_EXPOSE_THIS'), false);

  const gitignore = fs.readFileSync(path.join(REPO_ROOT, '.gitignore'), 'utf8');
  assert.match(gitignore, /client\/\.cache\//);
  assert.match(gitignore, /client\/public\/teavm-assets\//);

  const licenses = fs.readFileSync(
    path.join(REPO_ROOT, 'THIRD_PARTY_LICENSES.md'),
    'utf8'
  );
  assert.match(licenses, /teavm-javac/);
  assert.match(licenses, /Apache License 2\.0/);
  assert.equal(/cheerpj/i.test(licenses), false);
});
