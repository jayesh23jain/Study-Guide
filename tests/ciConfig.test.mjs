import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('GitHub Actions CI, Render config, Node version pinning, and README badge are consistent', () => {
  const nodeVersion = fs
    .readFileSync(path.join(ROOT_DIR, '.node-version'), 'utf8')
    .trim();
  const rootPkg = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')
  );
  const renderYaml = fs.readFileSync(
    path.join(ROOT_DIR, 'render.yaml'),
    'utf8'
  );
  const ciYaml = fs.readFileSync(
    path.join(ROOT_DIR, '.github/workflows/ci.yml'),
    'utf8'
  );
  const readme = fs.readFileSync(path.join(ROOT_DIR, 'README.md'), 'utf8');

  // Same Node major version pinned across .node-version, package.json, CI, and Render
  assert.equal(nodeVersion, '22');
  assert.equal(rootPkg.engines?.node, '22.x');
  assert.ok(
    renderYaml.includes('key: NODE_VERSION') && renderYaml.includes('value: "22"'),
    'render.yaml must pin NODE_VERSION to "22"'
  );
  assert.ok(
    renderYaml.includes('autoDeployTrigger: checksPass'),
    'render.yaml must set autoDeployTrigger: checksPass'
  );

  // Lockfiles exist for root, server, and client so npm ci succeeds for all three
  assert.ok(fs.existsSync(path.join(ROOT_DIR, 'package-lock.json')));
  assert.ok(fs.existsSync(path.join(ROOT_DIR, 'server/package-lock.json')));
  assert.ok(fs.existsSync(path.join(ROOT_DIR, 'client/package-lock.json')));

  // CI workflow checks
  assert.ok(ciYaml.includes('push:') && ciYaml.includes('pull_request:'));
  assert.ok(ciYaml.includes('- main'));
  assert.ok(ciYaml.includes('contents: read'), 'CI token must have read-only permissions');
  assert.ok(ciYaml.includes('actions/checkout@v7'));
  assert.ok(ciYaml.includes('actions/setup-node@v7'));
  assert.ok(ciYaml.includes('actions/cache@v6'));
  assert.ok(ciYaml.includes("node-version-file: '.node-version'"));
  assert.ok(ciYaml.includes("cache: 'npm'"));
  assert.ok(
    ciYaml.includes('npm ci\n') &&
      ciYaml.includes('npm ci --prefix server') &&
      ciYaml.includes('npm ci --prefix client')
  );
  assert.ok(ciYaml.includes('run: npm test'));
  assert.ok(ciYaml.includes('run: npm --prefix client run build'));
  assert.ok(ciYaml.includes('run: node scripts/verify-build-assets.mjs'));
  assert.ok(
    !ciYaml.includes('secrets.'),
    'CI must not require real secrets or API keys'
  );

  // README badge
  assert.ok(
    readme.includes('actions/workflows/ci.yml/badge.svg?branch=main'),
    'README.md must include the GitHub Actions CI status badge'
  );
});
