/**
 * Helpers for "Dry run this test" on failed Submit cases.
 * Per user requirement: do NOT block moderately sized inputs (like >120 items)
 * up front — attempt to trace them and rely on the 500-step cap, skipping only
 * very large inputs (>= 5,000 items/chars/cells or large generated seeds).
 */

export const VERY_LARGE_DRY_RUN_THRESHOLD = 5000;

export function estimateValueSize(val) {
  if (val == null) return 1;
  if (typeof val === 'string') return val.length;
  if (Array.isArray(val)) {
    if (val.length === 0) return 0;
    if (Array.isArray(val[0])) {
      let cells = 0;
      for (let i = 0; i < val.length; i++) {
        cells += Array.isArray(val[i]) ? val[i].length : 1;
      }
      return Math.max(val.length, cells);
    }
    return val.length;
  }
  return 1;
}

export function estimateArgsSize(args = []) {
  if (!Array.isArray(args) || args.length === 0) return 0;
  let max = 0;
  for (const arg of args) {
    const s = estimateValueSize(arg);
    if (s > max) max = s;
  }
  return max;
}

/**
 * Returns true ONLY for very large inputs that should not even be sent to Dry run
 * (huge seed tests >= 5,000 items, or stored inputs >= 5,000 items/chars/cells).
 */
export function isInputTooLargeForDryRun(caseItem) {
  if (!caseItem) return false;
  const size = Number(caseItem.inputSizeEstimate || 0);
  if (size >= VERY_LARGE_DRY_RUN_THRESHOLD) return true;
  if (caseItem.isLargeSeed && !Array.isArray(caseItem.args)) return true;
  return false;
}

/**
 * Finds the smallest failing test case in `cases` that is smaller than `currentCase`
 * (or traceable when `currentCase` was skipped as too large). Returns null if none.
 */
export function findSmallerFailingCase(cases = [], currentCase = null) {
  if (!Array.isArray(cases) || cases.length === 0) return null;

  const currentSize = currentCase
    ? Number(currentCase.inputSizeEstimate ?? Infinity)
    : Infinity;
  const currentTooLarge = isInputTooLargeForDryRun(currentCase);

  const candidates = cases.filter((c) => {
    if (!c || c.passed || c === currentCase) return false;
    if (isInputTooLargeForDryRun(c)) return false;
    if (!Array.isArray(c.args)) return false;
    if (currentTooLarge) return true;
    return Number(c.inputSizeEstimate ?? 0) < currentSize;
  });

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (Boolean(a.isLargeSeed) !== Boolean(b.isLargeSeed)) {
      return a.isLargeSeed ? 1 : -1;
    }
    return Number(a.inputSizeEstimate ?? 0) - Number(b.inputSizeEstimate ?? 0);
  });

  return candidates[0];
}
