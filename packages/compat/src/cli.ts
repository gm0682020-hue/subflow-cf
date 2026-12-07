#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { SubFlowAdminClient, syncLiveBridge } from './bridge.js';
import {
  convertCloudflareToVps,
  convertVpsToCloudflare,
  inspectArtifact,
} from './converter.js';

function printHelp(): void {
  console.log(`subflow-compat — Bidirectional VPS <-> Cloudflare Translator for SubFlow

USAGE:
  subflow-compat inspect <file> [--receipts-dir <dir>] [--key <appEncKey>] [--json]
  subflow-compat vps-to-cf <input.db|.db.gz> -o <out.subflow.json.gz> [options]
  subflow-compat cf-to-vps <input.subflow.json.gz> -o <out.db|.db.gz> [options]
  subflow-compat bridge --direction <vps-to-cf|cf-to-vps> [live HTTP options]

OPTIONS:
  -o, --out <path>                 Output file path
  --receipts-dir <dir>             VPS RECEIPTS_DIR folder containing receipt files (vps-to-cf / inspect)
  --out-receipts-dir <dir>         Directory to extract receipt_blobs into (cf-to-vps)
  --from-key <secret>              Source APP_ENCRYPTION_KEY (when rotating secrets across environments)
  --to-key <secret>                Target APP_ENCRYPTION_KEY
  --key <secret>                   APP_ENCRYPTION_KEY for inspect decrypt check
  --panel-url-map <old=new>        Rewrite upstream panel base_url (repeatable)
  --admin-password <user=pass>     Re-hash CF pbkdf2 admin password into VPS scrypt (repeatable)
  --clear-sessions                 Omit active admin_sessions rows cleanly
  --gzip                           Compress output .db as .db.gz (cf-to-vps)
  --pull-url <url>                 Download input directly from live Admin Panel
  --pull-user <u> --pull-pass <p>  Source panel admin credentials (optional --pull-totp <code>)
  --push-url <url>                 Upload converted output directly to live target Admin Panel
  --push-user <u> --push-pass <p>  Target panel admin credentials (optional --push-totp <code>)
  --no-fetch-receipts              Skip downloading receipt images over HTTP when using --pull-url / bridge
  --dry-run                        Convert & validate without uploading to target
  --json                           Emit machine-readable JSON output
`);
}

