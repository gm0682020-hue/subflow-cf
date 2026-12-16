# Changelog

> **Language / زبان:** **English** | [**🇮🇷 نسخه فارسی (docs/fa/CHANGELOG.fa.md)**](./docs/fa/CHANGELOG.fa.md)

All notable changes to SubFlow Cloudflare Edition are documented in this file.
This project follows [Semantic Versioning](https://semver.org/).

## [1.2.1-cf.1] - 2026-12-16

### Added
- **Full Upstream `v1.2.1` Feature & Schema Parity (`0015_instant_delivery_trust_clawback.sql`):** Synced database schema (`0000`–`0013` + `0014_cloudflare_storage.sql` + `0015_instant_delivery_trust_clawback.sql`) inside Durable Object SQLite, adding `InstantDeliveryService`, pre-renewal state checkpoints (`renewalCheckpointJson`), Auto-Revoke with non-negative `fraud_clawback`, Soft Reject, SHA-256 duplicate receipt detection, deferred referral payouts, and Telegram bot trust flags.
- **360-Degree User Command Drawer, 6-Group Redesign & Financial Reports:** Ported `@subflow/web-admin` & `@subflow/web-miniapp` `v1.2.1` UI including global clickable user badges + `Ctrl+K` `UserCommandDrawer` (with Telegram Admin promote/demote), `FinancialReportsTab`, Catalog net-profit margin calculator + 1-click 30d preset plans, 3-step panel cards, custom illustrations (`brand-emblem.png`, `overview-hero.webp`, `panels-cluster.webp`), offline `@fontsource/vazirmatn` (`400–700`, `tabular-nums`), and sticky Settings bar (`Ctrl+S`), preserving DO SQLite `.subflow.json.gz` backup & portability tools.
- **Full Editable Telegram Bot Texts (`bot_texts`), Enforced Toggles & Setup Parity:** Exposed 28+ editable customer-facing bot templates with category pills, live search, and 1-click reset (`↺`), enforced `forced_join_enabled` (recheck callback + 15s TTL cache), enforced `payment_card_to_card_enabled` / `payment_wallet_enabled`, replaced hardcoded currency strings with `currency_label`, added `admin_login_attempts` audit logging, and added Telegram webhook auto-registration + initial card/channel setup inside `/setup`.
- **Updated `@subflow/compat` Schema Mapping:** Upgraded bidirectional converter & verifier (`VPS_SCHEMA_VERSION = '0015'`, `CF_SCHEMA_VERSION = '0015'`, cleanly excluding `0014_cloudflare_storage` from VPS `.db` exports) with DO SQLite test coverage (`packages/worker/test/instant-delivery.spec.ts` + `packages/compat/test/compat-roundtrip.spec.ts`).

### Fixed
- **RTL/BiDi Alignment & Responsive Admin Fixes:** Fixed `<SvgProgressBar />` `preserveAspectRatio="none"`, isolated `@username` / `#id` / traffic `UsagePair` from BiDi reversal, aligned `byProvider` progress bars with traffic utilization, compacted `UsersTab` layout, and fixed mobile sidebar hiding & close button.

## [1.1.1-cf.2] - 2026-12-07

### Added
- **One-Click Cross-Platform Automated Installer (`@subflow/installer`):**
  - Added `@subflow/installer` (`npm run install:cf`) and standalone Single Executable Application builder (`npm run build:installer-bin` generating Windows `.exe`, Linux, and macOS executables + [`scripts/install-cf.ps1`](./scripts/install-cf.ps1) / [`scripts/install-cf.sh`](./scripts/install-cf.sh)).
  - Automates Node/Git preflight & clone, Cloudflare `wrangler login` / `whoami`, Telegram Bot `getMe` validation, optional R2 bucket & Cloudflare Pages project provisioning, dynamic `.wrangler.installer.jsonc` deployment, 256-bit secret generation & `wrangler secret bulk` push, Telegram `setWebhook` registration + verification, live HTTP probes, and optional VPS `.db` auto-import via `@subflow/compat`.
  - Updated [`release.yml`](./.github/workflows/release.yml) to compile and attach cross-platform executables (`subflow-cf-installer-windows-x64.exe`, `subflow-cf-installer-linux-x64`, `subflow-cf-installer-macos-arm64`) on tagged releases.
- **Bidirectional VPS ↔ Cloudflare Compatibility & Translation Layer (`@subflow/compat`):**
  - Added `@subflow/compat` (`npm run db:convert`, `npm run db:inspect`) converting seamlessly in both directions between VPS SQLite `.db` / `.db.gz` + `RECEIPTS_DIR` files and Cloudflare DO SQLite `.subflow.json.gz` snapshots.
  - Supports hybrid `node:sqlite` (with WAL sidecar checkpointing) + zero-native `sql.js` WebAssembly fallback, automatic Drizzle `0000`–`0013` schema alignment, `sqlite_sequence` preservation, receipt magic-byte validation/extraction, AES-256-GCM key rotation (`--from-key`/`--to-key`), panel URL rewriting (`--panel-url-map`), and live HTTPS `bridge` migration.
- **Runtime Portability Controls & API (`@subflow/worker` & `@subflow/web-admin`):**
  - Added `GET /api/admin/system/compat/status`, `GET /api/admin/system/compat/export-portable`, and `POST /api/admin/system/compat/rehash-portable` (`scrypt` dual-compatible admin re-hashing) plus live Portability card in Web Admin.

### Fixed
- **Backup & Restore Schema Completeness:** Corrected `BACKUP_TABLE_ORDER` and restore counts to export/restore real `provider_instances` and `campaigns` tables accurately, preserve `sqlite_sequence` autoincrement counters, mirror restored `receipt_blobs` to R2 when configured, and return structured `VPS_SQLITE_CONVERSION_REQUIRED` guidance when raw `.db` files are uploaded directly.
- **Health, Semver, KPI & UX Parity (`1.1.1-cf.2`):** Synced workspace package versions and `WORKER_APP_VERSION` to `1.1.1-cf.2`, fixed `-cf.<N>` prerelease comparison in `compareSemver()`, added cached non-blocking `/internal/health` (`?live=1` explicit probe), local subscription expiry sync using `.returning()` counts (accurate under DO SQLite index writes), `trial_no_purchase` / `has_wallet_balance` segments, document receipt + user stats callbacks in Telegram bot, and Modern Web Mini App UI (`<details>` FAQ, range sliders, `<progress>`, `<dialog>`, `/history`, `BackButton` + haptic feedback).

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
