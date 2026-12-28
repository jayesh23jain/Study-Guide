/**
 * Detection, candidate spec builder, and rollback-safe conversion flow for
 * upgrading previously saved array-encoded binary tree user problems to native
 * `type: "tree"` without touching user code or History attempts.
 */

import {
  convertSentinelMinusOneToNull,
  validateTreeArray,
} from './treeCodec.js';

const TREE_KEYWORDS_RE =
  /\b(?:binary\s+tree|binary\s+search\s+tree|treenode|left\s+(?:and\s+right\s+)?child|right\s+child|subtree|inorder|preorder|postorder|level[\s-]order|root\s+of\s+(?:a|the)\s+(?:given\s+)?(?:binary\s+)?tree|leaf\s+node|lowest\s+common\s+ancestor|mirror\s+of\s+(?:a|the)\s+tree|diameter\s+of\s+(?:a|the)\s+binary\s+tree|depth\s+of\s+(?:a|the)\s+binary\s+tree|height\s+of\s+(?:a|the)\s+binary\s+tree)\b/i;

const LINKED_LIST_RE = /\b(?:linked\s+list|listnode|singly[\s-]linked|doubly[\s-]linked)\b/i;

const TREE_PARAM_NAME_RE =
  /^(?:root|root1|root2|tree|tree1|tree2|t|t1|t2|subroot|p|q|head|node|a)$/i;

const RETURNS_ARRAY_RE =
  /\b(?:return\s+(?:an?\s+)?(?:array|list)\s+of|return\s+(?:the\s+)?(?:inorder|preorder|postorder|level[\s-]order|path|values|elements|nodes\s+at|right\s+side\s+view|left\s+side\s+view|top\s+view|bottom\s+view|boundary|zigzag|vertical)|traversal\s+of\s+its\s+nodes)/i;

const RETURNS_TREE_RE =
  /\b(?:return\s+(?:the\s+|its\s+|a\s+|new\s+)?(?:root|inverted\s+tree|merged\s+tree|new\s+tree|modified\s+tree|converted\s+tree|constructed\s+tree|binary\s+tree|bst)|invert\s+(?:a|the)\s+(?:binary\s+)?tree|construct\s+(?:a|the)\s+binary\s+tree|prune\s+(?:a|the)\s+binary\s+tree|delete\s+node\s+in\s+a\s+bst|insert\s+into\s+a\s+binary\s+search\s+tree|flatten\s+binary\s+tree)\b/i;

const MINUS_ONE_NULL_RE =
  /(?:-1\s+(?:represents?|denotes?|means?|indicates?|for|as)\s+(?:a\s+)?(?:null|none|nil|empty|missing|no\s+child)|(?:null|missing|empty)\s+(?:child|node)\s+(?:is|are)\s+(?:represented|denoted|marked)\s+(?:by|as|with)\s+-1\b)/i;

/**
 * Returns true if a saved user problem appears to be a binary tree problem that
 * was previously saved with `int[]` instead of native `type: "tree"`.
 * Never matches sample problems, warm-ups, linked lists, already-tree problems,
 * or standard array problems like Two Sum.
 */
export function detectConvertibleTreeProblem(problem) {
  if (!problem || problem.source !== 'user' || problem.isEasierProblem) {
    return false;
  }

  const params = Array.isArray(problem.params) ? problem.params : [];
  if (params.length === 0) return false;

  // Already uses native tree type
  if (
    problem.returnType === 'tree' ||
    params.some((p) => p?.type === 'tree')
  ) {
    return false;
  }

  // Must have at least one int[] param (or int[] returnType) that could hold a tree
  const hasIntArrayParam = params.some((p) => p?.type === 'int[]');
  if (!hasIntArrayParam) return false;

  const combinedText = [
    problem.title || '',
    problem.statement || '',
    ...(Array.isArray(problem.concepts) ? problem.concepts : []),
  ].join('\n');

  if (!TREE_KEYWORDS_RE.test(combinedText)) return false;

  // Reject linked lists unless binary tree is explicitly named
  if (
    LINKED_LIST_RE.test(combinedText) &&
    !/\bbinary\s+(?:search\s+)?tree\b/i.test(combinedText)
  ) {
    return false;
  }

  return true;
}

