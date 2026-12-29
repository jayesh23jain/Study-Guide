/**
 * Shared language metadata & starter-code registry for the editor and runners.
 * Supports JavaScript (Web Worker), C++ (Clang 22 WASM, gnu++23),
 * Java (self-hosted teavm-javac), and Python 3 (self-hosted Pyodide).
 */

import { buildCppStarterCode } from './cppHarness.js';
import { buildJavaStarterCode } from './javaHarness.js';
import { buildPythonStarterCode } from './pythonHarness.js';

export const SUPPORTED_LANGUAGES = [
  {
    id: 'javascript',
    label: 'JavaScript',
    shortLabel: 'JS',
    monacoLanguage: 'javascript',
    extension: '.js',
    supportsDryRun: true,
  },
  {
    id: 'cpp',
    label: 'C++ (gnu++23)',
    shortLabel: 'C++',
    monacoLanguage: 'cpp',
    extension: '.cpp',
    supportsDryRun: false,
  },
  {
    id: 'java',
    label: 'Java (TeaVM)',
    shortLabel: 'Java',
    monacoLanguage: 'java',
    extension: '.java',
    supportsDryRun: false,
  },
  {
    id: 'python',
    label: 'Python 3',
    shortLabel: 'Python',
    monacoLanguage: 'python',
    extension: '.py',
    supportsDryRun: false,
  },
];

const LANG_MAP = new Map(SUPPORTED_LANGUAGES.map((l) => [l.id, l]));

export function normalizeLanguage(lang) {
  const key = String(lang || '').toLowerCase().trim();
  return LANG_MAP.has(key) ? key : 'javascript';
}

export function getLanguageMeta(lang) {
  return LANG_MAP.get(normalizeLanguage(lang)) || SUPPORTED_LANGUAGES[0];
}

export function getFileNameForLanguage(problem, lang) {
  const meta = getLanguageMeta(lang);
  if (meta.id === 'java') return 'Solution.java';
  const base = problem?.functionName || problem?.slug || 'solution';
  return `${base}${meta.extension}`;
}

export function getStarterCodeForLanguage(problem, lang) {
  const normalized = normalizeLanguage(lang);
  if (normalized === 'cpp') {
    return buildCppStarterCode(problem);
  }
  if (normalized === 'java') {
    return buildJavaStarterCode(problem);
  }
  if (normalized === 'python') {
    return buildPythonStarterCode(problem);
  }
  return problem?.starterCode || '';
}
