/**
 * Browser Web Worker that verifies AI-generated solutions & builds tiered tests:
 * 1. Small inputs (examples + 200 small random + small min-length/all-min/all-max):
 *    verified by comparing `referenceSolution` vs `bruteForceSolution`.
 * 2. Medium, large, and exact max-length inputs (up to 1,000,000 items):
 *    verified using `referenceSolution` ONLY (never brute force) and saved as
 *    lightweight seed descriptors (not huge JSON arrays in MongoDB).
 * 3. Supports `mode: "upgrade-only"` to upgrade already-saved user problems
 *    (or rebuild seedTests after constraint edits) with ZERO AI calls.
 *
 * Per AGENTS.md, ALL AI-written and reference code runs ONLY here (never on server).
 */

import { areOutputsEqual } from '../utils/compareOutputs.js';
import {
  detectScalarInTreeLinks,
  requiresUniqueValues,
  validateInputAgainstConstraints,
} from '../utils/constraintValidator.js';
import {
  buildTierPlan,
  createRng,
  describeInputSize,
  generateTierInput,
} from '../utils/testTierPlanner.js';
import { TreeNode, arrayToTree, treeToArray } from '../utils/treeCodec.js';

const RANDOM_TEST_COUNT = 200;
const MAX_GENERATOR_ATTEMPTS = 600;
const SAVED_SMALL_RANDOM_COUNT = 10;
const JS_IDENTIFIER_RE = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;

function compileFunction(code, fnName) {
  if (!code || !JS_IDENTIFIER_RE.test(fnName)) {
    throw new Error(`Invalid or missing function "${fnName}".`);
  }
  const silentConsole = {
    log() {},
    info() {},
    warn() {},
    error() {},
  };
  const factory = new Function(
    'console',
    'TreeNode',
    `"use strict";\n${code}\n;\nreturn typeof ${fnName} === "function" ? ${fnName} : null;`
  );
  const fn = factory(silentConsole, TreeNode);
  if (typeof fn !== 'function') {
    throw new Error(`Function "${fnName}" was not found in generated code.`);
  }
  return fn;
}

