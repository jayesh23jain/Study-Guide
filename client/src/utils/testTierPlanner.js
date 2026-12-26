/**
 * Constraint-driven tiered test planner, deterministic PRNG, input synthesizer,
 * size formatter, and safe truncated display helper.
 *
 * Allows 1D arrays/strings up to 1,000,000 elements/chars so limits like 100,000
 * or 700,000 run at their exact constraint size. Any browser-safety cap is
 * recorded visibly in `warnings` — never silently skipped or lowered.
 */

import {
  inferConstraintBounds,
  validateInputAgainstConstraints,
} from './constraintValidator.js';

export const MAX_1D_BROWSER_CAP = 1_000_000;
export const MAX_2D_CELLS_CAP = 1_000_000;
export const MAX_2D_SIDE_CAP = 1000;

const COLLECTION_TYPES = new Set(['int[]', 'string[]', 'string', 'int[][]']);

// Deterministic Mulberry32 PRNG shared between verification and Submit replay.
// Callable directly as rng() -> [0, 1), and also exposes helper methods
// (rng.int, rng.float, rng.bool, rng.pick, rng.next, rng.string) so AI-written
// inputGenerators using either style run reliably in the Web Worker.
export function createRng(seed = 20260226) {
  let state = seed >>> 0;
  function rng() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  rng.next = rng;
  rng.int = (min = 0, max = 100) => {
    const lo = Math.ceil(Number(min));
    const hi = Math.floor(Number(max));
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) {
      return Number.isFinite(lo) ? lo : 0;
    }
    return lo + Math.floor(rng() * (hi - lo + 1));
  };
  rng.float = (min = 0, max = 1) => {
    const lo = Number(min);
    const hi = Number(max);
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) {
      return Number.isFinite(lo) ? lo : 0;
    }
    return lo + rng() * (hi - lo);
  };
  rng.bool = (probability = 0.5) => rng() < probability;
  rng.pick = (arr) => {
    if (!Array.isArray(arr) || arr.length === 0) return undefined;
    return arr[Math.floor(rng() * arr.length)];
  };
  rng.string = (length = 5, charset = 'abcdefghijklmnopqrstuvwxyz') => {
    const len = Math.max(0, Math.floor(Number(length) || 0));
    const chars = String(charset || 'abcdefghijklmnopqrstuvwxyz');
    if (chars.length === 0 || len === 0) return '';
    let out = '';
    for (let i = 0; i < len; i++) {
      out += chars[Math.floor(rng() * chars.length)];
    }
    return out;
  };

  return rng;
}

function randomInt(rng, min, max) {
  if (max <= min) return min;
  const span = max - min + 1;
  return min + Math.floor(rng() * span);
}

/**
 * Collects merged min/max/minLength/maxLength bounds per parameter from constraints.
 */
export function extractParamBounds(params = [], constraints = []) {
  const byParam = {};

  for (const p of params) {
    byParam[p.name] = {
      type: p.type,
      min: null,
      max: null,
      minLength: null,
      maxLength: null,
    };
  }

  for (const raw of constraints || []) {
    const c = inferConstraintBounds(raw);
    if (!c.param || !byParam[c.param]) continue;
    const entry = byParam[c.param];

    if (typeof c.min === 'number') {
      entry.min = entry.min === null ? c.min : Math.max(entry.min, c.min);
    }
    if (typeof c.max === 'number') {
      entry.max = entry.max === null ? c.max : Math.min(entry.max, c.max);
    }
    if (typeof c.minLength === 'number') {
      entry.minLength =
        entry.minLength === null
          ? c.minLength
          : Math.max(entry.minLength, c.minLength);
    }
    if (typeof c.maxLength === 'number') {
      entry.maxLength =
        entry.maxLength === null
          ? c.maxLength
          : Math.min(entry.maxLength, c.maxLength);
    }
  }

  return byParam;
}

/**
 * Builds the full tiered test plan covering:
 * - min-length (stored small)
 * - all-min values & all-max values (small stored + large seed)
 * - medium random, large random, max-length (seed-only, regenerated in Web Worker)
 *
 * Uses EXACT constraint maxLength (e.g. 100,000 or 700,000) up to 1,000,000.
 * Records an explicit warning whenever anything is capped.
 */
