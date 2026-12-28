/**
 * Auto-fill helper for binary tree problems whose pasted examples use `-1`
 * to represent a missing/null child (common on GFG / InterviewBit / Coding Ninjas).
 *
 * Converts `-1` sentinels to `null` ONLY during Auto-fill extraction when the
 * problem text explicitly states that `-1` means null/missing child, and returns
 * a structured notice so the UI shows the converted examples before saving.
 * Never used at runtime (`-1` is always a real integer node value at runtime).
 */

const MINUS_ONE_NULL_PATTERNS = [
  /-1\s+(?:represents?|denotes?|means?|indicates?|signifies?|stands?\s+for)\s+(?:a\s+)?(?:null|none|nil|empty|missing|no\s+child|absent)/i,
  /(?:null|none|nil|empty|missing|no)\s+(?:child|children|node|nodes|subtree)\s+(?:is|are)\s+(?:represented|denoted|indicated|marked|given)\s+(?:by|as|with)\s+-1\b/i,
  /-1\s+(?:for|as)\s+(?:null|none|nil|missing|empty)\s*(?:child|children|node|nodes)?/i,
  /(?:value|node)\s+of\s+-1\s+(?:means?|indicates?|represents?)\s+(?:null|no\s+node|missing)/i,
  /where\s+-1\s+(?:is|=|means?|denotes?|represents?)\s+(?:null|none|nil|empty|no\s+node)/i,
];

export function detectMinusOneNullConvention(text = '') {
  const s = String(text || '');
  if (!s.includes('-1')) return false;
  return MINUS_ONE_NULL_PATTERNS.some((re) => re.test(s));
}

/**
 * Converts `-1` sentinels in a level-order array into `null`, then normalizes
 * to compressed BFS (dropping orphan slots below null nodes and trailing nulls).
 */
export function normalizeMinusOneTreeArray(arr) {
  if (!Array.isArray(arr)) return { array: arr, changed: false };
  if (arr.length === 0) return { array: [], changed: false };

  let hadMinusOne = false;
  const mapped = arr.map((item) => {
    if (item === -1) {
      hadMinusOne = true;
      return null;
    }
    return item;
  });

  if (mapped[0] === null) {
    return { array: [], changed: hadMinusOne || arr.length > 0 };
  }

  // Build valid compressed BFS tree from mapped array so any full-level extra nulls
  // under removed -1 children are cleaned up properly.
  const nodes = [{ val: mapped[0], left: null, right: null }];
  let head = 0;
  let i = 1;

  while (head < nodes.length && i < mapped.length) {
    const parent = nodes[head++];
    const leftVal = mapped[i++];
    if (leftVal !== null && leftVal !== undefined) {
      parent.left = { val: leftVal, left: null, right: null };
      nodes.push(parent.left);
    }
    if (i < mapped.length) {
      const rightVal = mapped[i++];
      if (rightVal !== null && rightVal !== undefined) {
        parent.right = { val: rightVal, left: null, right: null };
        nodes.push(parent.right);
      }
    }
  }

  const out = [];
  const queue = [nodes[0]];
  let qHead = 0;
  while (qHead < queue.length) {
    const cur = queue[qHead++];
    if (!cur) {
      out.push(null);
      continue;
    }
    out.push(cur.val);
    queue.push(cur.left);
    queue.push(cur.right);
  }
  while (out.length > 0 && out[out.length - 1] === null) {
    out.pop();
  }

  const changed =
    hadMinusOne || JSON.stringify(out) !== JSON.stringify(arr);
  return { array: out, changed };
}

/**
 * Post-processes extracted Auto-fill examples for binary tree problems.
 * If the pasted text says `-1` means a missing child:
 * - Converts any remaining `-1` in `tree` inputs/expected outputs to `null`.
 * - Flags `minusOneConvertedToNull = true` whenever either we converted `-1`
 *   here OR the source text stated `-1` means null and examples now use `null`
 *   (because Gemini already converted them), so ProblemForm always shows the
 *   converted examples for user review before saving.
 */
export function processAutofillTreeExamples({
  examples = [],
  params = [],
  returnType = '',
  sourceText = '',
  statement = '',
}) {
  const treeParamNames = new Set(
    (params || []).filter((p) => p?.type === 'tree').map((p) => p.name)
  );
  const usesTree = treeParamNames.size > 0 || returnType === 'tree';

  if (!usesTree || !Array.isArray(examples)) {
    return {
      examples,
      minusOneConvertedToNull: false,
      minusOneNotice: '',
    };
  }

  const combinedText = `${sourceText || ''}\n${statement || ''}`;
  const conventionDetected = detectMinusOneNullConvention(combinedText);
  if (!conventionDetected) {
    return {
      examples,
      minusOneConvertedToNull: false,
      minusOneNotice: '',
    };
  }

  let serverConvertedAny = false;
  let hasNullInTreeExamples = false;

  const updatedExamples = examples.map((ex) => {
    if (!ex || typeof ex !== 'object') return ex;
    const nextInput = { ...(ex.input || {}) };

    for (const paramName of treeParamNames) {
      if (Array.isArray(nextInput[paramName])) {
        const res = normalizeMinusOneTreeArray(nextInput[paramName]);
        if (res.changed) serverConvertedAny = true;
        nextInput[paramName] = res.array;
        if (res.array.includes(null) || res.array.length === 0) {
          hasNullInTreeExamples = true;
        }
      }
    }

    let nextExpected = ex.expected;
    if (returnType === 'tree' && Array.isArray(nextExpected)) {
      const res = normalizeMinusOneTreeArray(nextExpected);
      if (res.changed) serverConvertedAny = true;
      nextExpected = res.array;
      if (res.array.includes(null) || res.array.length === 0) {
        hasNullInTreeExamples = true;
      }
    }

    return {
      ...ex,
      input: nextInput,
      expected: nextExpected,
    };
  });

  const minusOneConvertedToNull =
    serverConvertedAny || (conventionDetected && hasNullInTreeExamples);

  return {
    examples: updatedExamples,
    minusOneConvertedToNull,
    minusOneNotice: minusOneConvertedToNull
      ? 'Detected "-1" as a missing-child marker in your pasted examples and converted it to null (standard level-order format). Review the converted examples below before saving.'
      : '',
  };
}
