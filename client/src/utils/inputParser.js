/**
 * Typed input parsing, validation, and quick-paste helpers for supported types:
 * int, string, boolean, int[], string[], int[][], tree
 */

import { validateTreeArray } from './treeCodec.js';

export function getDefaultInputText(type) {
  switch (type) {
    case 'int':
      return '0';
    case 'string':
      return '""';
    case 'boolean':
      return 'false';
    case 'int[]':
      return '[1, 2, 3]';
    case 'string[]':
      return '["a", "b"]';
    case 'int[][]':
      return '[[1, 2], [3, 4]]';
    case 'tree':
      return '[1, 2, 3]';
    default:
      return '';
  }
}

/**
 * Formats a JS example value into editable text for a parameter box.
 * Strings with leading/trailing whitespace (e.g. " ") are quoted so the spaces stay visible.
 */
export function formatParamForInput(value, type) {
  if (value === undefined) return getDefaultInputText(type);

  if (type === 'string') {
    const str = String(value);
    if (str === '' || str.trim() !== str) {
      return JSON.stringify(str);
    }
    return str;
  }

  return JSON.stringify(value);
}

/**
 * Parses and validates one parameter's text box against its declared v1 type.
 * Returns { ok: true, value } or { ok: false, error }.
 */
export function parseParamValue(rawText, type, paramName = 'value') {
  const raw = rawText ?? '';
  const trimmed = raw.trim();

  if (type === 'int') {
    if (!trimmed || !/^-?\d+$/.test(trimmed)) {
      return { ok: false, error: `${paramName} must be a whole number` };
    }
    const num = Number(trimmed);
    if (!Number.isSafeInteger(num)) {
      return {
        ok: false,
        error: `${paramName} is outside the safe integer range`,
      };
    }
    return { ok: true, value: num };
  }

  if (type === 'boolean') {
    const lower = trimmed.toLowerCase();
    if (lower === 'true') return { ok: true, value: true };
    if (lower === 'false') return { ok: true, value: false };
    return { ok: false, error: `${paramName} must be true or false` };
  }

  if (type === 'string') {
    // Accept quoted JSON strings (e.g. "hello" or " ") OR plain text (e.g. hello).
    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (typeof parsed === 'string') {
          return { ok: true, value: parsed };
        }
      } catch {
        return {
          ok: false,
          error: `${paramName} has invalid quoted string syntax`,
        };
      }
    }
    return { ok: true, value: raw };
  }

  if (type === 'int[]') {
    if (!trimmed) {
      return {
        ok: false,
        error: `${paramName} must be an array of whole numbers, e.g. [2, 7, 11, 15]`,
      };
    }
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return {
        ok: false,
        error: `${paramName} must be a valid array of whole numbers, e.g. [2, 7, 11, 15]`,
      };
    }
    if (!Array.isArray(parsed)) {
      return {
        ok: false,
        error: `${paramName} must be an array wrapped in [ ]`,
      };
    }
    for (let i = 0; i < parsed.length; i++) {
      const item = parsed[i];
      if (typeof item !== 'number' || !Number.isSafeInteger(item)) {
        return {
          ok: false,
          error: `${paramName}[${i}] must be a whole number`,
        };
      }
    }
    return { ok: true, value: parsed };
  }

  if (type === 'string[]') {
    if (!trimmed) {
      return {
        ok: false,
        error: `${paramName} must be an array of strings, e.g. ["flower", "flow"]`,
      };
    }
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return {
        ok: false,
        error: `${paramName} must be a valid JSON array of strings, e.g. ["a", "b"]`,
      };
    }
    if (!Array.isArray(parsed)) {
      return {
        ok: false,
        error: `${paramName} must be an array wrapped in [ ]`,
      };
    }
    for (let i = 0; i < parsed.length; i++) {
      if (typeof parsed[i] !== 'string') {
        return {
          ok: false,
          error: `${paramName}[${i}] must be a string in double quotes`,
        };
      }
    }
    return { ok: true, value: parsed };
  }

  if (type === 'int[][]') {
    if (!trimmed) {
      return {
        ok: false,
        error: `${paramName} must be a 2D array of whole numbers, e.g. [[1, 2], [3, 4]]`,
      };
    }
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return {
        ok: false,
        error: `${paramName} must be a valid 2D array of whole numbers, e.g. [[1, 2], [3, 4]]`,
      };
    }
    if (!Array.isArray(parsed)) {
      return {
        ok: false,
        error: `${paramName} must be a 2D array wrapped in [[ ]]`,
      };
    }
    for (let r = 0; r < parsed.length; r++) {
      if (!Array.isArray(parsed[r])) {
        return {
          ok: false,
          error: `Row ${r} of ${paramName} must be an array of whole numbers`,
        };
      }
      for (let c = 0; c < parsed[r].length; c++) {
        const cell = parsed[r][c];
        if (typeof cell !== 'number' || !Number.isSafeInteger(cell)) {
          return {
            ok: false,
            error: `${paramName}[${r}][${c}] must be a whole number`,
          };
        }
      }
    }
    return { ok: true, value: parsed };
  }

  if (type === 'tree') {
    if (!trimmed) {
      return {
        ok: false,
        error: `${paramName} must be a level-order array like [1, 2, 3, null, 4] (use [] for an empty tree)`,
      };
    }
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return {
        ok: false,
        error: `${paramName} must be valid JSON level-order array (integers and null), e.g. [1, 2, 3, null, 4]`,
      };
    }
    const treeCheck = validateTreeArray(parsed, paramName);
    if (!treeCheck.ok) {
      return { ok: false, error: treeCheck.error };
    }
    return { ok: true, value: parsed };
  }

  return { ok: false, error: `Unsupported type "${type}"` };
}

