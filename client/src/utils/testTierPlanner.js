/**
 * Constraint-driven tiered test planner, deterministic PRNG, input synthesizer,
 * size formatter, and safe truncated display helper.
 *
 * Allows 1D arrays/strings up to 1,000,000 elements/chars so limits like 100,000
 * or 700,000 run at their exact constraint size. Any browser-safety cap is
 * recorded visibly in `warnings` — never silently skipped or lowered.
 */

import {
  detectScalarInTreeLinks,
  inferConstraintBounds,
  requiresUniqueValues,
  validateInputAgainstConstraints,
} from './constraintValidator.js';
import { computeTreeHeight, countTreeNodes } from './treeCodec.js';

export const MAX_1D_BROWSER_CAP = 1_000_000;
export const MAX_2D_CELLS_CAP = 1_000_000;
export const MAX_2D_SIDE_CAP = 1000;
export const MAX_TREE_BROWSER_CAP = 200_000;
export const MAX_TREE_SKEWED_DEPTH = 2000;

const COLLECTION_TYPES = new Set([
  'int[]',
  'string[]',
  'string',
  'int[][]',
  'tree',
]);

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
    let targetName = c.param;
    if (!targetName || !byParam[targetName]) {
      // Fallback: attach unnamed tree node/value constraints to the first tree param
      const firstTree = params.find((p) => p.type === 'tree');
      if (
        firstTree &&
        /(?:node|tree)/i.test(String(raw?.description || ''))
      ) {
        targetName = firstTree.name;
      } else {
        continue;
      }
    }
    const entry = byParam[targetName];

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
 * Generates an array of `count` integers within [min, max].
 * When `uniqueValues` is true, guarantees all values are strictly distinct.
 */
function pickNodeValues(rng, count, min, max, { valueMode = 'random', tier = 'small', uniqueValues = false } = {}) {
  if (count <= 0) return [];
  const lo = min !== null ? min : -1000;
  const hi = max !== null ? max : 1000;

  if (!uniqueValues) {
    const vals = new Array(count);
    for (let i = 0; i < count; i++) {
      if (valueMode === 'all-min') {
        vals[i] = lo;
      } else if (valueMode === 'all-max') {
        vals[i] = hi;
      } else if (tier === 'small') {
        const sMin = Math.max(lo, -50);
        const sMax = Math.min(hi, 50);
        vals[i] = randomInt(rng, sMin <= sMax ? sMin : lo, sMin <= sMax ? sMax : hi);
      } else {
        vals[i] = randomInt(rng, lo, hi);
      }
    }
    return vals;
  }

  const available = hi - lo + 1;
  if (available < count) {
    throw new Error(
      `Cannot pick ${count} unique values in range [${lo}, ${hi}]`
    );
  }

  if (valueMode === 'all-min') {
    const vals = new Array(count);
    for (let i = 0; i < count; i++) vals[i] = lo + i;
    return vals;
  }
  if (valueMode === 'all-max') {
    const vals = new Array(count);
    const start = hi - count + 1;
    for (let i = 0; i < count; i++) vals[i] = start + i;
    return vals;
  }

  // Tight range: partial Fisher-Yates shuffle over [lo..hi]
  if (available <= count * 4 && available <= 250_000) {
    const pool = new Array(available);
    for (let i = 0; i < available; i++) pool[i] = lo + i;
    const vals = new Array(count);
    for (let i = 0; i < count; i++) {
      const j = i + Math.floor(rng() * (available - i));
      const tmp = pool[i];
      pool[i] = pool[j];
      pool[j] = tmp;
      vals[i] = pool[i];
    }
    return vals;
  }

  // Wide range: hash set sampling in O(count)
  const sLo =
    tier === 'small' && Math.min(hi, 100) - Math.max(lo, -100) + 1 >= count * 2
      ? Math.max(lo, -100)
      : lo;
  const sHi =
    tier === 'small' && Math.min(hi, 100) - Math.max(lo, -100) + 1 >= count * 2
      ? Math.min(hi, 100)
      : hi;

  const used = new Set();
  const vals = new Array(count);
  let idx = 0;
  let guard = 0;
  const maxGuard = count * 10 + 100;
  while (idx < count && guard < maxGuard) {
    guard += 1;
    const candidate = randomInt(rng, sLo, sHi);
    if (!used.has(candidate)) {
      used.add(candidate);
      vals[idx++] = candidate;
    }
  }
  // Linear fallback if random probing ever got unlucky
  let fallback = lo;
  while (idx < count && fallback <= hi) {
    if (!used.has(fallback)) {
      used.add(fallback);
      vals[idx++] = fallback;
    }
    fallback += 1;
  }
  return vals;
}

