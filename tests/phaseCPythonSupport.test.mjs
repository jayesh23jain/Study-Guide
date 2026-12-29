import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildPythonStarterCode,
  formatPythonDiagnostics,
  generatePythonRunMarker,
  parsePythonResultEnvelope,
} from '../client/src/utils/pythonHarness.js';
import {
  getFileNameForLanguage,
  getLanguageMeta,
  getStarterCodeForLanguage,
  normalizeLanguage,
} from '../client/src/utils/languages.js';
import {
  MAIN_APP_CSP,
  PYTHON_EXEC_SANDBOX_CSP,
} from '../server/src/middleware/securityHeaders.js';
import Attempt, { ATTEMPT_LANGUAGES } from '../server/src/models/Attempt.js';
import StudyRoom from '../server/src/models/StudyRoom.js';
import { buildUserPrompt } from '../server/src/controllers/hintController.js';
import { generateExplanationFromGroq } from '../server/src/controllers/explanationController.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

test('1. Python language metadata, normalization, filename, and starter code', () => {
  assert.equal(normalizeLanguage('python'), 'python');
  assert.equal(normalizeLanguage('  PYTHON  '), 'python');
  assert.equal(getLanguageMeta('python').label, 'Python 3');
  assert.equal(getLanguageMeta('python').monacoLanguage, 'python');
  assert.equal(getLanguageMeta('python').supportsDryRun, false);
  assert.equal(
    getFileNameForLanguage({ functionName: 'twoSum' }, 'python'),
    'twoSum.py'
  );

  const twoSumStarter = getStarterCodeForLanguage(
    {
      functionName: 'twoSum',
      params: [
        { name: 'nums', type: 'int[]' },
        { name: 'target', type: 'int' },
      ],
      returnType: 'int[]',
    },
    'python'
  );
  assert.match(twoSumStarter, /def twoSum\(nums: list\[int\], target: int\) -> list\[int\]:/);

  const treeStarter = buildPythonStarterCode({
    functionName: 'invertTree',
    params: [{ name: 'root', type: 'tree' }],
    returnType: 'tree',
  });
  assert.match(treeStarter, /class TreeNode:/);
  assert.match(treeStarter, /def invertTree\(root: TreeNode \| None\) -> TreeNode \| None:/);
});

test('2. Random per-run marker blocks Python result spoofing', () => {
  const m1 = generatePythonRunMarker();
  const m2 = generatePythonRunMarker();
  assert.match(m1, /^__SG_PY_[0-9a-f]{32}__$/);
  assert.notEqual(m1, m2);

  const valid = parsePythonResultEnvelope(`${m1}:RESULT:[0,1]:${m1}:END`, m1);
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.value, [0, 1]);

  const wrongMarker = parsePythonResultEnvelope(`${m2}:RESULT:[9,9]:${m2}:END`, m1);
  assert.equal(wrongMarker.ok, false);

  const missingMarker = parsePythonResultEnvelope('[9,9]', m1);
  assert.equal(missingMarker.ok, false);
});

test('3. Python diagnostic formatter maps solution.py lines and explains sandbox restrictions', () => {
  const formatted = formatPythonDiagnostics(
    'File "solution.py", line 4, in twoSum\nZeroDivisionError: division by zero',
    'import urllib.request\nimport threading\n'
  );
  assert.match(formatted, /Line 4 \(solution\.py\)/);
  assert.match(formatted, /networking modules/i);
  assert.match(formatted, /multithreading/i);
});

test('4. Python sandbox enforces opaque origin, connect-src none, and clean script syntax', () => {
  assert.equal(MAIN_APP_CSP.includes('unsafe-eval'), false);
  assert.match(PYTHON_EXEC_SANDBOX_CSP, /connect-src 'none'/);
  assert.match(PYTHON_EXEC_SANDBOX_CSP, /wasm-unsafe-eval/);

  const pyRunnerSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'client/src/utils/pythonRunner.js'),
    'utf8'
  );
  const sandboxAttrs = [
    ...pyRunnerSrc.matchAll(
      /setAttribute\(\s*['"]sandbox['"]\s*,\s*['"]([^'"]+)['"]\s*\)/g
    ),
  ];
  assert.ok(sandboxAttrs.length >= 1);
  for (const m of sandboxAttrs) {
    assert.equal(m[1], 'allow-scripts');
  }
  assert.match(pyRunnerSrc, /caches\.open/);

  const html = fs.readFileSync(
    path.join(REPO_ROOT, 'client/public/python-exec-sandbox.html'),
    'utf8'
  );
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, 'python-exec-sandbox.html must have an inline <script>');
  assert.doesNotThrow(
    () => new Function(scriptMatch[1]),
    'python-exec-sandbox.html script must parse cleanly'
  );

  const workerMatch = scriptMatch[1].match(
    /const\s+EXEC_WORKER_SOURCE\s*=\s*(`[\s\S]*?`);/
  );
  assert.ok(workerMatch, 'python-exec-sandbox.html must define EXEC_WORKER_SOURCE');
  const workerSource = new Function(`return ${workerMatch[1]};`)();
  assert.doesNotThrow(
    () => new Function(workerSource),
    'python-exec-sandbox.html embedded worker source must parse cleanly'
  );
  assert.match(workerSource, /jsglobals:\s*Object\.create\(null\)/);
  assert.match(workerSource, /_SgSandboxImportBlocker/);
});

test('5. Backend models, hints, explanations, gitignore, and licenses support Python', async () => {
  assert.ok(ATTEMPT_LANGUAGES.includes('python'));
  assert.ok(Attempt.schema.path('language').enumValues.includes('python'));
  assert.ok(StudyRoom.schema.path('language').enumValues.includes('python'));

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
    language: 'python',
    cleanCode: 'def twoSum(nums, target):\n    return []',
    cleanQuestion: '',
    lastFailedTest: null,
  });
  assert.match(hintPrompt, /Language:\s*Python 3/);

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
      referenceSolution: 'NEVER_EXPOSE_REF',
    },
    passedCode: 'def twoSum(nums):\n    return [0, 1]',
    language: 'python',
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
  assert.match(capturedSys, /Python 3/);
  assert.match(capturedUsr, /Language:\s*Python 3/);
  assert.equal(capturedUsr.includes('NEVER_EXPOSE_REF'), false);

  const gitignore = fs.readFileSync(path.join(REPO_ROOT, '.gitignore'), 'utf8');
  assert.match(gitignore, /client\/public\/pyodide-assets\//);

  const licenses = fs.readFileSync(
    path.join(REPO_ROOT, 'THIRD_PARTY_LICENSES.md'),
    'utf8'
  );
  assert.match(licenses, /Pyodide/);
  assert.match(licenses, /MPL-2\.0/);
  assert.match(licenses, /PSF-2\.0/);

  // StudyRoomPage saves per-language code in shared Y.Doc map and swaps to boilerplate on switch
  const studyRoomSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'client/src/pages/StudyRoomPage.jsx'),
    'utf8'
  );
  assert.match(studyRoomSrc, /getMap\(['"]codeByLang['"]\)/);
  assert.match(studyRoomSrc, /yCodeByLang\.set\(language,/);
});