function parseArgs(argv: string[]) {
  const positionals: string[] = [];
  const flags = new Map<string, string[]>();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') continue;
    if (!arg.startsWith('-') || arg === '-') {
      positionals.push(arg);
      continue;
    }
    const norm = arg === '-o' ? '--out' : arg === '-h' ? '--help' : arg;
    const eqIdx = norm.indexOf('=');
    if (eqIdx > 0) {
      const k = norm.slice(0, eqIdx);
      const v = norm.slice(eqIdx + 1);
      flags.set(k, [...(flags.get(k) ?? []), v]);
      continue;
    }
    const booleanFlags = new Set(['--help', '--json', '--clear-sessions', '--gzip', '--no-fetch-receipts', '--dry-run']);
    if (booleanFlags.has(norm)) {
      flags.set(norm, ['true']);
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined) {
      throw new Error(`Missing value for flag ${norm}`);
    }
    i++;
    flags.set(norm, [...(flags.get(norm) ?? []), next]);
  }

  const getOne = (k: string): string | undefined => flags.get(k)?.at(-1);
  const getBool = (k: string): boolean => flags.has(k);
  const getPairs = (k: string): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const raw of flags.get(k) ?? []) {
      const idx = raw.indexOf('=');
      if (idx <= 0) {
        throw new Error(`Invalid key=value format for ${k}: ${raw}`);
      }
      out[raw.slice(0, idx)] = raw.slice(idx + 1);
    }
    return out;
  };

  return { positionals, getOne, getBool, getPairs };
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  const cmd = parsed.positionals[0];

  if (!cmd || parsed.getBool('--help')) {
    printHelp();
    process.exit(0);
  }

  const emitJson = parsed.getBool('--json');
  const panelUrlMap = parsed.getPairs('--panel-url-map');
  const resetAdminPasswords = parsed.getPairs('--admin-password');
  const fromEncryptionKey = parsed.getOne('--from-key');
  const toEncryptionKey = parsed.getOne('--to-key');
  const clearSessions = parsed.getBool('--clear-sessions');

  if (cmd === 'inspect') {
    const inputPath = parsed.positionals[1];
    if (!inputPath) throw new Error('Usage: subflow-compat inspect <file>');
    const report = await inspectArtifact({
      inputPath,
      receiptsDir: parsed.getOne('--receipts-dir'),
      appEncryptionKey: parsed.getOne('--key'),
    });
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (cmd === 'vps-to-cf') {
    let inputPath = parsed.positionals[1];
    let inputBytes: Uint8Array | undefined;
    let fetchedReceipts: Map<string, { bytes: Uint8Array; mime: string }> | undefined;

    const pullUrl = parsed.getOne('--pull-url');
    if (pullUrl) {
      const pullUser = parsed.getOne('--pull-user');
      const pullPass = parsed.getOne('--pull-pass');
      if (!pullUser || !pullPass) {
        throw new Error('--pull-url requires --pull-user and --pull-pass');
      }
      const client = new SubFlowAdminClient(pullUrl);
      await client.login(pullUser, pullPass, parsed.getOne('--pull-totp'));
      const dl = await client.downloadBackup();
      inputBytes = dl.bytes;
      if (!parsed.getBool('--no-fetch-receipts')) {
        fetchedReceipts = await client.fetchAllReceiptImages();
      }
    } else if (!inputPath) {
      throw new Error('Provide <input.db> or --pull-url');
    }

    const outPath =
      parsed.getOne('--out') ??
      (inputPath
        ? `${inputPath.replace(/\.(db|sqlite|sqlite3)(\.gz)?$/i, '')}.subflow.json.gz`
        : path.resolve(`subflow-cf-${Date.now()}.subflow.json.gz`));

    const { gzipBytes, filename, report } = await convertVpsToCloudflare({
      inputPath,
      inputBytes,
      outputPath: outPath,
      receiptsDir: parsed.getOne('--receipts-dir'),
      fetchedReceipts,
      fromEncryptionKey,
      toEncryptionKey,
      panelUrlMap,
      clearSessions,
    });

    const pushUrl = parsed.getOne('--push-url');
    let pushResponse: Record<string, unknown> | null = null;
    if (pushUrl && !parsed.getBool('--dry-run')) {
      const pushUser = parsed.getOne('--push-user');
      const pushPass = parsed.getOne('--push-pass');
      if (!pushUser || !pushPass) {
        throw new Error('--push-url requires --push-user and --push-pass');
      }
      const dst = new SubFlowAdminClient(pushUrl);
      await dst.login(pushUser, pushPass, parsed.getOne('--push-totp'));
      pushResponse = await dst.uploadRestoreBackup(gzipBytes, path.basename(outPath || filename));
    }

    console.log(
      JSON.stringify(
        emitJson
          ? { ok: true, outputPath: outPath, report, pushResponse }
          : { ok: true, outputPath: outPath, totalRows: report.totalRows, receiptsEmbedded: report.receiptsEmbeddedOrExtracted, warnings: report.warnings, pushResponse },
        null,
        2,
      ),
    );
    return;
  }

  if (cmd === 'cf-to-vps') {
    let inputPath = parsed.positionals[1];
    let inputBytes: Uint8Array | undefined;

    const pullUrl = parsed.getOne('--pull-url');
    if (pullUrl) {
      const pullUser = parsed.getOne('--pull-user');
      const pullPass = parsed.getOne('--pull-pass');
      if (!pullUser || !pullPass) {
        throw new Error('--pull-url requires --pull-user and --pull-pass');
      }
      const client = new SubFlowAdminClient(pullUrl);
      await client.login(pullUser, pullPass, parsed.getOne('--pull-totp'));
      const dl = await client.downloadPortableArchive();
      inputBytes = dl.bytes;
    } else if (!inputPath) {
      throw new Error('Provide <input.subflow.json.gz> or --pull-url');
    }

    const outPath =
      parsed.getOne('--out') ??
      (inputPath
        ? `${inputPath.replace(/\.subflow\.json(\.gz)?$|\.json(\.gz)?$/i, '')}${parsed.getBool('--gzip') ? '.db.gz' : '.db'}`
        : path.resolve(`subflow-vps-${Date.now()}${parsed.getBool('--gzip') ? '.db.gz' : '.db'}`));

    const outReceiptsDir = parsed.getOne('--out-receipts-dir');
    const { outputBytes, extractedReceipts, report } = await convertCloudflareToVps({
      inputPath,
      inputBytes,
      outputPath: outPath,
      outReceiptsDir,
      fromEncryptionKey,
      toEncryptionKey,
      panelUrlMap,
      resetAdminPasswords,
      clearSessions,
      compressGzip: parsed.getBool('--gzip'),
    });

    const pushUrl = parsed.getOne('--push-url');
    let pushResponse: Record<string, unknown> | null = null;
    if (pushUrl && !parsed.getBool('--dry-run')) {
      const pushUser = parsed.getOne('--push-user');
      const pushPass = parsed.getOne('--push-pass');
      if (!pushUser || !pushPass) {
        throw new Error('--push-url requires --push-user and --push-pass');
      }
      const dst = new SubFlowAdminClient(pushUrl);
      await dst.login(pushUser, pushPass, parsed.getOne('--push-totp'));
      pushResponse = await dst.uploadRestoreBackup(outputBytes, path.basename(outPath));
    }

    console.log(
      JSON.stringify(
        emitJson
          ? { ok: true, outputPath: outPath, outReceiptsDir: outReceiptsDir ?? null, extractedReceiptsCount: extractedReceipts.length, report, pushResponse }
          : { ok: true, outputPath: outPath, outReceiptsDir: outReceiptsDir ?? null, totalRows: report.totalRows, receiptsExtracted: extractedReceipts.length, warnings: report.warnings, pushResponse },
        null,
        2,
      ),
    );
    return;
  }

  if (cmd === 'bridge') {
    const dir = parsed.getOne('--direction');
    if (dir !== 'vps-to-cf' && dir !== 'cf-to-vps') {
      throw new Error('--direction must be vps-to-cf or cf-to-vps');
    }
    const pullUrl = parsed.getOne('--pull-url');
    const pullUser = parsed.getOne('--pull-user');
    const pullPass = parsed.getOne('--pull-pass');
    const pushUrl = parsed.getOne('--push-url');
    const pushUser = parsed.getOne('--push-user');
    const pushPass = parsed.getOne('--push-pass');

    if (!pullUrl || !pullUser || !pullPass) {
      throw new Error('bridge requires --pull-url, --pull-user, and --pull-pass');
    }
    if (!parsed.getBool('--dry-run') && (!pushUrl || !pushUser || !pushPass)) {
      throw new Error('bridge requires --push-url, --push-user, and --push-pass (unless --dry-run)');
    }

    const res = await syncLiveBridge({
      direction: dir,
      source: {
        baseUrl: pullUrl,
        username: pullUser,
        password: pullPass,
        totpCode: parsed.getOne('--pull-totp'),
      },
      target: {
        baseUrl: pushUrl || pullUrl,
        username: pushUser || pullUser,
        password: pushPass || pullPass,
        totpCode: parsed.getOne('--push-totp'),
      },
      receiptsDir: parsed.getOne('--receipts-dir'),
      outReceiptsDir: parsed.getOne('--out-receipts-dir'),
      outBackupPath: parsed.getOne('--out'),
      fetchReceiptsOverHttp: !parsed.getBool('--no-fetch-receipts'),
      fromEncryptionKey,
      toEncryptionKey,
      panelUrlMap,
      resetAdminPasswords,
      clearSessions,
      dryRun: parsed.getBool('--dry-run'),
    });

    console.log(JSON.stringify(res, null, 2));
    return;
  }

  throw new Error(`Unknown command: ${cmd}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
