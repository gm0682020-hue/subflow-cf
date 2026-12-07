import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const req = createRequire(import.meta.url);
const esbuild = req('esbuild');
const postjectBin = req.resolve('postject/dist/cli.js');

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcEntry = path.join(pkgDir, 'src', 'cli.ts');
const workDir = path.join(pkgDir, 'sea-build');
const outDir = path.join(pkgDir, 'dist-bin');

fs.mkdirSync(workDir, { recursive: true });
fs.mkdirSync(outDir, { recursive: true });

const argPlatform = process.argv.find((a) => a.startsWith('--platform='))?.split('=')[1];
const argArch = process.argv.find((a) => a.startsWith('--arch='))?.split('=')[1];

const targetPlatform = argPlatform ?? process.platform;
const targetArch = argArch ?? process.arch;

const ext = targetPlatform === 'win32' ? '.exe' : '';
const osLabel =
  targetPlatform === 'win32'
    ? 'windows'
    : targetPlatform === 'darwin'
      ? 'macos'
      : 'linux';
const outBin = path.join(outDir, `subflow-cf-installer-${osLabel}-${targetArch}${ext}`);

const bundlePath = path.join(workDir, 'installer-bundle.cjs');
const seaConfigPath = path.join(workDir, 'sea-config.json');
const blobPath = path.join(workDir, 'sea-prep.blob');

// 1. Bundle TypeScript installer into a single CommonJS file cleanly for Node SEA
await esbuild.build({
  entryPoints: [srcEntry],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: bundlePath,
  minify: true,
  sourcemap: false,
});

// 2. Build Single Executable Preparation blob
fs.writeFileSync(
  seaConfigPath,
  JSON.stringify(
    {
      main: bundlePath,
      output: blobPath,
      disableExperimentalSEAWarning: true,
      useCodeCache: false,
    },
    null,
    2,
  ),
);

execFileSync(process.execPath, ['--experimental-sea-config', seaConfigPath], {
  stdio: 'inherit',
});

// 3. Copy host Node binary cleanly & inject NODE_SEA_BLOB
fs.copyFileSync(process.execPath, outBin);

// Strip PE Security Directory (Authenticode signature) on Windows so postject does not warn
function stripWindowsPeSignature(pePath) {
  const buf = fs.readFileSync(pePath);
  if (buf.readUInt16LE(0) !== 0x5a4d) return; // MZ
  const peOffset = buf.readUInt32LE(0x3c);
  if (buf.readUInt32LE(peOffset) !== 0x00004550) return; // PE\0\0
  const magic = buf.readUInt16LE(peOffset + 24);
  // IMAGE_DIRECTORY_ENTRY_SECURITY is index 4
  const dataDirOffset = magic === 0x20b ? peOffset + 24 + 112 : peOffset + 24 + 96;
  const secEntryOffset = dataDirOffset + 4 * 8;
  const sigOffset = buf.readUInt32LE(secEntryOffset);
  const sigSize = buf.readUInt32LE(secEntryOffset + 4);
  if (sigOffset > 0 && sigSize > 0 && sigOffset + sigSize <= buf.length) {
    buf.writeUInt32LE(0, secEntryOffset);
    buf.writeUInt32LE(0, secEntryOffset + 4);
    const next = sigOffset + sigSize === buf.length ? buf.subarray(0, sigOffset) : buf;
    fs.writeFileSync(pePath, next);
  }
}

if (process.platform === 'win32') {
  stripWindowsPeSignature(outBin);
} else if (process.platform === 'darwin') {
  try {
    execFileSync('codesign', ['--remove-signature', outBin], { stdio: 'inherit' });
  } catch {
    // ignore if codesign unavailable
  }
}

const postjectArgs = [
  postjectBin,
  outBin,
  'NODE_SEA_BLOB',
  blobPath,
  '--sentinel-fuse',
  'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
  '--overwrite',
];
if (process.platform === 'darwin') {
  postjectArgs.push('--macho-segment-name', 'NODE_SEA');
}

execFileSync(process.execPath, postjectArgs, { stdio: 'inherit' });

if (process.platform === 'darwin') {
  try {
    execFileSync('codesign', ['--sign', '-', outBin], { stdio: 'inherit' });
  } catch {
    // ignore ad-hoc signing failures
  }
} else if (process.platform !== 'win32') {
  fs.chmodSync(outBin, 0o755);
}

console.log(`[build-sea] Standalone executable built: ${outBin}`);
