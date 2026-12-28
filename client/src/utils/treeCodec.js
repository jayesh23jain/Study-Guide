/**
 * Shared binary tree codec, validator, and SVG layout helper for type "tree".
 *
 * Format rules:
 * - Standard compressed BFS level-order JSON array with `null` for missing children.
 * - `[]` represents an empty tree (`null` root). `[null]` is invalid.
 * - `-1` is ALWAYS a real integer node value at runtime (never treated as null).
 * - Pure JS with zero external imports so it can also be bundled raw into the
 *   opaque-origin `/sandbox.html` Blob Worker.
 */

export const MAX_TREE_DRAW_NODES = 63;
export const MAX_TREE_DRAW_DEPTH = 12;

export class TreeNode {
  constructor(val = 0, left = null, right = null) {
    this.val = val;
    this.left = left === undefined ? null : left;
    this.right = right === undefined ? null : right;
  }
}

export function isTreeNodeLike(value) {
  if (!value || typeof value !== 'object') return false;
  if (
    Array.isArray(value) ||
    value instanceof Map ||
    value instanceof Set ||
    value instanceof Date ||
    value instanceof RegExp
  ) {
    return false;
  }
  if (value instanceof TreeNode) return true;
  if (!Object.prototype.hasOwnProperty.call(value, 'val')) return false;
  const hasLeft = Object.prototype.hasOwnProperty.call(value, 'left');
  const hasRight = Object.prototype.hasOwnProperty.call(value, 'right');
  if (!hasLeft && !hasRight) return false;
  if (value.left !== null && value.left !== undefined && typeof value.left !== 'object') {
    return false;
  }
  if (value.right !== null && value.right !== undefined && typeof value.right !== 'object') {
    return false;
  }
  return true;
}

/**
 * Validates a compressed BFS level-order array representing a binary tree.
 * Returns `{ ok: true, nodeCount }` or `{ ok: false, error }`.
 */
export function validateTreeArray(arr, paramName = 'tree') {
  if (!Array.isArray(arr)) {
    return {
      ok: false,
      error: `${paramName} must be a level-order array like [1, 2, 3, null, 4] (use [] for an empty tree)`,
    };
  }

  if (arr.length === 0) {
    return { ok: true, nodeCount: 0 };
  }

  if (arr[0] === null) {
    return {
      ok: false,
      error: `${paramName} cannot start with null — use [] for an empty tree`,
    };
  }

  if (typeof arr[0] !== 'number' || !Number.isSafeInteger(arr[0])) {
    return {
      ok: false,
      error: `${paramName}[0] must be a whole number (got ${JSON.stringify(arr[0])})`,
    };
  }

  // Simulate compressed BFS consumption: each non-null node provides 2 child slots.
  let activeParents = 1;
  let nodeCount = 1;
  let i = 1;

  while (i < arr.length) {
    if (activeParents <= 0) {
      // Allow trailing nulls only if all remaining entries are null
      for (let j = i; j < arr.length; j++) {
        if (arr[j] !== null) {
          return {
            ok: false,
            error: `${paramName}[${j}] has no parent node in level-order format`,
          };
        }
      }
      break;
    }

    activeParents -= 1;

    // Left child slot
    const leftVal = arr[i];
    if (leftVal !== null) {
      if (typeof leftVal !== 'number' || !Number.isSafeInteger(leftVal)) {
        return {
          ok: false,
          error: `${paramName}[${i}] must be a whole number or null`,
        };
      }
      nodeCount += 1;
      activeParents += 1;
    }
    i += 1;

    // Right child slot (if present)
    if (i < arr.length) {
      const rightVal = arr[i];
      if (rightVal !== null) {
        if (typeof rightVal !== 'number' || !Number.isSafeInteger(rightVal)) {
          return {
            ok: false,
            error: `${paramName}[${i}] must be a whole number or null`,
          };
        }
        nodeCount += 1;
        activeParents += 1;
      }
      i += 1;
    }
  }

  return { ok: true, nodeCount };
}

/**
 * Counts non-null nodes in a level-order array.
 */
export function countTreeNodes(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return 0;
  let count = 0;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] !== null && arr[i] !== undefined) count += 1;
  }
  return count;
}

/**
 * Computes the height (number of levels; 0 for [], 1 for [x]) of a compressed
 * level-order tree array in O(n) time.
 */
