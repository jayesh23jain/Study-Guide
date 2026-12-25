/**
 * Validates typed inputs against problem constraints (min, max, minLength, maxLength).
 * Used BOTH live on custom Run inputs (rejecting out-of-constraint inputs)
 * and inside verifyTests.worker.js (ensuring generated random tests obey constraints).
 */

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
 * Checks whether a value matches one of the 6 version 1 types.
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
    default:
      return false;
  }
}

/**
 * Validates one parsed parameter value against all constraints targeting that parameter.
 * Returns null if valid, or a clear error message string if a constraint is violated.
 */
export function validateParamConstraints(paramName, value, type, constraints = []) {
  for (const rawConstraint of constraints) {
    const c = inferConstraintBounds(rawConstraint);
    if (!c.param || c.param !== paramName) continue;

    // Check length constraints for strings and arrays
    if (type === 'string' || type === 'int[]' || type === 'string[]' || type === 'int[][]') {
      const len = value.length;
      if (typeof c.minLength === 'number' && len < c.minLength) {
        return `${paramName} length must be at least ${c.minLength} (got ${len})`;
      }
      if (typeof c.maxLength === 'number' && len > c.maxLength) {
        return `${paramName} length must be at most ${c.maxLength} (got ${len})`;
      }
    }

    // Check numeric bounds for int, int[], and int[][]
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
    }
  }

  return null;
}

/**
 * Validates a full input object `{ [paramName]: value }` against all params and constraints.
 * Returns { ok: true } or { ok: false, error }.
 */
export function validateInputAgainstConstraints(inputObj, params = [], constraints = []) {
  if (!inputObj || typeof inputObj !== 'object') {
    return { ok: false, error: 'Generated input must be an object.' };
  }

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
  }

  return { ok: true };
}