/**
 * Splits a pasted assignment string like `nums = [2,7,11,15], target = 9`
 * on top-level commas or newlines while ignoring commas inside [...] or "...".
 */
function splitTopLevelAssignments(line) {
  const parts = [];
  let current = '';
  let bracketDepth = 0;
  let inQuote = null;
  let escaped = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }

    if (ch === '\\' && inQuote) {
      current += ch;
      escaped = true;
      continue;
    }

    if (inQuote) {
      current += ch;
      if (ch === inQuote) inQuote = null;
      continue;
    }

    if (ch === '"' || ch === "'") {
      inQuote = ch;
      current += ch;
      continue;
    }

    if (ch === '[' || ch === '{' || ch === '(') {
      bracketDepth += 1;
      current += ch;
      continue;
    }

    if (ch === ']' || ch === '}' || ch === ')') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      current += ch;
      continue;
    }

    if ((ch === ',' || ch === '\n') && bracketDepth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = '';
      continue;
    }

    current += ch;
  }

  if (current.trim()) parts.push(current.trim());
  return parts;
}

/**
 * Parses a pasted line like `nums = [2,7,11,15], target = 9` and maps values
 * onto the problem's declared parameter boxes.
 */
export function parsePastedLine(line, params = []) {
  const trimmed = (line || '').trim();
  if (!trimmed) {
    return { matched: {}, unmatchedKeys: [], error: 'Paste a line like: nums = [2,7,11,15], target = 9' };
  }

  const segments = splitTopLevelAssignments(trimmed);
  const matched = {};
  const unmatchedKeys = [];

  for (const segment of segments) {
    const eqIndex = segment.indexOf('=');
    if (eqIndex === -1) {
      return {
        matched: {},
        unmatchedKeys: [],
        error: `Could not read "${segment}". Use format: name = value`,
      };
    }

    const rawKey = segment.slice(0, eqIndex).trim();
    const rawValue = segment.slice(eqIndex + 1).trim();

    const targetParam =
      params.find((p) => p.name === rawKey) ||
      params.find((p) => p.name.toLowerCase() === rawKey.toLowerCase());

    if (!targetParam) {
      unmatchedKeys.push(rawKey);
      continue;
    }

    matched[targetParam.name] = rawValue;
  }

  if (Object.keys(matched).length === 0) {
    const expectedNames = params.map((p) => p.name).join(', ');
    return {
      matched: {},
      unmatchedKeys,
      error: `No matching parameters found. Expected: ${expectedNames}`,
    };
  }

  return { matched, unmatchedKeys, error: null };
}

/**
 * Fallback parser for Phase 1 user problems that do not declare typed params yet.
 * Accepts blank (no args), a JSON array of args (e.g. [2, 7]), or a single JSON value.
 */
export function parseFreeformArgs(rawText) {
  const trimmed = (rawText || '').trim();
  if (!trimmed) {
    return { ok: true, args: [] };
  }

  try {
    const parsed = JSON.parse(trimmed);
    return {
      ok: true,
      args: Array.isArray(parsed) ? parsed : [parsed],
    };
  } catch {
    return {
      ok: false,
      error:
        'Enter a valid JSON array of arguments (e.g. [[2, 7, 11], 9]), a single JSON value, or leave blank.',
    };
  }
}