export function computeTreeHeight(arr) {
  if (!Array.isArray(arr) || arr.length === 0 || arr[0] === null) return 0;

  let maxDepth = 1;
  const depths = [1];
  let head = 0;
  let i = 1;

  while (head < depths.length && i < arr.length) {
    const parentDepth = depths[head++];

    if (arr[i] !== null && arr[i] !== undefined) {
      const d = parentDepth + 1;
      if (d > maxDepth) maxDepth = d;
      depths.push(d);
    }
    i += 1;

    if (i < arr.length) {
      if (arr[i] !== null && arr[i] !== undefined) {
        const d = parentDepth + 1;
        if (d > maxDepth) maxDepth = d;
        depths.push(d);
      }
      i += 1;
    }
  }

  return maxDepth;
}

/**
 * Converts a compressed BFS level-order array into a linked `TreeNode` root.
 * When `options.tagIds` is true, attaches a non-enumerable `__treeNodeId` to
 * each node so Dry Run can highlight exact node instances even with duplicate values.
 */
export function arrayToTree(arr, options = {}) {
  if (!Array.isArray(arr) || arr.length === 0 || arr[0] === null) {
    return null;
  }

  const tagIds = Boolean(options.tagIds);
  const nextIdFn =
    typeof options.nextIdFn === 'function' ? options.nextIdFn : null;
  let localId = 0;

  const makeNode = (val) => {
    const node = new TreeNode(val, null, null);
    if (tagIds) {
      const id = nextIdFn ? nextIdFn() : ++localId;
      try {
        Object.defineProperty(node, '__treeNodeId', {
          value: id,
          enumerable: false,
          writable: false,
          configurable: true,
        });
      } catch {
        // ignore if non-extensible
      }
    }
    return node;
  };

  const root = makeNode(arr[0]);
  const queue = [root];
  let head = 0;
  let i = 1;

  while (head < queue.length && i < arr.length) {
    const parent = queue[head++];

    const leftVal = arr[i];
    if (leftVal !== null && leftVal !== undefined) {
      parent.left = makeNode(leftVal);
      queue.push(parent.left);
    }
    i += 1;

    if (i < arr.length) {
      const rightVal = arr[i];
      if (rightVal !== null && rightVal !== undefined) {
        parent.right = makeNode(rightVal);
        queue.push(parent.right);
      }
      i += 1;
    }
  }

  return root;
}

/**
 * Converts a `TreeNode` (or duck-typed `{ val, left, right }`) back into a
 * trimmed compressed BFS level-order array. Detects cycles safely.
 */
export function treeToArray(root, maxNodes = 1_500_000) {
  if (root === null || root === undefined) return [];
  if (!isTreeNodeLike(root)) {
    throw new TypeError(
      'Expected a TreeNode (with val, left, right) or null for a tree return value.'
    );
  }

  const visited = new Set();
  const out = [];
  const queue = [root];
  let head = 0;

  while (head < queue.length) {
    const node = queue[head++];
    if (node === null || node === undefined) {
      out.push(null);
      continue;
    }

    if (!isTreeNodeLike(node)) {
      throw new TypeError('Tree child must be a TreeNode or null.');
    }

    if (visited.has(node)) {
      throw new RangeError(
        'Cycle detected in returned binary tree — cannot serialize to level-order array.'
      );
    }

    visited.add(node);
    if (visited.size > maxNodes) {
      throw new RangeError(
        `Returned binary tree exceeds maximum node limit (${maxNodes.toLocaleString('en-US')}).`
      );
    }

    out.push(node.val);
    queue.push(node.left === undefined ? null : node.left);
    queue.push(node.right === undefined ? null : node.right);
  }

  while (out.length > 0 && out[out.length - 1] === null) {
    out.pop();
  }

  return out;
}

/**
 * Auto-fill helper ONLY: converts `-1` missing-child sentinels to `null` when
 * a pasted problem statement explicitly specifies that `-1` means null/missing child.
 * Never called at runtime!
 */
export function convertSentinelMinusOneToNull(arr) {
  if (!Array.isArray(arr)) return { array: arr, changed: false };
  let changed = false;
  const mapped = arr.map((item) => {
    if (item === -1) {
      changed = true;
      return null;
    }
    return item;
  });

  if (mapped.length === 0 || mapped[0] === null) {
    return { array: [], changed: changed || mapped.length > 0 };
  }

  // Re-normalize to valid compressed BFS (trimming orphan nulls if input was full-binary padded)
  const root = arrayToTree(mapped);
  const normalized = treeToArray(root);
  return { array: normalized, changed };
}

