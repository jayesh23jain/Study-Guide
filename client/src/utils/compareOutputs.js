/**
 * Deep equality comparison for coding problem outputs.
 * Supports `anyOrder: true` so problems like Two Sum accept [1, 0] for expected [0, 1].
 */

function canonicalKey(value) {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return 'number:NaN';
    // Treat -0 and 0 as equal
    return `number:${value === 0 ? 0 : value}`;
  }
  if (typeof value !== 'object') {
    return `${typeof value}:${JSON.stringify(value)}`;
  }
  if (Array.isArray(value)) {
    return `array:[${value.map(canonicalKey).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `object:{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalKey(value[k])}`)
    .join(',')}}`;
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') {
    return Number.isNaN(a) && Number.isNaN(b);
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }

  const aIsArr = Array.isArray(a);
  const bIsArr = Array.isArray(b);
  if (aIsArr !== bIsArr) return false;

  if (aIsArr) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }

  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!deepEqual(a[key], b[key])) return false;
  }
  return true;
}

export function areOutputsEqual(actual, expected, anyOrder = false) {
  if (anyOrder && Array.isArray(actual) && Array.isArray(expected)) {
    if (actual.length !== expected.length) return false;
    const sortedActual = actual.map(canonicalKey).sort();
    const sortedExpected = expected.map(canonicalKey).sort();
    for (let i = 0; i < sortedActual.length; i++) {
      if (sortedActual[i] !== sortedExpected[i]) return false;
    }
    return true;
  }

  return deepEqual(actual, expected);
}
