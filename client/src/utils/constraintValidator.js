/**
 * Validates typed inputs against problem constraints (min, max, minLength, maxLength).
 * Used BOTH live on custom Run inputs (rejecting out-of-constraint inputs)
 * and inside verifyTests.worker.js / sandboxBridge.js (ensuring generated tests obey constraints).
 */

import { countTreeNodes, validateTreeArray } from './treeCodec.js';

function parseNumberLiteral(raw) {
  // Strip whitespace and thousands-separator commas (e.g. "700,000" -> "700000")
  const cleaned = String(raw || '').replace(/[\s,]+/g, '');
  // Support scientific-style bounds like 10^4, -10^4, -10^9, or -2*10^5
  const powMatch = cleaned.match(/^([+-])?(?:(\d+)\*)?10\^(\d+)$/);
  if (powMatch) {
    const sign = powMatch[1] === '-' ? -1 : 1;
    const coeff = powMatch[2] ? Number(powMatch[2]) : 1;
    return sign * coeff * 10 ** Number(powMatch[3]);
  }
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

/**
 * Best-effort parser for user-typed plain-text constraints like:
 * "2 <= nums.length <= 10^4", "1 <= nums.length <= 700,000", or "-100 <= target <= 100"
 */
export function inferConstraintBounds(constraint) {
  const bounds = {
    param: constraint.param || '',
    min: constraint.min,
    max: constraint.max,
    minLength: constraint.minLength,
    maxLength: constraint.maxLength,
  };

  const desc = String(constraint.description || '').trim();
  if (!desc) return bounds;

  // Match "A <= name.length <= B" (allowing commas like 100,000 and 10^5)
  const lenRange = desc.match(
    /(-?[\d,*^]+)\s*(<=|<)\s*([a-zA-Z_$][\w$]*)\.length\s*(<=|<)\s*(-?[\d,*^]+)/
  );
  if (lenRange) {
    if (!bounds.param) bounds.param = lenRange[3];
    if (bounds.minLength === undefined) {
      const n = parseNumberLiteral(lenRange[1]);
      if (n !== null) bounds.minLength = lenRange[2] === '<' ? n + 1 : n;
    }
    if (bounds.maxLength === undefined) {
      const n = parseNumberLiteral(lenRange[5]);
      if (n !== null) bounds.maxLength = lenRange[4] === '<' ? n - 1 : n;
    }
    return bounds;
  }

  // Match tree node count phrases like "number of nodes in the tree is in the range [0, 10^4]"
  const nodeRange = desc.match(
    /(?:number of nodes|nodes in (?:the )?tree|tree size)[^\[]*\[\s*(-?[\d,*^]+)\s*,\s*(-?[\d,*^]+)\s*\]/i
  );
  if (nodeRange) {
    if (bounds.minLength === undefined) {
      const n = parseNumberLiteral(nodeRange[1]);
      if (n !== null) bounds.minLength = n;
    }
    if (bounds.maxLength === undefined) {
      const n = parseNumberLiteral(nodeRange[2]);
      if (n !== null) bounds.maxLength = n;
    }
    return bounds;
  }

  // Match "A <= number of nodes <= B" or "A <= nodes <= B"
  const nodeIneq = desc.match(
    /(-?[\d,*^]+)\s*(<=|<)\s*(?:number of nodes|nodes|tree size|size of (?:the )?tree)\s*(<=|<)\s*(-?[\d,*^]+)/i
  );
  if (nodeIneq) {
    if (bounds.minLength === undefined) {
      const n = parseNumberLiteral(nodeIneq[1]);
      if (n !== null) bounds.minLength = nodeIneq[2] === '<' ? n + 1 : n;
    }
    if (bounds.maxLength === undefined) {
      const n = parseNumberLiteral(nodeIneq[4]);
      if (n !== null) bounds.maxLength = nodeIneq[3] === '<' ? n - 1 : n;
    }
    return bounds;
  }

  // Match "A <= Node.val <= B" or "A <= root.val <= B"
  const nodeValRange = desc.match(
    /(-?[\d,*^]+)\s*(<=|<)\s*(?:node|root|tree|[a-zA-Z_$][\w$]*)\.val\s*(<=|<)\s*(-?[\d,*^]+)/i
  );
  if (nodeValRange) {
    if (bounds.min === undefined) {
      const n = parseNumberLiteral(nodeValRange[1]);
      if (n !== null) bounds.min = nodeValRange[2] === '<' ? n + 1 : n;
    }
    if (bounds.max === undefined) {
      const n = parseNumberLiteral(nodeValRange[4]);
      if (n !== null) bounds.max = nodeValRange[3] === '<' ? n - 1 : n;
    }
    return bounds;
  }

  // Match "A <= name[i] <= B" or "A <= name[i][j] <= B" or "A <= name <= B"
  const valRange = desc.match(
    /(-?[\d,*^]+)\s*(<=|<)\s*([a-zA-Z_$][\w$]*)(?:\[[^\]]+\])*\s*(<=|<)\s*(-?[\d,*^]+)/
  );
  if (valRange) {
    if (!bounds.param) bounds.param = valRange[3];
    if (bounds.min === undefined) {
      const n = parseNumberLiteral(valRange[1]);
      if (n !== null) bounds.min = valRange[2] === '<' ? n + 1 : n;
    }
    if (bounds.max === undefined) {
      const n = parseNumberLiteral(valRange[5]);
      if (n !== null) bounds.max = valRange[4] === '<' ? n - 1 : n;
    }
  }

  return bounds;
}

/**
 * Checks whether a value matches one of the supported types (including "tree").
 */
export function isValidValueForType(value, type) {
  switch (type) {
    case 'int':
      return typeof value === 'number' && Number.isSafeInteger(value);
    case 'string':
      return typeof value === 'string';
    case 'boolean':
      return typeof value === 'boolean';
    case 'int[]':
      return (
        Array.isArray(value) &&
        value.every((v) => typeof v === 'number' && Number.isSafeInteger(v))
      );
    case 'string[]':
      return Array.isArray(value) && value.every((v) => typeof v === 'string');
    case 'int[][]':
      return (
        Array.isArray(value) &&
        value.every(
          (row) =>
            Array.isArray(row) &&
            row.every((v) => typeof v === 'number' && Number.isSafeInteger(v))
        )
      );
    case 'tree':
      return validateTreeArray(value).ok;
    default:
      return false;
  }
}

/**
 * Returns true if constraints or statement require unique/distinct node values.
 */
export function requiresUniqueValues(constraints = [], statement = '') {
  const parts = [];
  if (statement) parts.push(String(statement));
  for (const c of constraints || []) {
    if (typeof c === 'string') parts.push(c);
    else if (c?.description) parts.push(String(c.description));
  }
  const combined = parts.join('\n');
  return /\b(?:unique|distinct|no\s+duplicate|all\s+(?:node\s+)?values\s+(?:are|in\s+the\s+tree\s+are)\s+(?:unique|distinct)|all\s+nodes\s+have\s+(?:unique|distinct))\b/i.test(
    combined
  );
}

/**
 * Detects cross-parameter links where an integer parameter (e.g. B, target, p, q)
 * must be a value that exists in a binary tree parameter (e.g. A, root).
 * Returns an array of `{ scalarParam, treeParam }`.
 */
export function detectScalarInTreeLinks(
  params = [],
  constraints = [],
  statement = ''
) {
  const treeParams = (params || []).filter((p) => p?.type === 'tree');
  const intParams = (params || []).filter((p) => p?.type === 'int');
  if (treeParams.length === 0 || intParams.length === 0) return [];

  const textParts = [];
  if (statement) textParts.push(String(statement));
  for (const c of constraints || []) {
    if (typeof c === 'string') textParts.push(c);
    else if (c?.description) textParts.push(String(c.description));
  }
  const combined = textParts.join('\n');
  if (!combined.trim()) return [];

  const primaryTree = treeParams[0].name;
  const links = [];

  for (const intP of intParams) {
    const escaped = intP.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const nameRe = new RegExp(`\\b${escaped}\\b`, 'i');

    // Explicit mention linking this scalar param to the tree
    const explicitPatterns = [
      new RegExp(
        `\\b${escaped}\\b[^.\\n]{0,80}(?:exists?\\s+in|present\\s+in|is\\s+(?:a\\s+)?(?:node|value)\\s+in|in\\s+(?:the\\s+)?(?:binary\\s+)?tree|of\\s+(?:the\\s+)?(?:binary\\s+)?tree|from\\s+(?:the\\s+)?(?:binary\\s+)?tree)`,
        'i'
      ),
      new RegExp(
        `(?:node|value|target|start|key)\\s+${escaped}\\b[^.\\n]{0,60}(?:in\\s+(?:the\\s+)?tree|exists|guaranteed)`,
        'i'
      ),
      new RegExp(
        `(?:path\\s+(?:from\\s+root\\s+)?to|distance\\s+from|ancestor\\s+of|burn(?:ing)?\\s+from|start(?:ing)?\\s+(?:at|from))\\s+(?:node\\s+)?${escaped}\\b`,
        'i'
      ),
      new RegExp(
        `(?:guaranteed\\s+to\\s+exist|always\\s+exists?|will\\s+exist)[^.\\n]{0,50}\\b${escaped}\\b`,
        'i'
      ),
    ];

    const matchedExplicit = explicitPatterns.some((re) => re.test(combined));

    // Also match general phrasing like "B is a node in tree A" or "both p and q exist in the tree"
    const bothExist =
      nameRe.test(combined) &&
      /(?:exist(?:s)?\s+in\s+(?:the\s+)?(?:given\s+)?(?:binary\s+)?tree|present\s+in\s+(?:the\s+)?(?:given\s+)?(?:binary\s+)?tree|guaranteed\s+to\s+be\s+in\s+(?:the\s+)?tree|is\s+a\s+valid\s+node)/i.test(
        combined
      );

    if (matchedExplicit || bothExist) {
      // Pick matching tree param if explicitly named near it, else primary tree
      let targetTree = primaryTree;
      if (treeParams.length > 1) {
        for (const tp of treeParams) {
          const tpRe = new RegExp(`\\b${tp.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
          if (tpRe.test(combined)) {
            targetTree = tp.name;
            break;
          }
        }
      }
      links.push({ scalarParam: intP.name, treeParam: targetTree });
    }
  }

  return links;
}

/**
 * Validates one parsed parameter value against all constraints targeting that parameter.
 * Returns null if valid, or a clear error message string if a constraint is violated.
 */
export function validateParamConstraints(paramName, value, type, constraints = []) {
  for (const rawConstraint of constraints) {
    const c = inferConstraintBounds(rawConstraint);
    const appliesToTreeFallback =
      type === 'tree' &&
      !c.param &&
      /(?:node|tree)/i.test(String(rawConstraint?.description || ''));
    if (!appliesToTreeFallback && (!c.param || c.param !== paramName)) continue;

    // Check length / node-count constraints
    if (
      type === 'string' ||
      type === 'int[]' ||
      type === 'string[]' ||
      type === 'int[][]' ||
      type === 'tree'
    ) {
      const len = type === 'tree' ? countTreeNodes(value) : value.length;
      const unit = type === 'tree' ? 'node count' : 'length';
      if (typeof c.minLength === 'number' && len < c.minLength) {
        return `${paramName} ${unit} must be at least ${c.minLength} (got ${len})`;
      }
      if (typeof c.maxLength === 'number' && len > c.maxLength) {
        return `${paramName} ${unit} must be at most ${c.maxLength} (got ${len})`;
      }
    }

    // Check numeric bounds for int, int[], int[][], and tree
    if (type === 'int') {
      if (typeof c.min === 'number' && value < c.min) {
        return `${paramName} must be >= ${c.min} (got ${value})`;
      }
      if (typeof c.max === 'number' && value > c.max) {
        return `${paramName} must be <= ${c.max} (got ${value})`;
      }
    } else if (type === 'int[]') {
      for (let i = 0; i < value.length; i++) {
        if (typeof c.min === 'number' && value[i] < c.min) {
          return `${paramName}[${i}] must be >= ${c.min} (got ${value[i]})`;
        }
        if (typeof c.max === 'number' && value[i] > c.max) {
          return `${paramName}[${i}] must be <= ${c.max} (got ${value[i]})`;
        }
      }
    } else if (type === 'int[][]') {
      for (let r = 0; r < value.length; r++) {
        for (let col = 0; col < value[r].length; col++) {
          const cell = value[r][col];
          if (typeof c.min === 'number' && cell < c.min) {
            return `${paramName}[${r}][${col}] must be >= ${c.min} (got ${cell})`;
          }
          if (typeof c.max === 'number' && cell > c.max) {
            return `${paramName}[${r}][${col}] must be <= ${c.max} (got ${cell})`;
          }
        }
      }
    } else if (type === 'tree') {
      for (let i = 0; i < value.length; i++) {
        const cell = value[i];
        if (cell === null) continue;
        if (typeof c.min === 'number' && cell < c.min) {
          return `${paramName} node value at index ${i} must be >= ${c.min} (got ${cell})`;
        }
        if (typeof c.max === 'number' && cell > c.max) {
          return `${paramName} node value at index ${i} must be <= ${c.max} (got ${cell})`;
        }
      }
    }
  }

  return null;
}

/**
 * Validates a full input object `{ [paramName]: value }` against all params,
 * constraints, optional uniqueness, and optional cross-parameter tree links.
 * Returns { ok: true } or { ok: false, error }.
 */
export function validateInputAgainstConstraints(
  inputObj,
  params = [],
  constraints = [],
  options = {}
) {
  if (!inputObj || typeof inputObj !== 'object') {
    return { ok: false, error: 'Generated input must be an object.' };
  }

  const checkUnique =
    typeof options.uniqueValues === 'boolean'
      ? options.uniqueValues
      : requiresUniqueValues(constraints, options.statement || '');

  for (const param of params) {
    if (!Object.prototype.hasOwnProperty.call(inputObj, param.name)) {
      return { ok: false, error: `Missing parameter "${param.name}".` };
    }
    const val = inputObj[param.name];
    if (!isValidValueForType(val, param.type)) {
      return {
        ok: false,
        error: `Parameter "${param.name}" does not match type ${param.type}.`,
      };
    }
    const constraintErr = validateParamConstraints(
      param.name,
      val,
      param.type,
      constraints
    );
    if (constraintErr) {
      return { ok: false, error: constraintErr };
    }

    if (param.type === 'tree' && checkUnique) {
      const seen = new Set();
      for (let i = 0; i < val.length; i++) {
        if (val[i] === null) continue;
        if (seen.has(val[i])) {
          return {
            ok: false,
            error: `Parameter "${param.name}" requires unique node values (duplicate ${val[i]}).`,
          };
        }
        seen.add(val[i]);
      }
    }
  }

  // Enforce cross-parameter links (e.g. scalar B must exist in tree A)
  const links = Array.isArray(options.links)
    ? options.links
    : detectScalarInTreeLinks(params, constraints, options.statement || '');

  for (const link of links) {
    const treeArr = inputObj[link.treeParam];
    const scalarVal = inputObj[link.scalarParam];
    if (Array.isArray(treeArr) && countTreeNodes(treeArr) > 0) {
      let found = false;
      for (let i = 0; i < treeArr.length; i++) {
        if (treeArr[i] === scalarVal) {
          found = true;
          break;
        }
      }
      if (!found) {
        return {
          ok: false,
          error: `Parameter "${link.scalarParam}" (${scalarVal}) must exist in tree "${link.treeParam}".`,
        };
      }
    }
  }

  return { ok: true };
}