/**
 * Builds clean SVG node & edge coordinates for either:
 * - a compressed level-order array (e.g. `[1, 2, 3, null, 4]`), OR
 * - a Dry Run tree snapshot (`{ __kind: 'TreeSnapshot', root: { nodeId, val, left, right }, nodeCount, height, truncated }`).
 *
 * Uses an in-order X-slot layout so nodes never overlap (even on skewed trees).
 * Refuses to draw trees larger than `maxNodes` (default 63) or deeper than `maxDepth` (default 12).
 */
export function buildTreeSvgLayout(
  treeInput,
  {
    maxNodes = MAX_TREE_DRAW_NODES,
    maxDepth = MAX_TREE_DRAW_DEPTH,
    nodeRadius = 17,
    xGap = 44,
    yGap = 58,
    padX = 28,
    padY = 28,
  } = {}
) {
  let rootObj = null;
  let nodeCount = 0;
  let height = 0;

  if (Array.isArray(treeInput)) {
    const valid = validateTreeArray(treeInput);
    if (!valid.ok) {
      return {
        empty: true,
        tooLarge: false,
        invalid: true,
        error: valid.error,
        nodeCount: 0,
        height: 0,
        width: 0,
        svgHeight: 0,
        nodes: [],
        edges: [],
      };
    }
    nodeCount = valid.nodeCount;
    if (nodeCount === 0) {
      return {
        empty: true,
        tooLarge: false,
        nodeCount: 0,
        height: 0,
        width: 0,
        svgHeight: 0,
        nodes: [],
        edges: [],
      };
    }
    height = computeTreeHeight(treeInput);
    if (nodeCount > maxNodes || height > maxDepth) {
      return {
        empty: false,
        tooLarge: true,
        nodeCount,
        height,
        width: 0,
        svgHeight: 0,
        nodes: [],
        edges: [],
      };
    }
    rootObj = arrayToTree(treeInput, { tagIds: true });
  } else if (treeInput && treeInput.__kind === 'TreeSnapshot') {
    nodeCount = Number(treeInput.nodeCount || 0);
    height = Number(treeInput.height || 0);
    if (nodeCount === 0 || !treeInput.root) {
      return {
        empty: true,
        tooLarge: false,
        nodeCount: 0,
        height: 0,
        width: 0,
        svgHeight: 0,
        nodes: [],
        edges: [],
      };
    }
    if (treeInput.truncated || nodeCount > maxNodes || height > maxDepth) {
      return {
        empty: false,
        tooLarge: true,
        nodeCount,
        height,
        width: 0,
        svgHeight: 0,
        nodes: [],
        edges: [],
      };
    }
    rootObj = treeInput.root;
  } else {
    return {
      empty: true,
      tooLarge: false,
      nodeCount: 0,
      height: 0,
      width: 0,
      svgHeight: 0,
      nodes: [],
      edges: [],
    };
  }

  // Assign inorder horizontal positions so subtrees never collide
  const nodes = [];
  const edges = [];
  let xSlot = 0;
  let maxRow = 0;
  let seq = 0;

  function place(node, depth) {
    if (!node) return null;
    const leftPlaced = place(node.left || null, depth + 1);

    const slot = xSlot++;
    if (depth > maxRow) maxRow = depth;
    const x = padX + slot * xGap;
    const y = padY + depth * yGap;
    const nodeId =
      node.nodeId !== undefined
        ? node.nodeId
        : node.__treeNodeId !== undefined
          ? node.__treeNodeId
          : ++seq;

    const placed = {
      key: `n-${nodeId}-${slot}`,
      nodeId,
      val: node.val,
      x,
      y,
      depth,
    };
    nodes.push(placed);

    const rightPlaced = place(node.right || null, depth + 1);

    if (leftPlaced) {
      edges.push({
        key: `e-${placed.key}-${leftPlaced.key}`,
        fromX: placed.x,
        fromY: placed.y,
        toX: leftPlaced.x,
        toY: leftPlaced.y,
        side: 'left',
      });
    }
    if (rightPlaced) {
      edges.push({
        key: `e-${placed.key}-${rightPlaced.key}`,
        fromX: placed.x,
        fromY: placed.y,
        toX: rightPlaced.x,
        toY: rightPlaced.y,
        side: 'right',
      });
    }

    return placed;
  }

  place(rootObj, 0);

  const width = Math.max(120, padX * 2 + Math.max(0, xSlot - 1) * xGap);
  const svgHeight = Math.max(88, padY * 2 + maxRow * yGap + nodeRadius);

  return {
    empty: false,
    tooLarge: false,
    nodeCount: nodes.length,
    height: maxRow + 1,
    width,
    svgHeight,
    nodeRadius,
    nodes,
    edges,
  };
}
