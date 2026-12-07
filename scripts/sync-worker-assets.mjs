import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workerAssetsDir = path.join(root, 'packages', 'worker', 'dist-assets');

const targets = [
  {
    name: 'miniapp',
    src: path.join(root, 'packages', 'web-miniapp', 'dist'),
    dst: path.join(workerAssetsDir, 'miniapp'),
  },
  {
    name: 'admin',
    src: path.join(root, 'packages', 'web-admin', 'dist'),
    dst: path.join(workerAssetsDir, 'admin'),
  },
];

function copyFilteredDir(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyFilteredDir(srcPath, dstPath);
      continue;
    }
    if (!entry.isFile()) continue;
    if (
      entry.name.endsWith('.map') ||
      entry.name.endsWith('.br') ||
      entry.name.endsWith('.gz') ||
      entry.name === '_headers' ||
      entry.name === '_redirects'
    ) {
      continue;
    }
    fs.copyFileSync(srcPath, dstPath);
  }
}

fs.rmSync(workerAssetsDir, { recursive: true, force: true });
fs.mkdirSync(workerAssetsDir, { recursive: true });

for (const target of targets) {
  if (!fs.existsSync(target.src)) {
    throw new Error(`Missing built frontend dist directory: ${target.src}`);
  }
  copyFilteredDir(target.src, target.dst);
  console.log(`[sync-worker-assets] Synced ${target.name} -> ${path.relative(root, target.dst)}`);
}
