import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_TREE_DRAW_NODES,
  TreeNode,
  arrayToTree,
  buildTreeSvgLayout,
  computeTreeHeight,
  countTreeNodes,
  treeToArray,
  validateTreeArray,
} from '../client/src/utils/treeCodec.js';
import {
  formatParamForInput,
  getDefaultInputText,
  parseParamValue,
} from '../client/src/utils/inputParser.js';
import {
  detectScalarInTreeLinks,
  requiresUniqueValues,
  validateInputAgainstConstraints,
  validateParamConstraints,
} from '../client/src/utils/constraintValidator.js';
import {
  buildTierPlan,
  createRng,
  describeInputSize,
  generateTierInput,
} from '../client/src/utils/testTierPlanner.js';
import {
  buildConvertedTreeSpec,
  detectConvertibleTreeProblem,
  runConvertToTreeFlow,
} from '../client/src/utils/treeConversionHelper.js';
import { processAutofillTreeExamples } from '../server/src/utils/treeAutofillHelper.js';
import { convertProblemToTree } from '../server/src/controllers/problemController.js';
import Problem from '../server/src/models/Problem.js';

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

test('treeCodec: empty, single, balanced, skewed, -1 as real value, cycle & validation', () => {
  // Empty tree [] -> null -> []
  assert.equal(validateTreeArray([]).ok, true);
  assert.equal(arrayToTree([]), null);
  assert.deepEqual(treeToArray(null), []);

  // [null] is rejected
  const nullRoot = validateTreeArray([null], 'root');
  assert.equal(nullRoot.ok, false);
  assert.match(nullRoot.error, /\[\]/);

  // Orphan nodes rejected
  assert.equal(validateTreeArray([1, null, null, 2], 'root').ok, false);

  // -1 is ALWAYS a real integer node value at runtime (never null!)
  const withMinusOne = [-1, -1, 5, null, -1];
  assert.equal(validateTreeArray(withMinusOne).ok, true);
  const minusTree = arrayToTree(withMinusOne);
  assert.equal(minusTree.val, -1);
  assert.equal(minusTree.left.val, -1);
  assert.equal(minusTree.left.right.val, -1);
  assert.equal(minusTree.right.val, 5);
  assert.deepEqual(treeToArray(minusTree), withMinusOne);

  // Right-skewed compressed BFS round-trip
  const skewed = [1, null, 2, null, 3, null, 4];
  assert.equal(countTreeNodes(skewed), 4);
  assert.equal(computeTreeHeight(skewed), 4);
  assert.deepEqual(treeToArray(arrayToTree(skewed)), skewed);

  // Duck-typed user TreeNode works too
  const duckRoot = { val: 7, left: { val: 3, left: null, right: null }, right: null };
  assert.deepEqual(treeToArray(duckRoot), [7, 3]);

  // Cycle detection throws RangeError instead of infinite loop
  const cycA = new TreeNode(1);
  const cycB = new TreeNode(2);
  cycA.left = cycB;
  cycB.left = cycA;
  assert.throws(() => treeToArray(cycA), RangeError);

  // SVG layout draws normal trees and refuses very large trees (> 63 nodes)
  const smallLayout = buildTreeSvgLayout([1, 2, 3, null, 4]);
  assert.equal(smallLayout.tooLarge, false);
  assert.equal(smallLayout.nodeCount, 4);
  assert.equal(smallLayout.edges.length, 3);

  const hugeTree = Array.from({ length: MAX_TREE_DRAW_NODES + 10 }, (_, i) => i + 1);
  const hugeLayout = buildTreeSvgLayout(hugeTree);
  assert.equal(hugeLayout.tooLarge, true);
  assert.equal(hugeLayout.nodes.length, 0);
  assert.equal(hugeLayout.nodeCount, MAX_TREE_DRAW_NODES + 10);
});