export function buildTierPlan(params = [], constraints = []) {
  const boundsMap = extractParamBounds(params, constraints);
  const warnings = [];

  const primaryCollection = params.find((p) => COLLECTION_TYPES.has(p.type));
  const smallEdgeSpecs = [];
  const largeSeedSpecs = [];

  if (primaryCollection) {
    const b = boundsMap[primaryCollection.name];
    const is2D = primaryCollection.type === 'int[][]';
    const hardCap = is2D ? MAX_2D_SIDE_CAP : MAX_1D_BROWSER_CAP;

    const minLen = b.minLength !== null ? Math.max(0, b.minLength) : 1;
    const rawMaxLen =
      b.maxLength !== null ? Math.max(minLen, b.maxLength) : is2D ? 50 : 10000;

    let effectiveMaxLen = rawMaxLen;
    let cappedFrom = null;
    if (rawMaxLen > hardCap) {
      effectiveMaxLen = hardCap;
      cappedFrom = rawMaxLen;
      warnings.push(
        `Max length for "${primaryCollection.name}" capped at ${hardCap.toLocaleString('en-US')} (constraint specified ${rawMaxLen.toLocaleString('en-US')}).`
      );
    }

    const smallEdgeLen = Math.min(
      effectiveMaxLen,
      Math.max(minLen, is2D ? 4 : 8)
    );

    // Small edge cases (verified with brute force & saved in MongoDB)
    smallEdgeSpecs.push({
      label: 'Min length',
      tier: 'min-length',
      seed: 10111,
      sizeHint: minLen,
      valueMode: 'random',
    });
    smallEdgeSpecs.push({
      label: 'All min values',
      tier: 'all-min',
      seed: 20222,
      sizeHint: smallEdgeLen,
      valueMode: 'all-min',
    });
    smallEdgeSpecs.push({
      label: 'All max values',
      tier: 'all-max',
      seed: 30333,
      sizeHint: smallEdgeLen,
      valueMode: 'all-max',
    });

    // Proportional medium, large, and exact max-length seed tests (reference only)
    const mediumLen =
      effectiveMaxLen <= 20
        ? Math.max(minLen, Math.ceil((minLen + effectiveMaxLen) / 2))
        : is2D
          ? Math.min(effectiveMaxLen, Math.max(minLen, Math.round(effectiveMaxLen * 0.25)))
          : Math.min(
              effectiveMaxLen,
              Math.max(minLen, Math.min(2000, Math.max(50, Math.round(effectiveMaxLen * 0.02))))
            );

    const largeLen =
      effectiveMaxLen <= 20
        ? effectiveMaxLen
        : Math.min(
            effectiveMaxLen,
            Math.max(mediumLen, Math.round(effectiveMaxLen * 0.35))
          );

    if (mediumLen > smallEdgeLen && mediumLen < effectiveMaxLen) {
      largeSeedSpecs.push({
        label: 'Medium random',
        tier: 'medium',
        seed: 40444,
        sizeHint: mediumLen,
        valueMode: 'random',
        cappedFrom: null,
      });
    }

    if (largeLen > mediumLen && largeLen < effectiveMaxLen) {
      largeSeedSpecs.push({
        label: 'Large random',
        tier: 'large',
        seed: 50555,
        sizeHint: largeLen,
        valueMode: 'random',
        cappedFrom: null,
      });
    }

    if (effectiveMaxLen > smallEdgeLen) {
      largeSeedSpecs.push({
        label: cappedFrom ? 'Max length (capped)' : 'Max length',
        tier: 'max-length',
        seed: 60666,
        sizeHint: effectiveMaxLen,
        valueMode: 'random',
        cappedFrom,
      });

      const scaleExtremeLen = Math.min(effectiveMaxLen, Math.max(mediumLen, largeLen));
      largeSeedSpecs.push({
        label: 'All min values (large)',
        tier: 'all-min',
        seed: 70777,
        sizeHint: scaleExtremeLen,
        valueMode: 'all-min',
        cappedFrom: null,
      });
      largeSeedSpecs.push({
        label: 'All max values (large)',
        tier: 'all-max',
        seed: 80888,
        sizeHint: scaleExtremeLen,
        valueMode: 'all-max',
        cappedFrom: null,
      });
    }
  } else {
    // Scalar-only problems (int / boolean): cover min, max, small, medium, large
    smallEdgeSpecs.push({
      label: 'All min values',
      tier: 'all-min',
      seed: 20222,
      sizeHint: 1,
      valueMode: 'all-min',
    });
    smallEdgeSpecs.push({
      label: 'All max values',
      tier: 'all-max',
      seed: 30333,
      sizeHint: 1,
      valueMode: 'all-max',
    });
    largeSeedSpecs.push({
      label: 'Medium random',
      tier: 'medium',
      seed: 40444,
      sizeHint: 1,
      valueMode: 'random',
      cappedFrom: null,
    });
    largeSeedSpecs.push({
      label: 'Large random',
      tier: 'large',
      seed: 50555,
      sizeHint: 1,
      valueMode: 'random',
      cappedFrom: null,
    });
  }

  return { smallEdgeSpecs, largeSeedSpecs, warnings };
}