/**
 * Builds the in-memory candidate tree signature & converted examples for a
 * saved problem without modifying anything in MongoDB.
 */
export function buildConvertedTreeSpec(problem) {
  const params = Array.isArray(problem?.params) ? problem.params : [];
  const combinedText = `${problem?.title || ''}\n${problem?.statement || ''}`;

  const namedTreeParams = params.filter(
    (p) => p?.type === 'int[]' && TREE_PARAM_NAME_RE.test(String(p.name || ''))
  );
  const firstIntArray = params.find((p) => p?.type === 'int[]');
  const treeParamSet = new Set(
    (namedTreeParams.length > 0
      ? namedTreeParams
      : firstIntArray
        ? [firstIntArray]
        : []
    ).map((p) => p.name)
  );

  const nextParams = params.map((p) =>
    treeParamSet.has(p.name) ? { name: p.name, type: 'tree' } : { ...p }
  );

  let nextReturnType = problem?.returnType || '';
  if (
    nextReturnType === 'int[]' &&
    RETURNS_TREE_RE.test(combinedText) &&
    !RETURNS_ARRAY_RE.test(combinedText)
  ) {
    nextReturnType = 'tree';
  }

  const usesMinusOneNull = MINUS_ONE_NULL_RE.test(combinedText);
  const rawExamples = Array.isArray(problem?.examples)
    ? problem.examples
    : (problem?.tests || []).filter((t) => t?.isExample);

  const nextExamples = [];
  for (const ex of rawExamples) {
    if (!ex || typeof ex.input !== 'object' || ex.input === null) continue;
    const nextInput = { ...ex.input };
    let validExample = true;

    for (const pName of treeParamSet) {
      let arr = nextInput[pName];
      if (!Array.isArray(arr)) {
        validExample = false;
        break;
      }
      if (usesMinusOneNull) {
        arr = convertSentinelMinusOneToNull(arr).array;
      }
      if (!validateTreeArray(arr, pName).ok) {
        validExample = false;
        break;
      }
      nextInput[pName] = arr;
    }

    let nextExpected = ex.expected;
    if (validExample && nextReturnType === 'tree') {
      if (Array.isArray(nextExpected)) {
        if (usesMinusOneNull) {
          nextExpected = convertSentinelMinusOneToNull(nextExpected).array;
        }
        if (!validateTreeArray(nextExpected, 'expected').ok) {
          validExample = false;
        }
      } else {
        validExample = false;
      }
    }

    if (validExample) {
      nextExamples.push({
        ...ex,
        input: nextInput,
        expected: nextExpected,
        isExample: true,
      });
    }
  }

  return {
    params: nextParams,
    returnType: nextReturnType,
    examples: nextExamples,
    convertedParamNames: Array.from(treeParamSet),
    convertedReturnType: nextReturnType !== (problem?.returnType || ''),
  };
}

/**
 * Rollback-safe Convert to Tree orchestration:
 * 1. Generates & verifies new tree tests in the browser Web Worker BEFORE
 *    touching MongoDB.
 * 2. If generation or verification fails, aborts immediately — leaving the
 *    saved problem's old params, returnType, tests, seedTests, and warm-up
 *    100% unchanged.
 * 3. If the problem already has a non-tree warm-up, regenerates & verifies a
 *    tree warm-up too (never replacing with an unverified one).
 * 4. Commits the verified conversion via `commitConversion` without modifying
 *    any Attempt documents or editor code.
 */