test('inputParser & constraintValidator: type "tree" works and keeps int[] working', () => {
  assert.equal(getDefaultInputText('tree'), '[1, 2, 3]');
  assert.equal(formatParamForInput([1, null, 2], 'tree'), '[1,null,2]');

  assert.deepEqual(parseParamValue('[1, -1, null, 4]', 'tree', 'root'), {
    ok: true,
    value: [1, -1, null, 4],
  });
  assert.equal(parseParamValue('[null]', 'tree', 'root').ok, false);

  // Constraints check node count (not raw array length) and node value range
  const constraints = [
    { param: 'root', description: '0 <= number of nodes <= 5', minLength: 0, maxLength: 5 },
    { param: 'root', description: '-10 <= Node.val <= 10', min: -10, max: 10 },
  ];
  // 4 nodes with nulls has array length 7, still <= 5 nodes -> valid!
  assert.equal(
    validateParamConstraints('root', [1, null, 2, null, 3, null, 4], 'tree', constraints),
    null
  );
  // Value 99 breaks max 10 -> rejected!
  assert.match(
    validateParamConstraints('root', [1, 99, 2], 'tree', constraints) || '',
    /<= 10/
  );

  // Existing int[] (Two Sum) untouched
  assert.deepEqual(parseParamValue('[2, 7, 11, 15]', 'int[]', 'nums'), {
    ok: true,
    value: [2, 7, 11, 15],
  });
});

test('Auto-fill -1 -> null conversion activates ONLY when statement says -1 means null', () => {
  const params = [{ name: 'root', type: 'tree' }];

  // Case 1: Statement explicitly says -1 means missing child -> converts & flags notice
  const withConvention = processAutofillTreeExamples({
    params,
    returnType: 'int',
    sourceText:
      'Given a binary tree in level order where -1 represents a null child. Example: root = [1, 2, 3, -1, 4, -1, -1]',
    statement: 'Find the maximum depth of the binary tree.',
    examples: [{ input: { root: [1, 2, 3, -1, 4, -1, -1] }, expected: 3 }],
  });
  assert.equal(withConvention.minusOneConvertedToNull, true);
  assert.deepEqual(withConvention.examples[0].input.root, [1, 2, 3, null, 4]);
  assert.match(withConvention.minusOneNotice, /-1/);

  // Case 2: Normal negative values (-100 <= Node.val <= 100) -> NEVER converts -1!
  const normalNegatives = processAutofillTreeExamples({
    params,
    returnType: 'int',
    sourceText: 'Given a binary tree where -100 <= Node.val <= 100. Example: root = [-1, -2, -1]',
    statement: 'Find the sum of all node values.',
    examples: [{ input: { root: [-1, -2, -1] }, expected: -4 }],
  });
  assert.equal(normalNegatives.minusOneConvertedToNull, false);
  assert.deepEqual(normalNegatives.examples[0].input.root, [-1, -2, -1]);
});

