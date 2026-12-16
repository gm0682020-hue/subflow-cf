# Cloudflare Architecture Guide

> **Language / زبان:** **English** | [**🇮🇷 مستندات فارسی (CLOUDFLARE.fa.md)**](./fa/CLOUDFLARE.fa.md)

`subflow-cf` is a native edge rebuild of **[SubFlow](https://github.com/gm0682020-hue/subflow-public)** built to run end-to-end on **Cloudflare Workers**, **Durable Objects (SQLite)**, **Workers Static Assets**, and **Cloudflare Pages** without any VPS, reverse proxy, systemd unit, or external database server.

---

## 1. Request Routing & Runtime Topology

```text
Telegram Bot Updates (/wh/<WEBHOOK_PATH_SECRET>) ──┐
Mini App Clients (/ & /api/miniapp/*) ──────────────┼──▶ Worker Entry (src/worker.ts)
Web Admin Operators (/panel/* & /api/admin/*) ──────┤       ├── /assets/*, /panel/assets/* ──▶ env.ASSETS (Immutable Edge Cache)
First-Run Wizard (/setup*) ─────────────────────────┘       └── API / Bot / Dynamic HTML ──────▶ SubFlowCoreDO (DO SQLite + Alarm)

Optional Split Hosting (Cloudflare Pages + Service Bindings):
- Pages: subflow-miniapp ──(BACKEND service binding)──▶ SubFlowCoreDO (/api/miniapp/*, /wh/*, /setup*)
- Pages: subflow-admin   ──(BACKEND service binding)──▶ SubFlowCoreDO (/api/admin/*, /setup*)
```

### Worker Entry (`packages/worker/src/worker.ts`)
- Blocks all `.map` source map requests with HTTP `404`.
- Serves immutable hashed frontend assets (`/assets/*`, `/panel/assets/*`, `/favicon.ico`, `/favicon.svg`) directly at the edge via `env.ASSETS` with `Cache-Control: public, max-age=31536000, immutable` and strict SHA-256 CSP headers (`ADMIN_STYLE_HASHES` / `MINIAPP_STYLE_HASHES`), avoiding unnecessary Durable Object wakeup.
- Forwards API routes, Telegram webhook updates, dynamic HTML shells (with request-aware branding and CSP headers), and `/setup` traffic to the singleton `SubFlowCoreDO` stub (`idFromName('primary')`).
- Bridges Cloudflare Cron Triggers (`* * * * *`) to `stub.runScheduledCron(controller.cron)`.

---

## 2. Durable Object SQLite Storage Engine

### `DurableSqliteClient` & `DurableSqliteSession` (`packages/worker/src/db/durable-sqlite-adapter.ts`)
Upstream SubFlow uses Node `better-sqlite3` with WAL journals and synchronous transactions. On Cloudflare Workers, `SubFlowCoreDO` wraps `ctx.storage.sql` inside an adapter implementing identical semantics:

- **Atomic Transactions (`transactionSync`):** Wraps multi-step wallet debits, card pool rotations, order state transitions, and snapshot restores in `ctx.storage.transactionSync(...)`.
- **`.changes` Parity:** Tracks `rowsWritten` from Cloudflare's SQLite cursor across raw `.prepare().run()` calls and Drizzle ORM mutations so optimistic locking and atomic balance guards behave identically.
- **SQLite Auth/PRAGMA Compatibility:** Intercepts unsupported `PRAGMA` statements on Workers SQLite (`SQLITE_AUTH` safety) and filters internal `_cf_*` tables from schema/table diagnostics.
- **Bundled Migrations & Immutability Triggers:** All SQL migrations (`0000`–`0013`, edge storage additions in `0014_cloudflare_storage.sql`, and instant-delivery/trust schema `0015_instant_delivery_trust_clawback.sql`) are imported as bundled strings via Wrangler `Text` module rules (`*.sql`), preserving foreign keys, `CHECK` constraints, and `audit_logs` immutability triggers (`BEFORE UPDATE` / `BEFORE DELETE`).

### Edge Persistence Schema Additions (`0014_cloudflare_storage.sql`)
1. `receipt_blobs`: Stores validated payment receipt image bytes (JPEG/PNG/WEBP magic-byte verified), MIME type, byte length, and SHA-256 checksum inside DO SQLite.
2. `backup_snapshots`: Stores gzipped, SHA-256 verified atomic JSON snapshots (`.subflow.json.gz`) generated manually or automatically.
3. `admin_totp_challenges`: Replaces ephemeral in-memory TOTP login challenge maps so two-factor verification survives Durable Object eviction or hibernation cleanly.

---

## 3. Receipt Uploads & Optional R2 Mirroring

Implemented in [`packages/worker/src/platform/receipt-storage.ts`](../packages/worker/src/platform/receipt-storage.ts):

- Every uploaded receipt is validated via image magic bytes (`MAX_RECEIPT_BYTES`), hashed with SHA-256, and written synchronously into `receipt_blobs` inside Durable Object SQLite.
- Zero external storage subscriptions are required — receipt upload, Admin Panel review, Telegram channel forwarding, and restore work out of the box on Free and Paid Workers plans.
- If an R2 bucket binding named `RECEIPTS_BUCKET` is configured in `packages/worker/wrangler.jsonc`, `ReceiptStorage` automatically mirrors writes and deletes asynchronously via `ctx.waitUntil(...)` and falls back to R2 reads if a blob is absent from SQLite.

---

## 4. Atomic Snapshot Backup & Restore (`.subflow.json.gz`)

Because Cloudflare Durable Object SQLite does not expose a raw `.db` filesystem path to download or overwrite via `mv`, SubFlow Cloudflare uses portable compressed JSON snapshots:

- **Export:** Serializes all SQLite tables (preserving column order and `Uint8Array` / `Buffer` payloads), compresses with `node:zlib` (`gzip`), computes a SHA-256 digest, persists metadata + payload into `backup_snapshots`, mirrors to R2 (when bound), and optionally uploads to `RECEIPT_ARCHIVE_CHANNEL_ID`.
- **Integrity & Restore:** Accepts `.subflow.json.gz` (or legacy `.json`), validates schema & integrity before mutation, takes a pre-restore safety snapshot, replays migrations if needed, and replaces rows cleanly inside a single `transactionSync`.

---

## 5. Background Jobs: Cron Triggers & DO Alarms

Because Workers do not stay resident with background `setInterval()` loops, periodic work runs through two native edge mechanisms:

1. **Scheduled Cron (`* * * * *`):** Checks pending provider health, subscription synchronization, renewal reminders, trial cleanups, and scheduled snapshot backups.
2. **Durable Object `alarm()`:** Resumes interrupted broadcasts and assurance retries automatically using cooperative batching (**max 15 Telegram messages per tick**) so outbound calls stay well within Cloudflare's per-invocation subrequest limits (`50` on Free, `1000` on Paid) even for large subscriber bases.

---

## 6. Cryptography, QR Generation & SSRF Defense

- **Password Hashing:** `core/security/crypto.ts` defaults to WebCrypto `PBKDF2-SHA256` (`100,000` iterations) for low CPU time inside Workers while continuing to verify legacy `scrypt` hashes cleanly.
- **Zero-Native QR Codes:** Uses pure ESM `uqr` paired with a compact `node:zlib` grayscale PNG encoder and SVG renderer — no `canvas` or native bindings required.
- **SSRF Protection:** Upstream HTTP requests to `solidlayer`, `pasargad`, `sanaei`, and `custom_http` validate target URLs against private IPv4/IPv6 CIDR ranges, inspect DNS resolution via Cloudflare DNS-over-HTTPS, strip sensitive headers on cross-origin redirects, and block non-HTTP schemes.

---

## 7. Cloudflare Free vs. Paid Plan Guidance

| Capability | Workers Free Plan | Workers Paid Plan |
| :--- | :--- | :--- |
| **Durable Objects (SQLite)** | Supported (`new_sqlite_classes`) | Supported with higher storage & request quotas |
| **Receipt Storage (`receipt_blobs`)** | Built-in DO SQLite (R2 optional) | DO SQLite + optional R2 offloading |
| **Subrequests per request/alarm** | 50 max (handled via 15-msg campaign batching & health checks) | 1,000 max (recommended for large multi-panel fleets & big broadcasts) |
| **Cron Triggers** | Included (`* * * * *`) | Included (`* * * * *`) |
| **Cloudflare Pages + Service Bindings** | Included on `subflow-miniapp` & `subflow-admin` | Included with higher Pages build/function quotas |

See [`DEPLOY.md`](./DEPLOY.md) for step-by-step deployment commands.