export async function runConvertToTreeFlow(
  problem,
  {
    onProgress = null,
    postStage2,
    postStage3,
    verifyBundle,
    commitConversion,
  }
) {
  const spec = buildConvertedTreeSpec(problem);
  if (spec.convertedParamNames.length === 0 && !spec.convertedReturnType) {
    throw new Error('No convertible tree parameter was detected.');
  }

  onProgress?.(
    `Generating TreeNode reference solution & tests (${spec.convertedParamNames.join(', ')})...`
  );
  const s2Data = await postStage2({
    title: problem.title,
    statement: problem.statement,
    functionName: problem.functionName,
    params: spec.params,
    returnType: spec.returnType,
    anyOrder: Boolean(problem.anyOrder),
    constraints: problem.constraints || [],
    examples: spec.examples,
  });

  const s2 = s2Data?.stage2;
  if (!s2?.referenceSolution || !s2?.bruteForceSolution || !s2?.inputGenerator) {
    throw new Error(
      'AI returned an incomplete tree test bundle — keeping your old tests and types unchanged.'
    );
  }

  onProgress?.(
    'Verifying new tree tests in browser Web Worker (old tests remain untouched until verified)...'
  );
  const verification = await verifyBundle({
    mode: 'full',
    functionName: problem.functionName,
    params: spec.params,
    returnType: spec.returnType,
    constraints: problem.constraints || [],
    statement: problem.statement || '',
    examples: spec.examples,
    anyOrder: Boolean(problem.anyOrder),
    referenceSolution: s2.referenceSolution,
    bruteForceSolution: s2.bruteForceSolution,
    inputGenerator: s2.inputGenerator,
  });

  if (
    verification.status !== 'ok' ||
    verification.verificationStatus !== 'verified' ||
    !Array.isArray(verification.tests) ||
    verification.tests.length === 0
  ) {
    throw new Error(
      `New tree tests could not be verified (${verification.verificationNote || 'verification failed'}) — kept your old problem type and tests unchanged.`
    );
  }

  // Regenerate warm-up too if the problem already had one using the old non-tree format
  let verifiedEasierPayload = null;
  let warmupWarning = '';
  const hasOldFormatWarmup =
    problem.easierProblemStatus &&
    problem.easierProblemStatus !== 'none' &&
    !problem.easierProblemUsesTree;

  if (hasOldFormatWarmup && typeof postStage3 === 'function') {
    onProgress?.('Regenerating warm-up problem in TreeNode format...');
    try {
      const s3Data = await postStage3({
        title: problem.title,
        statement: problem.statement,
        concepts: problem.concepts || [],
        params: spec.params,
        returnType: spec.returnType,
        isEasierProblem: false,
      });
      const ep = s3Data?.easierProblem;
      if (ep?.functionName && ep?.referenceSolution && ep?.bruteForceSolution && ep?.inputGenerator) {
        onProgress?.('Verifying new tree warm-up in browser Web Worker...');
        const epVer = await verifyBundle({
          mode: 'full',
          functionName: ep.functionName,
          params: ep.params || [],
          returnType: ep.returnType || '',
          constraints: ep.constraints || [],
          statement: ep.statement || '',
          examples: ep.examples || [],
          anyOrder: Boolean(ep.anyOrder),
          referenceSolution: ep.referenceSolution,
          bruteForceSolution: ep.bruteForceSolution,
          inputGenerator: ep.inputGenerator,
        });
        if (epVer.status === 'ok' && epVer.verificationStatus === 'verified') {
          verifiedEasierPayload = {
            ...ep,
            tests: epVer.tests.length > 0 ? epVer.tests : ep.examples || [],
            seedTests: epVer.seedTests || [],
            tierWarnings: epVer.tierWarnings || [],
            verificationStatus: 'verified',
            verificationNote: epVer.verificationNote || '',
          };
        } else {
          warmupWarning =
            'Main problem converted to Tree, but regenerating the warm-up could not be verified (you can retry warm-up creation anytime).';
        }
      }
    } catch (err) {
      warmupWarning = `Main problem converted to Tree, but warm-up regeneration failed (${err.message || 'error'}).`;
    }
  }

  onProgress?.('Saving verified Tree conversion (keeping your code & History unchanged)...');
  const commitRes = await commitConversion({
    functionName: problem.functionName,
    params: spec.params,
    returnType: spec.returnType,
    anyOrder: Boolean(problem.anyOrder),
    constraints: problem.constraints || [],
    tests: verification.tests,
    seedTests: verification.seedTests || [],
    tierWarnings: verification.tierWarnings || [],
    referenceSolution: s2.referenceSolution,
    bruteForceSolution: s2.bruteForceSolution,
    inputGenerator: s2.inputGenerator,
    verificationStatus: 'verified',
    verificationNote: verification.verificationNote || '',
    easierProblem: verifiedEasierPayload,
  });

  return {
    converted: true,
    spec,
    warmupUpdated: Boolean(commitRes?.warmupUpdated || verifiedEasierPayload),
    warmupWarning,
  };
}
