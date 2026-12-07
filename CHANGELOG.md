# Changelog

> **Language / زبان:** **English** | [**🇮🇷 نسخه فارسی (docs/fa/CHANGELOG.fa.md)**](./docs/fa/CHANGELOG.fa.md)

All notable changes to SubFlow Cloudflare Edition are documented in this file.
This project follows [Semantic Versioning](https://semver.org/).

## [1.1.1-cf.1] - 2026-12-07

### Added
- **Full Cloudflare Workers & Durable Objects (SQLite) Runtime (`@subflow/worker`):**
  - Implemented `SubFlowCoreDO` with custom synchronous `DurableSqliteSession` / `SqliteClient` (`transactionSync`, `.changes` parity, `SQLITE_AUTH` safe PRAGMA handling, and `_cf_*` internal table filtering).
  - Bundled all Drizzle migrations (`0000`–`0013`) plus `0014_cloudflare_storage.sql` (`receipt_blobs`, `backup_snapshots`, persistent `admin_totp_challenges`).
  - Added dual-mode `ReceiptStorage` storing receipt uploads in DO SQLite with automatic optional Cloudflare R2 (`RECEIPTS_BUCKET`) asynchronous mirroring and fallback reads.
  - Replaced disk `.db` backups with gzipped, SHA-256 verified atomic JSON snapshots (`.subflow.json.gz`), Telegram archive delivery, and single-transaction restore.
  - Replaced Node `setInterval` timers with Durable Object `alarm()` + Cron Trigger (`* * * * *`) execution and cooperative 15-message campaign batching.
  - Built pure-ESM QR SVG/PNG encoder (`uqr` + `node:zlib` grayscale PNG), Workers-native SSRF guard (`http-helpers.ts` with pure-TS IPv4/IPv6 CIDR validation and DoH lookup), and DO KV-backed `/setup` lockdown.
- **Dual Frontend Hosting (Workers Static Assets & Cloudflare Pages):**
  - Added edge static asset serving (`env.ASSETS`) handling `/` (Mini App) and `/panel/` or custom `PANEL_DOMAIN` (Web Admin with Vite `base: './'`), immutable caching on `/assets/*`, and dynamic `<style>` SHA-256 CSP enforcement.
  - Configured both `@subflow/web-miniapp` and `@subflow/web-admin` as deployable Cloudflare Pages apps with Service Binding proxy (`BACKEND` -> `subflow` Worker), surface-isolated `functions/`, and auto-synced `_headers`.
- **Cloudflare Runtime Test Suite & CI/CD:**
  - Added `@cloudflare/vitest-plugin` (`workerd`) test suites covering DO SQLite triggers, TOTP persistence, SSRF, accounting/promos/card-pool, receipt uploads, assurance recovery, cooperative alarms, Worker E2E `/setup` lockdown, and Pages Functions proxies.
  - Added GitHub Actions CI, automated Cloudflare Worker + Pages CD workflow (`deploy.yml`), and Release packaging workflow (`release.yml`).

### Parity Included from Upstream SubFlow (`v1.0.0` – `v1.1.1`)
- **Pre-Purchase Notices, Wallet Confirmation Modes & Delivery Inspector (`v1.1.1`):** Per-product/panel pre-purchase notices, `wallet_confirm_mode`, customizable checkout copy templates, and `1×` vs `x{multiplier}` config inspection.
- **Multi-Panel Engine, Per-Provider Trials, Message History & Bilingual UI (`v1.0.0` – `v1.1.0`):** Full support for `solidlayer`, `pasargad`, `sanaei` (`3x-ui`), and `custom_http`, `user_messages` logging, deposits vs. in-app tx ledger split, FAQ management, and live `fa-IR` RTL / `en-US` LTR Web Admin switching.
