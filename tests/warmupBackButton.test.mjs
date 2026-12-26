import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('Warm-up page renders exactly one "Back to your problem" button', () => {
  const src = fs.readFileSync(
    new URL('../client/src/pages/ProblemDetailPage.jsx', import.meta.url),
    'utf8'
  );

  // Count every rendered occurrence of "Back to your problem" in JSX (ignore comments)
  const withoutComments = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  const matches = withoutComments.match(/Back to your problem/g) || [];
  assert.equal(
    matches.length,
    1,
    `Expected exactly 1 "Back to your problem" button in ProblemDetailPage.jsx, found ${matches.length}`
  );

  // Confirm it lives inside the warm-up return banner (always visible & highlights when solved)
  const bannerIdx = withoutComments.indexOf('warmup-return-banner');
  const btnIdx = withoutComments.indexOf('Back to your problem');
  assert.ok(bannerIdx !== -1 && btnIdx > bannerIdx, 'Back button should be inside warmup-return-banner');

  // Confirm top bar keeps a single "All Problems" link instead of a duplicate back button
  assert.ok(
    !withoutComments.includes('back-to-problem-btn'),
    'Duplicate top-bar back-to-problem-btn must be removed'
  );
});