test('Tree generator covers empty, single, balanced, skewed, unique values, and cross-param links', () => {
  const params = [
    { name: 'A', type: 'tree' },
    { name: 'B', type: 'int' },
  ];
  const statement =
    'Given a binary tree A with unique node values and an integer B guaranteed to exist in tree A, return the path from root to B.';
  const constraints = [
    { param: 'A', description: 'The number of nodes in the tree is in the range [0, 500]', minLength: 0, maxLength: 500 },
    { param: 'A', description: '1 <= Node.val <= 1000. All values are unique.', min: 1, max: 1000 },
    { param: 'B', description: '1 <= B <= 1000. B exists in tree A.', min: 1, max: 1000 },
  ];

  assert.equal(requiresUniqueValues(constraints, statement), true);
  const links = detectScalarInTreeLinks(params, constraints, statement);
  assert.deepEqual(links, [{ scalarParam: 'B', treeParam: 'A' }]);

  const plan = buildTierPlan(params, constraints, { statement });
  const labels = plan.smallEdgeSpecs.map((s) => s.label);
  assert.ok(labels.includes('Empty tree'));
  assert.ok(labels.includes('Single node'));
  assert.ok(labels.includes('Balanced tree (small)'));
  assert.ok(labels.includes('Left-skewed tree'));
  assert.ok(labels.includes('Right-skewed tree'));

  // Every generated small + large spec must obey constraints, unique values, and B-in-A link!
  for (const spec of [...plan.smallEdgeSpecs, ...plan.largeSeedSpecs]) {
    const gen = generateTierInput({
      seed: spec.seed,
      params,
      constraints,
      options: {
        tier: spec.tier,
        targetLength: spec.sizeHint,
        valueMode: spec.valueMode,
        treeShape: spec.treeShape,
        uniqueValues: spec.uniqueValues,
        statement,
      },
    });
    assert.equal(gen.ok, true, `Failed spec ${spec.label}: ${gen.error}`);
    const treeArr = gen.input.A;
    const nodeVals = treeArr.filter((v) => v !== null);
    // Unique values verified
    assert.equal(new Set(nodeVals).size, nodeVals.length, `Duplicates in ${spec.label}`);
    // Cross-parameter link: B MUST exist in non-empty tree A
    if (nodeVals.length > 0) {
      assert.ok(
        nodeVals.includes(gen.input.B),
        `B=${gen.input.B} not found in tree A for ${spec.label}`
      );
    }
    // Check shape expectations
    if (spec.treeShape === 'empty') assert.deepEqual(treeArr, []);
    if (spec.treeShape === 'single') assert.equal(nodeVals.length, 1);
    if (spec.treeShape === 'left-skewed' || spec.treeShape === 'right-skewed') {
      assert.equal(computeTreeHeight(treeArr), nodeVals.length);
    }
  }

  // Validator must REJECT when B is NOT in tree A
  const invalidLink = validateInputAgainstConstraints(
    { A: [10, 20, 30], B: 999 },
    params,
    constraints,
    { statement }
  );
  assert.equal(invalidLink.ok, false);
  assert.match(invalidLink.error, /must exist in tree/);

  assert.match(describeInputSize({ A: [1, 2, 3], B: 2 }, params), /3 nodes/);
});

