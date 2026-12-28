/**
 * Ensures the 4 self-hosted teavm-javac browser compiler assets exist in
 * `client/.cache/teavm-assets/` (gitignored) before Vite dev or production build.
 *
 * - Never commits compiler binaries to git.
 * - Uses local cached files (or local prototype copy if present) when SHA-256 matches.
 * - On Render or a fresh checkout, downloads from https://teavm.org/playground/
 *   and verifies each file's SHA-256 digest (if TeaVM updates upstream, falls back
 *   safely only when explicitly allowed via TEAVM_ALLOW_UPDATED_HASH=true).
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLIENT_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(CLIENT_DIR, '..');
export const TEAVM_CACHE_DIR = path.join(CLIENT_DIR, '.cache', 'teavm-assets');
const PROTOTYPE_ASSETS_DIR = path.join(
  REPO_ROOT,
  'prototype',
  'java-cpp-wasm',
  'teavm-assets'
);

const TEAVM_BASE_URL =
  process.env.TEAVM_ASSETS_BASE_URL || 'https://teavm.org/playground/';

export const TEAVM_ASSETS = [
  {
    name: 'compiler.wasm-runtime.js',
    sha256: '75b2b94394f162c384d42d540836375cdbb0207e6e5605b92a18ce56eb158741',
  },
  {
    name: 'compiler.wasm',
    sha256: 'a79245353ac623df4fde5740bb2bedacedc9c98544253f01aa4b63268f9cb8ba',
  },
  {
    name: 'compile-classlib-teavm.bin',
    sha256: '4ed72de9e6ea1b58adfaa1b75c30379d7bccde71c529f795df383d62045367d9',
  },
  {
    name: 'runtime-classlib-teavm.bin',
    sha256: 'e62ab99ce291a3379abc0756a1e80f4796f00c60fee655e488b82e37b469d5b7',
  },
];

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex').toLowerCase();
}

function isValidCachedFile(filePath, expectedSha) {
  if (!fs.existsSync(filePath)) return false;
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < 1000) return false;
  if (process.env.TEAVM_ALLOW_UPDATED_HASH === 'true') return true;
  return sha256File(filePath) === expectedSha;
}

export async function ensureTeavmAssets({ quiet = false } = {}) {
  fs.mkdirSync(TEAVM_CACHE_DIR, { recursive: true });

  for (const asset of TEAVM_ASSETS) {
    const dest = path.join(TEAVM_CACHE_DIR, asset.name);
    if (isValidCachedFile(dest, asset.sha256)) {
      continue;
    }

    // Reuse local prototype copy if present and hash matches (zero network needed)
    const protoCandidate = path.join(PROTOTYPE_ASSETS_DIR, asset.name);
    if (isValidCachedFile(protoCandidate, asset.sha256)) {
      fs.copyFileSync(protoCandidate, dest);
      if (!quiet) {
        console.log(`[teavm-assets] Copied verified ${asset.name} from local cache.`);
      }
      continue;
    }

    const url = new URL(asset.name, TEAVM_BASE_URL).toString();
    if (!quiet) {
      console.log(`[teavm-assets] Downloading ${asset.name} from ${url}...`);
    }
    const resp = await fetch(url, { redirect: 'follow' });
    if (!resp.ok) {
      throw new Error(
        `Failed to download TeaVM asset ${asset.name} from ${url}: HTTP ${resp.status}`
      );
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    const actualSha = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();

    if (
      actualSha !== asset.sha256 &&
      process.env.TEAVM_ALLOW_UPDATED_HASH !== 'true'
    ) {
      // Upstream teavm.org/playground publishes rolling updates; warn clearly if size looks sane
      // only if user explicitly sets TEAVM_ALLOW_UPDATED_HASH=true, otherwise fail safe.
      throw new Error(
        `SHA-256 mismatch for ${asset.name}: expected ${asset.sha256}, got ${actualSha}. ` +
          `Set TEAVM_ALLOW_UPDATED_HASH=true to accept a newer upstream teavm.org build.`
      );
    }

    const tmpDest = `${dest}.tmp`;
    fs.writeFileSync(tmpDest, buf);
    fs.renameSync(tmpDest, dest);
    if (!quiet) {
      console.log(`[teavm-assets] Verified & cached ${asset.name} (${buf.length} bytes).`);
    }
  }

  return TEAVM_CACHE_DIR;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename)
) {
  ensureTeavmAssets().catch((err) => {
    console.error('[teavm-assets] Error:', err.message);
    process.exit(1);
  });
}