/**
 * Builds a compressed BFS level-order array for a binary tree of exact `nodeCount`
 * nodes in the requested shape: empty, single, balanced, left-skewed, right-skewed,
 * or sparse random.
 */
export function buildTreeLevelOrder(
  rng,
  nodeCount,
  shape = 'balanced',
  bounds = {},
  options = {}
) {
  const n = Math.max(0, Math.trunc(Number(nodeCount) || 0));
  if (n === 0 || shape === 'empty') return [];

  const vals = pickNodeValues(rng, n, bounds.min ?? null, bounds.max ?? null, {
    valueMode: options.valueMode || 'random',
    tier: options.tier || 'small',
    uniqueValues: Boolean(options.uniqueValues),
  });

  if (n === 1 || shape === 'single') {
    return [vals[0]];
  }

  if (shape === 'balanced') {
    // A complete/balanced binary tree in compressed BFS has zero nulls!
    return vals;
  }

  if (shape === 'left-skewed') {
    const out = new Array(2 * n - 1);
    out[0] = vals[0];
    for (let i = 1; i < n; i++) {
      out[2 * i - 1] = vals[i];
      out[2 * i] = null;
    }
    while (out.length > 0 && out[out.length - 1] === null) out.pop();
    return out;
  }

  if (shape === 'right-skewed') {
    const out = new Array(2 * n - 1);
    out[0] = vals[0];
    for (let i = 1; i < n; i++) {
      out[2 * i - 1] = null;
      out[2 * i] = vals[i];
    }
    return out;
  }

  // Sparse random binary tree with exact `n` non-null nodes
  const out = [vals[0]];
  let placed = 1;
  let activeParents = 1;
  let nextValIdx = 1;

  while (placed < n && activeParents > 0) {
    activeParents -= 1;
    const remaining = n - placed;

    // Decide left and right presence while ensuring the frontier never dies early
    let hasLeft = rng() < 0.72;
    let hasRight = remaining > 1 && rng() < 0.72;
    if (!hasLeft && !hasRight && activeParents === 0) {
      if (rng() < 0.5) hasLeft = true;
      else hasRight = true;
    }

    if (hasLeft && placed < n) {
      out.push(vals[nextValIdx++]);
      placed += 1;
      activeParents += 1;
    } else {
      out.push(null);
    }

    if (hasRight && placed < n) {
      out.push(vals[nextValIdx++]);
      placed += 1;
      activeParents += 1;
    } else if (placed < n) {
      out.push(null);
    }
  }

  while (out.length > 0 && out[out.length - 1] === null) out.pop();
  return out;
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
export function buildTierPlan(params = [], constraints = [], options = {}) {
  const boundsMap = extractParamBounds(params, constraints);
  const warnings = [];
  const uniqueValues = requiresUniqueValues(
    constraints,
    options.statement || ''
  );

  const primaryCollection = params.find((p) => COLLECTION_TYPES.has(p.type));
  const smallEdgeSpecs = [];
  const largeSeedSpecs = [];

  if (primaryCollection && primaryCollection.type === 'tree') {
    const b = boundsMap[primaryCollection.name];
    const minLen = b.minLength !== null ? Math.max(0, b.minLength) : 0;
    const rawMaxLen =
      b.maxLength !== null ? Math.max(minLen, b.maxLength) : 10000;

    let effectiveMaxLen = rawMaxLen;
    let cappedFrom = null;
    if (rawMaxLen > MAX_TREE_BROWSER_CAP) {
      effectiveMaxLen = MAX_TREE_BROWSER_CAP;
      cappedFrom = rawMaxLen;
      warnings.push(
        `Max nodes for "${primaryCollection.name}" capped at ${MAX_TREE_BROWSER_CAP.toLocaleString('en-US')} (constraint specified ${rawMaxLen.toLocaleString('en-US')}).`
      );
    }

    const smallBalancedLen = Math.min(effectiveMaxLen, Math.max(minLen, 7));
    const smallSkewLen = Math.min(effectiveMaxLen, Math.max(minLen, 6));

    // Small edge cases: empty (when allowed), single node, balanced, left/right skewed, min/max values
    if (minLen === 0) {
      smallEdgeSpecs.push({
        label: 'Empty tree',
        tier: 'min-length',
        seed: 10111,
        sizeHint: 0,
        valueMode: 'random',
        treeShape: 'empty',
        uniqueValues,
      });
    }

    if (effectiveMaxLen >= 1 && minLen <= 1) {
      smallEdgeSpecs.push({
        label: 'Single node',
        tier: 'min-length',
        seed: 10222,
        sizeHint: 1,
        valueMode: 'random',
        treeShape: 'single',
        uniqueValues,
      });
    } else if (minLen > 1) {
      smallEdgeSpecs.push({
        label: 'Min nodes',
        tier: 'min-length',
        seed: 10111,
        sizeHint: minLen,
        valueMode: 'random',
        treeShape: 'balanced',
        uniqueValues,
      });
    }

    if (smallBalancedLen >= 2) {
      smallEdgeSpecs.push({
        label: 'Balanced tree (small)',
        tier: 'small',
        seed: 10333,
        sizeHint: smallBalancedLen,
        valueMode: 'random',
        treeShape: 'balanced',
        uniqueValues,
      });
    }
    if (smallSkewLen >= 2) {
      smallEdgeSpecs.push({
        label: 'Left-skewed tree',
        tier: 'small',
        seed: 10444,
        sizeHint: smallSkewLen,
        valueMode: 'random',
        treeShape: 'left-skewed',
        uniqueValues,
      });
      smallEdgeSpecs.push({
        label: 'Right-skewed tree',
        tier: 'small',
        seed: 10555,
        sizeHint: smallSkewLen,
        valueMode: 'random',
        treeShape: 'right-skewed',
        uniqueValues,
      });
    }

    if (smallBalancedLen >= 1) {
      smallEdgeSpecs.push({
        label: 'All min values',
        tier: 'all-min',
        seed: 20222,
        sizeHint: smallBalancedLen,
        valueMode: 'all-min',
        treeShape: 'balanced',
        uniqueValues,
      });
      smallEdgeSpecs.push({
        label: 'All max values',
        tier: 'all-max',
        seed: 30333,
        sizeHint: smallBalancedLen,
        valueMode: 'all-max',
        treeShape: 'balanced',
        uniqueValues,
      });
    }

    // Large seed tiers: medium balanced, large balanced, exact max nodes, plus large skewed trees
    const mediumLen =
      effectiveMaxLen <= 20
        ? Math.max(minLen, Math.ceil((minLen + effectiveMaxLen) / 2))
        : Math.min(
            effectiveMaxLen,
            Math.max(minLen, Math.min(1000, Math.max(31, Math.round(effectiveMaxLen * 0.05))))
          );
    const largeLen =
      effectiveMaxLen <= 20
        ? effectiveMaxLen
        : Math.min(
            effectiveMaxLen,
            Math.max(mediumLen, Math.round(effectiveMaxLen * 0.35))
          );

    if (mediumLen > smallBalancedLen && mediumLen < effectiveMaxLen) {
      largeSeedSpecs.push({
        label: 'Medium balanced tree',
        tier: 'medium',
        seed: 40444,
        sizeHint: mediumLen,
        valueMode: 'random',
        treeShape: 'balanced',
        uniqueValues,
        cappedFrom: null,
      });
    }

    if (largeLen > mediumLen && largeLen < effectiveMaxLen) {
      largeSeedSpecs.push({
        label: 'Large balanced tree',
        tier: 'large',
        seed: 50555,
        sizeHint: largeLen,
        valueMode: 'random',
        treeShape: 'balanced',
        uniqueValues,
        cappedFrom: null,
      });
    }

    if (effectiveMaxLen > smallBalancedLen) {
      largeSeedSpecs.push({
        label: cappedFrom ? 'Max nodes balanced (capped)' : 'Max nodes balanced',
        tier: 'max-length',
        seed: 60666,
        sizeHint: effectiveMaxLen,
        valueMode: 'random',
        treeShape: 'balanced',
        uniqueValues,
        cappedFrom,
      });

      const skewTarget = Math.min(effectiveMaxLen, MAX_TREE_SKEWED_DEPTH);
      if (skewTarget > smallSkewLen) {
        const skewCapped = effectiveMaxLen > MAX_TREE_SKEWED_DEPTH ? effectiveMaxLen : null;
        if (skewCapped) {
          warnings.push(
            `Skewed tree stress tests capped at ${MAX_TREE_SKEWED_DEPTH.toLocaleString('en-US')} nodes (to stay within JS call stack depth; balanced tests still run at ${effectiveMaxLen.toLocaleString('en-US')}).`
          );
        }
        largeSeedSpecs.push({
          label: 'Large left-skewed tree',
          tier: 'large',
          seed: 70777,
          sizeHint: skewTarget,
          valueMode: 'random',
          treeShape: 'left-skewed',
          uniqueValues,
          cappedFrom: skewCapped,
        });
        largeSeedSpecs.push({
          label: 'Large right-skewed tree',
          tier: 'large',
          seed: 80888,
          sizeHint: skewTarget,
          valueMode: 'random',
          treeShape: 'right-skewed',
          uniqueValues,
          cappedFrom: skewCapped,
        });
      }
    }
  } else if (primaryCollection) {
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
  const {
    targetLength,
    valueMode = 'random',
    tier = 'small',
    treeShape = '',
    statement = '',
  } = options;
  const uniqueValues =
    typeof options.uniqueValues === 'boolean'
      ? options.uniqueValues
      : requiresUniqueValues(constraints, statement);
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

  const clampLen = (b, fallback, hardCap = MAX_1D_BROWSER_CAP) => {
    const minLen = b.minLength !== null ? Math.max(0, b.minLength) : 1;
    const maxLen =
      b.maxLength !== null
        ? Math.min(hardCap, Math.max(minLen, b.maxLength))
        : hardCap;
    const desired = typeof targetLength === 'number' ? targetLength : fallback;
    return Math.max(minLen, Math.min(maxLen, desired));
  };

  const alphabet = 'abcdefghijklmnopqrstuvwxyz';

  // Generate tree parameters first so cross-parameter links (e.g. scalar B exists in tree A)
  // can pick valid values directly from the generated tree's non-null nodes.
  for (const param of params) {
    if (param.type !== 'tree') continue;
    const b = boundsMap[param.name];
    const minNodes = b.minLength !== null ? Math.max(0, b.minLength) : 0;
    const maxNodes =
      b.maxLength !== null
        ? Math.min(MAX_TREE_BROWSER_CAP, Math.max(minNodes, b.maxLength))
        : MAX_TREE_BROWSER_CAP;
    const desired =
      typeof targetLength === 'number' ? targetLength : Math.max(minNodes, 7);
    const nodeCount = Math.max(minNodes, Math.min(maxNodes, desired));
    const shape =
      treeShape ||
      (nodeCount === 0
        ? 'empty'
        : nodeCount === 1
          ? 'single'
          : tier === 'small'
            ? 'random'
            : 'balanced');

    result[param.name] = buildTreeLevelOrder(rng, nodeCount, shape, b, {
      valueMode,
      tier,
      uniqueValues,
    });
  }

  for (const param of params) {
    if (param.type === 'tree') continue;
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

  // Enforce cross-parameter links (e.g. B must be a value present in tree A)
  const links = Array.isArray(options.links)
    ? options.links
    : detectScalarInTreeLinks(params, constraints, statement);
  const pickedPerTree = new Map();

  for (const link of links) {
    const treeArr = result[link.treeParam];
    if (!Array.isArray(treeArr) || treeArr.length === 0) continue;
    const b = boundsMap[link.scalarParam] || {};
    const validNodes = [];
    for (let i = 0; i < treeArr.length; i++) {
      const v = treeArr[i];
      if (v === null || v === undefined) continue;
      if (b.min !== null && b.min !== undefined && v < b.min) continue;
      if (b.max !== null && b.max !== undefined && v > b.max) continue;
      validNodes.push(v);
    }
    if (validNodes.length === 0) continue;

    if (!pickedPerTree.has(link.treeParam)) {
      pickedPerTree.set(link.treeParam, new Set());
    }
    const usedSet = pickedPerTree.get(link.treeParam);
    const unused = validNodes.filter((v) => !usedSet.has(v));
    const pool = unused.length > 0 ? unused : validNodes;

    let chosen;
    if (valueMode === 'all-min') {
      chosen = pool.reduce((a, c) => (c < a ? c : a), pool[0]);
    } else if (valueMode === 'all-max') {
      chosen = pool.reduce((a, c) => (c > a ? c : a), pool[0]);
    } else {
      chosen = pool[Math.floor(rng() * pool.length)];
    }
    usedSet.add(chosen);
    result[link.scalarParam] = chosen;
  }

  return result;
}

function matchesTargetTier(inputObj, params, options) {
  const primary = params.find((p) => COLLECTION_TYPES.has(p.type));
  if (!primary || typeof options.targetLength !== 'number') return true;
  const val = inputObj?.[primary.name];
  if (!val || typeof val.length !== 'number') return false;

  const actualSize = primary.type === 'tree' ? countTreeNodes(val) : val.length;

  if (options.tier === 'min-length' || options.tier === 'max-length') {
    return actualSize === options.targetLength;
  }
  if (primary.type === 'tree' && options.treeShape === 'left-skewed') {
    // Skewed tree height must match node count closely
    if (actualSize >= 3 && computeTreeHeight(val) < Math.ceil(actualSize * 0.8)) {
      return false;
    }
  }
  if (primary.type === 'tree' && options.treeShape === 'right-skewed') {
    if (actualSize >= 3 && computeTreeHeight(val) < Math.ceil(actualSize * 0.8)) {
      return false;
    }
  }
  // For medium/large allow reasonable tolerance around targetLength
  const minAccepted = Math.max(1, Math.floor(options.targetLength * 0.5));
  return actualSize >= minAccepted;
}

/**
 * Generates one deterministic, strictly constraint-valid input for a tier.
 * Prefers the problem's AI `inputGeneratorFn(rng, options)` when it respects
 * the requested tier/size, constraints, uniqueness, and cross-param links;
 * otherwise falls back to `synthesizeConstrainedInput`.
 */
export function generateTierInput({
  seed,
  params = [],
  constraints = [],
  inputGeneratorFn = null,
  options = {},
}) {
  const validateOpts = {
    uniqueValues: options.uniqueValues,
    statement: options.statement || '',
    links: options.links,
  };

  if (typeof inputGeneratorFn === 'function') {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const rng = createRng(seed + attempt * 997);
        const candidate = inputGeneratorFn(rng, options);
        const check = validateInputAgainstConstraints(
          candidate,
          params,
          constraints,
          validateOpts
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

  try {
    const synthRng = createRng(seed);
    const synthesized = synthesizeConstrainedInput(
      synthRng,
      params,
      constraints,
      options
    );
    const check = validateInputAgainstConstraints(
      synthesized,
      params,
      constraints,
      validateOpts
    );
    if (!check.ok) {
      return { ok: false, error: check.error };
    }

    return { ok: true, input: synthesized, via: 'synthesizer' };
  } catch (err) {
    return {
      ok: false,
      error: err?.message || 'Could not synthesize constrained input.',
    };
  }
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

    if (p.type === 'tree') {
      const nodes = countTreeNodes(val);
      if (nodes === 0) {
        parts.push(`${p.name}: empty tree`);
      } else {
        const height = computeTreeHeight(val);
        parts.push(
          `${p.name}: ${nodes.toLocaleString('en-US')} ${nodes === 1 ? 'node' : 'nodes'} (h=${height})`
        );
      }
    } else if (p.type === 'int[]' || p.type === 'string[]') {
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

    if (p.type === 'tree') {
      if (!Array.isArray(val) || val.length <= 15) {
        parts.push(`${p.name} = ${JSON.stringify(val)}`);
      } else {
        const nodes = countTreeNodes(val);
        const head = val.slice(0, 8).map((v) => JSON.stringify(v)).join(', ');
        parts.push(
          `${p.name} = [${head}, ...] (${nodes.toLocaleString('en-US')} nodes)`
        );
      }
    } else if (p.type === 'int[]' || p.type === 'string[]') {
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