/**
 * Deterministic constraint-aware synthesizer used when an inputGenerator ignores
 * `options` (for example on already-saved problems upgraded without new AI calls).
 */
export function synthesizeConstrainedInput(
  rng,
  params = [],
  constraints = [],
  options = {}
) {
  const boundsMap = extractParamBounds(params, constraints);
  const { targetLength, valueMode = 'random', tier = 'small' } = options;
  const result = {};

  const pickInt = (b) => {
    const min = b.min !== null ? b.min : -1000;
    const max = b.max !== null ? b.max : 1000;
    if (valueMode === 'all-min') return min;
    if (valueMode === 'all-max') return max;
    if (tier === 'small') {
      const sMin = Math.max(min, -50);
      const sMax = Math.min(max, 50);
      return randomInt(rng, sMin <= sMax ? sMin : min, sMin <= sMax ? sMax : max);
    }
    return randomInt(rng, min, max);
  };

  const clampLen = (b, fallback) => {
    const minLen = b.minLength !== null ? Math.max(0, b.minLength) : 1;
    const maxLen =
      b.maxLength !== null
        ? Math.min(MAX_1D_BROWSER_CAP, Math.max(minLen, b.maxLength))
        : MAX_1D_BROWSER_CAP;
    const desired = typeof targetLength === 'number' ? targetLength : fallback;
    return Math.max(minLen, Math.min(maxLen, desired));
  };

  const alphabet = 'abcdefghijklmnopqrstuvwxyz';

  for (const param of params) {
    const b = boundsMap[param.name];

    if (param.type === 'int') {
      result[param.name] = pickInt(b);
    } else if (param.type === 'boolean') {
      result[param.name] =
        valueMode === 'all-min'
          ? false
          : valueMode === 'all-max'
            ? true
            : rng() < 0.5;
    } else if (param.type === 'string') {
      const len = clampLen(b, 8);
      if (valueMode === 'all-min') {
        result[param.name] = 'a'.repeat(len);
      } else if (valueMode === 'all-max') {
        result[param.name] = 'z'.repeat(len);
      } else {
        const chars = new Array(len);
        for (let i = 0; i < len; i++) {
          chars[i] = alphabet[Math.floor(rng() * alphabet.length)];
        }
        result[param.name] = chars.join('');
      }
    } else if (param.type === 'int[]') {
      const len = clampLen(b, 8);
      const arr = new Array(len);
      for (let i = 0; i < len; i++) {
        arr[i] = pickInt(b);
      }
      result[param.name] = arr;
    } else if (param.type === 'string[]') {
      const len = clampLen(b, 6);
      const arr = new Array(len);
      for (let i = 0; i < len; i++) {
        if (valueMode === 'all-min') arr[i] = 'a';
        else if (valueMode === 'all-max') arr[i] = 'zzzz';
        else {
          const wLen = 1 + Math.floor(rng() * 5);
          let word = '';
          for (let j = 0; j < wLen; j++) {
            word += alphabet[Math.floor(rng() * alphabet.length)];
          }
          arr[i] = word;
        }
      }
      result[param.name] = arr;
    } else if (param.type === 'int[][]') {
      const sideCap = Math.min(MAX_2D_SIDE_CAP, clampLen(b, 4));
      const rows = sideCap;
      const cols = Math.max(1, Math.min(sideCap, Math.floor(MAX_2D_CELLS_CAP / Math.max(1, rows))));
      const grid = new Array(rows);
      for (let r = 0; r < rows; r++) {
        const row = new Array(cols);
        for (let c = 0; c < cols; c++) {
          row[c] = pickInt(b);
        }
        grid[r] = row;
      }
      result[param.name] = grid;
    }
  }

  return result;
}

