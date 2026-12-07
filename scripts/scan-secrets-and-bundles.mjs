import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];

function fail(msg) {
  failures.push(msg);
  console.error(`[scan] FAIL: ${msg}`);
}

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

const miniDist = path.join(root, 'packages', 'web-miniapp', 'dist');
const adminDist = path.join(root, 'packages', 'web-admin', 'dist');

if (!fs.existsSync(miniDist) || !fs.existsSync(adminDist)) {
  fail('Frontend dist directories missing; run npm run build first.');
}

// 1. Zero-leak & anti-slop scan on Mini App shipped bundle
const forbiddenMiniTerms = [
  /fa-IR/i,
  /solidlayer/i,
  /pasargad/i,
  /pasarguard/i,
  /3x-ui/i,
  /marzban/i,
  /sanaei/i,
  /\bvless\b/i,
  /\bvmess\b/i,
  /\btrojan\b/i,
  /\bxray\b/i,
  /shadowsocks/i,
  /cdn\.jsdelivr|unpkg\.com|fonts\.googleapis|cdnjs\.cloudflare/i,
  /javascript:/i,
];

for (const file of walkFiles(miniDist)) {
  if (!/\.(html|js|css|svg)$/i.test(file)) continue;
  const content = fs.readFileSync(file, 'utf8');
  for (const re of forbiddenMiniTerms) {
    if (re.test(content)) {
      fail(`Forbidden token ${re} found in Mini App bundle: ${path.relative(root, file)}`);
    }
  }
  if (/[\u0600-\u06FF]/.test(content)) {
    fail(`Hardcoded Persian characters found in Zero-Leak Mini App bundle: ${path.relative(root, file)}`);
  }
  if (/style\s*=/.test(content)) {
    fail(`Inline style= attribute found in Mini App bundle (CSP violation): ${path.relative(root, file)}`);
  }
}

// 2. Font weight & entry JS Brotli budgets + .br/.gz pre-compressed verification
for (const [label, distDir] of [
  ['web-miniapp', miniDist],
  ['web-admin', adminDist],
]) {
  const files = walkFiles(distDir);
  for (const file of files) {
    if (file.endsWith('.woff2')) {
      const kb = fs.statSync(file).size / 1024;
      if (kb >= 40) {
        fail(`${label} font exceeds 40 KB budget: ${path.basename(file)} (${kb.toFixed(1)} KB)`);
      }
    }
    if (/\.(js|css|html)$/i.test(file)) {
      if (!fs.existsSync(`${file}.br`) || !fs.existsSync(`${file}.gz`)) {
        fail(`${label} missing .br or .gz sibling for ${path.basename(file)}`);
      }
    }
  }
}

const miniAssetsDir = path.join(miniDist, 'assets');
if (fs.existsSync(miniAssetsDir)) {
  const entryBrs = fs
    .readdirSync(miniAssetsDir)
    .filter((f) => /^index-.*\.js\.br$/.test(f));
  if (entryBrs.length === 0) {
    fail('Mini App entry JS .js.br bundle missing.');
  }
  for (const f of entryBrs) {
    const kb = fs.statSync(path.join(miniAssetsDir, f)).size / 1024;
    if (kb > 45) {
      fail(`Mini App entry bundle ${f} exceeds 45 KB Brotli budget (${kb.toFixed(2)} KB)`);
    } else {
      console.log(`[scan] Mini App entry Brotli size: ${f} = ${kb.toFixed(2)} KB (budget <= 45 KB)`);
    }
  }
}

// 3. CSP hash sync check
const cspRes = spawnSync(process.execPath, [path.join(root, 'scripts', 'emit-csp-hashes.mjs')], {
  stdio: 'inherit',
});
if (cspRes.status !== 0) {
  fail('CSP SHA-256 verification failed.');
}

// 4. Secret scan in worker config / committed sources
const secretCheckFiles = [
  path.join(root, 'packages', 'worker', 'wrangler.jsonc'),
  path.join(root, 'packages', 'web-miniapp', 'wrangler.jsonc'),
  path.join(root, 'packages', 'web-admin', 'wrangler.jsonc'),
  path.join(root, 'packages', 'worker', '.dev.vars.example'),
];
for (const file of secretCheckFiles) {
  if (!fs.existsSync(file)) continue;
  const txt = fs.readFileSync(file, 'utf8');
  if (/\b\d{8,11}:[A-Za-z0-9_-]{30,}\b/.test(txt)) {
    fail(`Real Telegram Bot Token detected in committed file: ${path.relative(root, file)}`);
  }
}

// 5. Ensure no lingering Node-only files inside worker src
const workerSrc = path.join(root, 'packages', 'worker', 'src');
for (const file of walkFiles(workerSrc)) {
  if (!file.endsWith('.ts')) continue;
  const txt = fs.readFileSync(file, 'utf8');
  if (/from\s+['"]better-sqlite3['"]|from\s+['"]undici['"]|from\s+['"]node:fs['"]/.test(txt)) {
    fail(`Node-only import found in Worker source: ${path.relative(root, file)}`);
  }
}

if (failures.length > 0) {
  process.exit(1);
}
console.log('[scan] ALL CHECKS PASSED (Zero-Leak, Budgets, CSP Hashes, Secrets, Worker Runtime Purity).');
