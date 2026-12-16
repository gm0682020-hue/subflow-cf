# VPS ↔ Cloudflare Bidirectional Migration & Compatibility Guide

> **Language / زبان:** **English** | [**🇮🇷 راهنمای کامل فارسی (MIGRATION.fa.md)**](./fa/MIGRATION.fa.md)

`subflow-cf` includes **`@subflow/compat`** plus built-in Web Admin portability tools so you can switch continuously in **both directions** between upstream VPS (`subflow-public`) and Cloudflare Workers + Durable Objects (`subflow-cf`) without losing users, wallet balances, subscriptions, panel API credentials, `campaigns`, `AUTOINCREMENT` counters, or payment receipt images.

---

## Architecture Compatibility Matrix

| Dimension | Upstream VPS (`subflow-public`) | Cloudflare Edition (`subflow-cf`) | How `@subflow/compat` Bridges It |
| :--- | :--- | :--- | :--- |
| **Database Format** | Binary SQLite `.db` / `.db.gz` (schema `0000`–`0014`) | DO SQLite `.subflow.json.gz` snapshot (`subflow-cf-backup-v1`, `0000`–`0015`) | Lossless schema conversion + old-schema upgrades + exact Drizzle SHA-256 hashes + `sqlite_sequence` parity (excludes CF-only `0014_cloudflare_storage` on export) |
| **Receipt Images** | Files inside `RECEIPTS_DIR` (`image_path`) | Rows in DO SQLite `receipt_blobs` (+ optional R2 mirror) | `vps-to-cf` embeds disk/HTTP receipt bytes into `receipt_blobs`; `cf-to-vps` extracts verified binaries to `--out-receipts-dir` (`0600`) |
| **Admin Passwords** | `scrypt` (`<salt>:<hex>`) | `PBKDF2-SHA256` default **+** legacy `scrypt` verification | Convert your hash anytime inside **Web Admin -> Logs -> Backups** (`scrypt` works on **both**!) or pass `--admin-password user=pass` |
| **At-Rest Crypto** | AES-256-GCM (`v1:iv:tag:cipher`) via `APP_ENCRYPTION_KEY` | Identical AES-256-GCM via `APP_ENCRYPTION_KEY` | Same key works seamlessly; if rotating keys, pass `--from-key` & `--to-key` to re-encrypt `credentials_enc` and `totp_secret_enc` |
| **Panel Endpoints** | May use `http://127.0.0.1:PORT` / `localhost` | Requires public `https://` hosts reachable from Edge | Auto-detects loopback/private hosts and rewrites safely with `--panel-url-map old=new` |
| **Audit Immutability** | `trg_audit_logs_no_update` / `no_delete` triggers | Identical triggers inside DO SQLite | Safely drops/recreates triggers around atomic restore transactions while preserving every historical audit record |

---

## Offline CLI Conversion (`npm run db:convert`)

Build once (`npm run build`), then convert in either direction:

### 1. Inspect Any File Before Converting
```bash
npm run db:inspect -- ./backup.db --receipts-dir ./data/receipts --key "$APP_ENCRYPTION_KEY"
# or inspect a Cloudflare snapshot:
npm run db:inspect -- ./backup.subflow.json.gz --key "$APP_ENCRYPTION_KEY"
```

Checks SQLite `integrity_check`, foreign keys, Drizzle migration count, missing receipt images, `pbkdf2$` vs `scrypt` admin password compatibility, panel `APP_ENCRYPTION_KEY` decryption, and unreachable loopback panel URLs.

### 2. VPS (`app.db`) → Cloudflare (`.subflow.json.gz`)
```bash
npm run db:convert -- vps-to-cf ./data/app.db \
  --receipts-dir ./data/receipts \
  -o ./migrated.subflow.json.gz \
  --panel-url-map http://127.0.0.1:2053=https://xui.example.com
```
If your Cloudflare Worker uses a **different** `APP_ENCRYPTION_KEY` from your VPS:
```bash
npm run db:convert -- vps-to-cf ./data/app.db \
  --receipts-dir ./data/receipts \
  --from-key "$VPS_ENCRYPTION_KEY" \
  --to-key "$CF_ENCRYPTION_KEY" \
  -o ./migrated.subflow.json.gz
```
Upload `migrated.subflow.json.gz` in Cloudflare **Web Admin -> Audit & Logs -> Database & Backups**, or pass `--push-url https://panel.example.com --push-user admin --push-pass "..."` to push directly.

### 3. Cloudflare (`.subflow.json.gz`) → VPS (`app.db` + `RECEIPTS_DIR`)
1. *(Recommended before exporting from Cloudflare)* Open **Web Admin -> Audit & Logs -> Database -> VPS ↔ Cloudflare Portability** and click **Convert to Dual-Compatible (`scrypt`)** once so your current admin password works natively on `subflow-public`.
2. Download **Portable Archive (`.subflow.json.gz`)** and convert to an authentic upstream VPS database:
```bash
npm run db:convert -- cf-to-vps ./subflow-portable.subflow.json.gz \
  -o ./app.db \
  --out-receipts-dir ./data/receipts \
  --panel-url-map https://xui.example.com=http://127.0.0.1:2053
```
*(If an admin still had a `pbkdf2$` hash from Cloudflare, append `--admin-password admin=NewStrongPass123!` to re-hash directly into VPS `scrypt` format during conversion.)*

Upload `./app.db` in VPS Web Admin (**Restore Backup**) or copy `./app.db` + `./data/receipts/*` into your VPS `/var/lib/subflow/` directory (with `TELEGRAM_BOT_TOKEN` & matching `APP_ENCRYPTION_KEY`) and restart `subflow`.

---

## Live One-Command HTTP Bridge (No SSH Needed)

Pull live from an active VPS and restore straight into Cloudflare (automatically fetching receipt images over authenticated HTTPS `/api/admin/receipts/:id/image`!), or vice versa:

```bash
# Live VPS -> Cloudflare:
npm run db:convert -- bridge \
  --direction vps-to-cf \
  --pull-url https://old-vps-panel.example.com \
  --pull-user admin --pull-pass "..." \
  --push-url https://cf-panel.example.com \
  --push-user admin --push-pass "..." \
  -o ./last-vps-to-cf.subflow.json.gz

# Live Cloudflare -> VPS:
npm run db:convert -- bridge \
  --direction cf-to-vps \
  --pull-url https://cf-panel.example.com \
  --pull-user admin --pull-pass "..." \
  --push-url https://vps-panel.example.com \
  --push-user admin --push-pass "..." \
  --out-receipts-dir ./exported-vps-receipts \
  -o ./last-cf-to-vps.db
```

---

## Checklist When Switching Telegram Bot Traffic

After migrating databases in either direction:
1. Ensure both environments share the same `TELEGRAM_BOT_TOKEN` (and `APP_ENCRYPTION_KEY`, unless rotated via `--from-key`/`--to-key`).
2. Cut over webhook / service:
   - Moving to **Cloudflare**: run `/setup` or ensure `PUBLIC_URL` points to your Cloudflare domain so Telegram updates flow to `/wh/<WEBHOOK_PATH_SECRET>`, and stop the old VPS `subflow` service.
   - Moving to **VPS**: start the `subflow` systemd service on your VPS and let it re-register its webhook URL with Telegram.