function matchesTargetTier(inputObj, params, options) {
  const primary = params.find((p) => COLLECTION_TYPES.has(p.type));
  if (!primary || typeof options.targetLength !== 'number') return true;
  const val = inputObj?.[primary.name];
  if (!val || typeof val.length !== 'number') return false;

  if (options.tier === 'min-length' || options.tier === 'max-length') {
    return val.length === options.targetLength;
  }
  // For medium/large allow reasonable tolerance around targetLength
  const minAccepted = Math.max(1, Math.floor(options.targetLength * 0.5));
  return val.length >= minAccepted;
}

/**
 * Generates one deterministic, strictly constraint-valid input for a tier.
 * Prefers the problem's AI `inputGeneratorFn(rng, options)` when it respects
 * the requested tier/size and constraints; otherwise falls back to
 * `synthesizeConstrainedInput` so already-saved problems upgrade without AI.
 */
export function generateTierInput({
  seed,
  params = [],
  constraints = [],
  inputGeneratorFn = null,
  options = {},
}) {
  if (typeof inputGeneratorFn === 'function') {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const rng = createRng(seed + attempt * 997);
        const candidate = inputGeneratorFn(rng, options);
        const check = validateInputAgainstConstraints(
          candidate,
          params,
          constraints
        );
        if (check.ok && matchesTargetTier(candidate, params, options)) {
          return { ok: true, input: candidate, via: 'generator' };
        }
      } catch {
        // Fall through to synthesizer if custom generator fails on options
        break;
      }
    }
  }

  const synthRng = createRng(seed);
  const synthesized = synthesizeConstrainedInput(
    synthRng,
    params,
    constraints,
    options
  );
  const check = validateInputAgainstConstraints(synthesized, params, constraints);
  if (!check.ok) {
    return { ok: false, error: check.error };
  }

  return { ok: true, input: synthesized, via: 'synthesizer' };
}

/**
 * Produces a concise human-readable size summary shown on every Submit test case.
 */
export function describeInputSize(inputObj, params = []) {
  if (!inputObj || typeof inputObj !== 'object') return '';
  const parts = [];

  for (const p of params) {
    const val = inputObj[p.name];
    if (val === undefined) continue;

    if (p.type === 'int[]' || p.type === 'string[]') {
      parts.push(`${p.name}: ${val.length.toLocaleString('en-US')} items`);
    } else if (p.type === 'string') {
      parts.push(`${p.name}: ${val.length.toLocaleString('en-US')} chars`);
    } else if (p.type === 'int[][]') {
      const rows = val.length;
      const cols = rows > 0 && Array.isArray(val[0]) ? val[0].length : 0;
      parts.push(`${p.name}: ${rows.toLocaleString('en-US')}x${cols.toLocaleString('en-US')}`);
    } else if (p.type === 'int') {
      parts.push(`${p.name} = ${val.toLocaleString('en-US')}`);
    } else if (p.type === 'boolean') {
      parts.push(`${p.name} = ${String(val)}`);
    }
  }

  return parts.join(', ');
}

/**
 * Safely formats inputs for UI display without freezing the DOM on 100k–1M items.
 */
export function formatTruncatedInput(inputObj, params = []) {
  if (!inputObj || typeof inputObj !== 'object') return '';
  const parts = [];

  for (const p of params) {
    const val = inputObj[p.name];
    if (val === undefined) continue;

    if (p.type === 'int[]' || p.type === 'string[]') {
      if (val.length <= 12) {
        parts.push(`${p.name} = ${JSON.stringify(val)}`);
      } else {
        const head = val.slice(0, 6).map((v) => JSON.stringify(v)).join(', ');
        const tail = val.slice(-2).map((v) => JSON.stringify(v)).join(', ');
        parts.push(
          `${p.name} = [${head}, ..., ${tail}] (${val.length.toLocaleString('en-US')} items)`
        );
      }
    } else if (p.type === 'string') {
      if (val.length <= 60) {
        parts.push(`${p.name} = ${JSON.stringify(val)}`);
      } else {
        parts.push(
          `${p.name} = "${val.slice(0, 40)}..." (${val.length.toLocaleString('en-US')} chars)`
        );
      }
    } else if (p.type === 'int[][]') {
      if (val.length <= 4 && (!val[0] || val[0].length <= 6)) {
        parts.push(`${p.name} = ${JSON.stringify(val)}`);
      } else {
        const rows = val.length;
        const cols = rows > 0 ? val[0].length : 0;
        parts.push(`${p.name} = [${rows}x${cols} matrix]`);
      }
    } else {
      parts.push(`${p.name} = ${JSON.stringify(val)}`);
    }
  }

  return parts.join(', ');
}