self.onmessage = (event) => {
  const {
    mode = 'full', // 'full' | 'upgrade-only'
    functionName,
    params = [],
    returnType = '',
    constraints = [],
    statement = '',
    examples = [],
    existingTests = [],
    anyOrder = false,
    referenceSolution = '',
    bruteForceSolution = '',
    inputGenerator = '',
  } = event.data || {};

  const prepareCallArgs = (rawArgs) =>
    structuredClone(rawArgs).map((arg, idx) =>
      params[idx]?.type === 'tree' ? arrayToTree(arg) : arg
    );

  const normalizeOutput = (rawOut) =>
    returnType === 'tree' ? treeToArray(rawOut) : rawOut;

  try {
    const refFn = compileFunction(referenceSolution, functionName);

    let bruteFn = null;
    if (bruteForceSolution) {
      try {
        bruteFn = compileFunction(bruteForceSolution, functionName);
      } catch (err) {
        if (mode === 'full') throw err;
      }
    } else if (mode === 'full') {
      throw new Error('Missing bruteForceSolution for verification.');
    }

    let genFn = null;
    if (inputGenerator) {
      try {
        genFn = compileFunction(inputGenerator, 'generateInput');
      } catch (err) {
        if (mode === 'full') throw err;
      }
    } else if (mode === 'full') {
      throw new Error('Missing inputGenerator for verification.');
    }

    const { smallEdgeSpecs, largeSeedSpecs, warnings } = buildTierPlan(
      params,
      constraints,
      { statement }
    );
    const uniqueRequired = requiresUniqueValues(constraints, statement);
    const paramLinks = detectScalarInTreeLinks(params, constraints, statement);

    let verified = true;
    const issues = [];
    const savedExamples = [];
    const smallEdgeTests = [];
    const smallRandomPool = [];
    const seenSmallKeys = new Set();

    // 1. Verify examples (and keep them labelled with sizeSummary)
    const sourceExamples =
      examples.length > 0
        ? examples
        : existingTests.filter((t) => t.isExample);

    for (let i = 0; i < sourceExamples.length; i++) {
      const ex = sourceExamples[i];
      const args = params.map((p) => ex.input?.[p.name]);
      try {
        const refOut = normalizeOutput(refFn(...prepareCallArgs(args)));
        if (!areOutputsEqual(refOut, ex.expected, anyOrder)) {
          verified = false;
          issues.push(
            `Example ${i + 1} mismatch: expected ${JSON.stringify(ex.expected)}, reference returned ${JSON.stringify(refOut)}`
          );
        }
        savedExamples.push({
          input: structuredClone(ex.input),
          expected: structuredClone(ex.expected),
          isExample: true,
          explanation: ex.explanation || '',
          label: `Example ${i + 1}`,
          sizeSummary: describeInputSize(ex.input, params),
        });
        seenSmallKeys.add(JSON.stringify(ex.input));
      } catch (err) {
        verified = false;
        issues.push(`Example ${i + 1} threw: ${err.message}`);
      }
    }

    // 2. Small edge cases (Min length, All min values, All max values) — verified with brute force when available
    for (const spec of smallEdgeSpecs) {
      const generated = generateTierInput({
        seed: spec.seed,
        params,
        constraints,
        inputGeneratorFn: genFn,
        options: {
          tier: spec.tier,
          targetLength: spec.sizeHint,
          valueMode: spec.valueMode,
          treeShape: spec.treeShape || '',
          uniqueValues: Boolean(spec.uniqueValues),
          statement,
          links: paramLinks,
        },
      });

      if (!generated.ok) {
        warnings.push(`${spec.label} could not be generated: ${generated.error}`);
        continue;
      }

      const args = params.map((p) => generated.input[p.name]);
      try {
        const refOut = normalizeOutput(refFn(...prepareCallArgs(args)));
        if (bruteFn) {
          const bruteOut = normalizeOutput(bruteFn(...prepareCallArgs(args)));
          if (!areOutputsEqual(refOut, bruteOut, anyOrder)) {
            verified = false;
            issues.push(
              `${spec.label} mismatch: reference=${JSON.stringify(refOut)}, bruteForce=${JSON.stringify(bruteOut)}`
            );
            continue;
          }
        }
        const key = JSON.stringify(generated.input);
        if (!seenSmallKeys.has(key)) {
          seenSmallKeys.add(key);
          smallEdgeTests.push({
            input: structuredClone(generated.input),
            expected: structuredClone(refOut),
            isExample: false,
            explanation: '',
            label: spec.label,
            sizeSummary: describeInputSize(generated.input, params),
          });
        }
      } catch (err) {
        warnings.push(`${spec.label} failed during verification: ${err.message}`);
      }
    }

    // 3. 200 small random inputs verified against brute force (full mode, or upgrade when bruteFn exists)
    let validRandomCount = 0;
    let randomMismatches = 0;
    let firstMismatchNote = '';

    if (bruteFn && genFn) {
      const rng = createRng();
      let attempts = 0;

      while (
        validRandomCount < RANDOM_TEST_COUNT &&
        attempts < MAX_GENERATOR_ATTEMPTS
      ) {
        attempts += 1;
        let candidateInput;
        try {
          candidateInput = genFn(rng, {
            tier: 'small',
            valueMode: 'random',
            uniqueValues: uniqueRequired,
          });
        } catch (err) {
          verified = false;
          issues.push(
            `Input generator threw on attempt ${attempts}: ${err.message}`
          );
          break;
        }

        const check = validateInputAgainstConstraints(
          candidateInput,
          params,
          constraints,
          { uniqueValues: uniqueRequired, statement, links: paramLinks }
        );
        if (!check.ok) continue;

        validRandomCount += 1;
        const args = params.map((p) => candidateInput[p.name]);

        try {
          const refOut = normalizeOutput(refFn(...prepareCallArgs(args)));
          const bruteOut = normalizeOutput(bruteFn(...prepareCallArgs(args)));

          if (!areOutputsEqual(refOut, bruteOut, anyOrder)) {
            randomMismatches += 1;
            if (!firstMismatchNote) {
              firstMismatchNote = `Random test #${validRandomCount} mismatch: reference=${JSON.stringify(refOut)}, bruteForce=${JSON.stringify(bruteOut)}`;
            }
            continue;
          }

          const key = JSON.stringify(candidateInput);
          if (
            !seenSmallKeys.has(key) &&
            smallRandomPool.length < SAVED_SMALL_RANDOM_COUNT
          ) {
            seenSmallKeys.add(key);
            smallRandomPool.push({
              input: structuredClone(candidateInput),
              expected: structuredClone(refOut),
              isExample: false,
              explanation: '',
              label: `Small random #${smallRandomPool.length + 1}`,
              sizeSummary: describeInputSize(candidateInput, params),
            });
          }
        } catch (err) {
          randomMismatches += 1;
          if (!firstMismatchNote) {
            firstMismatchNote = `Random test #${validRandomCount} threw: ${err.message}`;
          }
        }
      }

      if (validRandomCount < RANDOM_TEST_COUNT) {
        verified = false;
        issues.push(
          `Only ${validRandomCount}/${RANDOM_TEST_COUNT} generated inputs satisfied the constraints.`
        );
      }

      if (randomMismatches > 0) {
        verified = false;
        issues.push(
          `${randomMismatches} mismatch(es) across ${validRandomCount} random tests. ${firstMismatchNote}`
        );
      }
    }

    // 4. Medium, Large, Exact Max-Length, and Large All-Min / All-Max seed descriptors
    //    Verified with referenceSolution ONLY (never brute force!) and NOT stored as raw arrays.
    const verifiedSeedTests = [];
    for (const spec of largeSeedSpecs) {
      const generated = generateTierInput({
        seed: spec.seed,
        params,
        constraints,
        inputGeneratorFn: genFn,
        options: {
          tier: spec.tier,
          targetLength: spec.sizeHint,
          valueMode: spec.valueMode,
          treeShape: spec.treeShape || '',
          uniqueValues: Boolean(spec.uniqueValues),
          statement,
          links: paramLinks,
        },
      });

      if (!generated.ok) {
        warnings.push(
          `${spec.label} (size ${spec.sizeHint.toLocaleString('en-US')}) could not be generated: ${generated.error}`
        );
        continue;
      }

      const sizeSummary = describeInputSize(generated.input, params);
      const args = params.map((p) => generated.input[p.name]);

      try {
        const startedAt = performance.now();
        normalizeOutput(refFn(...prepareCallArgs(args)));
        const refMs = Math.round(performance.now() - startedAt);
        if (refMs > 2500) {
          warnings.push(
            `${spec.label} (${sizeSummary}) reference solution was slow (${refMs} ms) — skipped to avoid false timeouts.`
          );
          continue;
        }
        verifiedSeedTests.push({
          label: spec.label,
          tier: spec.tier,
          seed: spec.seed,
          sizeHint: spec.sizeHint,
          valueMode: spec.valueMode,
          treeShape: spec.treeShape || '',
          uniqueValues: Boolean(spec.uniqueValues),
          sizeSummary,
          cappedFrom: spec.cappedFrom ?? null,
        });
      } catch (err) {
        warnings.push(
          `${spec.label} (${sizeSummary}) could not be verified by reference solution: ${err.message}`
        );
      }
    }

    // Preserve existing small tests in upgrade-only mode if we didn't regenerate random pool
    const baseSmallTests =
      mode === 'upgrade-only' && smallRandomPool.length === 0
        ? existingTests
            .filter((t) => !t.isExample)
            .map((t, idx) => ({
              ...t,
              label: t.label || `Small test #${idx + 1}`,
              sizeSummary: t.sizeSummary || describeInputSize(t.input, params),
            }))
        : smallRandomPool;

    const finalTests = [...savedExamples, ...smallEdgeTests, ...baseSmallTests];

    // If the problem had no extracted examples, promote the first 2 small tests
    // so Run always pre-fills Example 1 cleanly.
    if (savedExamples.length === 0 && finalTests.length > 0) {
      finalTests[0].isExample = true;
      finalTests[0].label = 'Example 1';
      if (finalTests[1]) {
        finalTests[1].isExample = true;
        finalTests[1].label = 'Example 2';
      }
    }

    self.postMessage({
      status: 'ok',
      verificationStatus: verified ? 'verified' : 'unverified',
      verificationNote: verified
        ? `Verified against ${savedExamples.length} example(s), ${validRandomCount} small random tests, and ${verifiedSeedTests.length} large seed test(s).`
        : issues.join(' | '),
      checkedRandomCount: validRandomCount,
      tests: finalTests,
      seedTests: verifiedSeedTests,
      tierWarnings: warnings,
    });
  } catch (err) {
    self.postMessage({
      status: 'error',
      verificationStatus: 'unverified',
      verificationNote: err?.message || 'Verification failed in Web Worker.',
      checkedRandomCount: 0,
      tests: [],
      seedTests: [],
      tierWarnings: [err?.message || 'Could not generate tiered tests.'],
    });
  }
};