test('Convert to Tree: detector, rollback safety on failure, warm-up upgrade & controller safety', async () => {
  // Detector matches saved user tree-as-array problem, rejects Two Sum & linked lists
  const legacyTreeProblem = {
    slug: 'invert-binary-tree-old',
    title: 'Invert Binary Tree',
    statement:
      'Given the root of a binary tree, invert the tree, and return its root.',
    source: 'user',
    isEasierProblem: false,
    functionName: 'invertTree',
    params: [{ name: 'root', type: 'int[]' }],
    returnType: 'int[]',
    constraints: [{ param: 'root', description: '0 <= nodes <= 100', minLength: 0, maxLength: 100 }],
    examples: [{ input: { root: [4, 2, 7] }, expected: [4, 7, 2], isExample: true }],
    easierProblemStatus: 'verified',
    easierProblemUsesTree: false,
  };
  assert.equal(detectConvertibleTreeProblem(legacyTreeProblem), true);

  assert.equal(
    detectConvertibleTreeProblem({
      title: 'Two Sum',
      statement: 'Given an array of integers nums and an integer target, return indices.',
      source: 'user',
      isEasierProblem: false,
      params: [
        { name: 'nums', type: 'int[]' },
        { name: 'target', type: 'int' },
      ],
      returnType: 'int[]',
    }),
    false
  );

  assert.equal(
    detectConvertibleTreeProblem({
      title: 'Reverse Linked List',
      statement: 'Given the head of a singly linked list (ListNode), reverse the list.',
      source: 'user',
      isEasierProblem: false,
      params: [{ name: 'head', type: 'int[]' }],
      returnType: 'int[]',
    }),
    false
  );

  const spec = buildConvertedTreeSpec(legacyTreeProblem);
  assert.deepEqual(spec.params, [{ name: 'root', type: 'tree' }]);
  assert.equal(spec.returnType, 'tree');

  // Rollback safety: if verification FAILS, commitConversion MUST NOT be called!
  let commitCalls = 0;
  await assert.rejects(
    () =>
      runConvertToTreeFlow(legacyTreeProblem, {
        postStage2: async () => ({
          stage2: {
            referenceSolution: 'function invertTree(root) { return root; }',
            bruteForceSolution: 'function invertTree(root) { return null; }',
            inputGenerator: 'function generateInput() { return { root: [1] }; }',
          },
        }),
        verifyBundle: async () => ({
          status: 'ok',
          verificationStatus: 'unverified',
          verificationNote: 'Mismatch on Example 1',
          tests: [],
          seedTests: [],
        }),
        commitConversion: async () => {
          commitCalls += 1;
        },
      }),
    /kept your old problem type and tests unchanged/i
  );
  assert.equal(commitCalls, 0);

  // Success path: regenerates old non-tree warm-up AND commits both cleanly
  let committedPayload = null;
  let stage3Called = false;
  const result = await runConvertToTreeFlow(legacyTreeProblem, {
    postStage2: async () => ({
      stage2: {
        referenceSolution: 'function invertTree(r) { return r; }',
        bruteForceSolution: 'function invertTree(r) { return r; }',
        inputGenerator: 'function generateInput() { return { root: [1, 2, 3] }; }',
      },
    }),
    postStage3: async () => {
      stage3Called = true;
      return {
        easierProblem: {
          title: 'Count Tree Nodes',
          statement: 'Count all nodes in a binary tree.',
          functionName: 'countNodes',
          params: [{ name: 'root', type: 'tree' }],
          returnType: 'int',
          examples: [{ input: { root: [1, 2] }, expected: 2 }],
          referenceSolution: 'function countNodes(r) { return 0; }',
          bruteForceSolution: 'function countNodes(r) { return 0; }',
          inputGenerator: 'function generateInput() { return { root: [1] }; }',
        },
      };
    },
    verifyBundle: async () => ({
      status: 'ok',
      verificationStatus: 'verified',
      verificationNote: 'Verified',
      tests: [{ input: { root: [4, 2, 7] }, expected: [4, 7, 2], isExample: true }],
      seedTests: [],
      tierWarnings: [],
    }),
    commitConversion: async (payload) => {
      committedPayload = payload;
      return { converted: true, warmupUpdated: true };
    },
  });
  assert.equal(result.converted, true);
  assert.equal(stage3Called, true);
  assert.equal(result.warmupUpdated, true);
  assert.equal(committedPayload.params[0].type, 'tree');
  assert.equal(committedPayload.easierProblem.params[0].type, 'tree');

  // Server controller rejects unverified conversion so old tests/types stay intact
  const origFindOne = Problem.findOne;
  let savedCount = 0;
  try {
    Problem.findOne = async () => ({
      slug: 'legacy-tree',
      source: 'user',
      owner: 'u1',
      isEasierProblem: false,
      params: [{ name: 'root', type: 'int[]' }],
      returnType: 'int[]',
      tests: [{ input: { root: [1, 2] }, expected: 2 }],
      save: async () => {
        savedCount += 1;
      },
    });
    const res = createMockRes();
    await convertProblemToTree(
      {
        params: { slug: 'legacy-tree' },
        user: { _id: 'u1' },
        body: {
          params: [{ name: 'root', type: 'tree' }],
          returnType: 'int',
          verificationStatus: 'unverified',
          tests: [{ input: { root: [1, 2] }, expected: 2 }],
        },
      },
      res,
      (err) => {
        throw err;
      }
    );
    assert.equal(res.statusCode, 400);
    assert.equal(savedCount, 0);
  } finally {
    Problem.findOne = origFindOne;
  }

  // Old History attempt with legacy array dryRunInput remains readable (no crash)
  const legacyAttemptInput = parseParamValue('[1, null, null, 2]', 'tree', 'root');
  assert.equal(legacyAttemptInput.ok, false);
  assert.equal(typeof legacyAttemptInput.error, 'string');
});
