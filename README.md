# SubFlow — Cloudflare Workers, Durable Objects & Pages Edition

> **Language / زبان:** **English** | [**🇮🇷 مستندات کامل فارسی (README.fa.md)**](./README.fa.md)

[![Persian README](https://img.shields.io/badge/Docs-%D9%81%D8%A7%D8%B1%D8%B3%DB%8C%20(README.fa.md)-0f766e)](./README.fa.md)
[![Release v1.2.1-cf.1](https://img.shields.io/badge/Release-v1.2.1--cf.1-111827)](./CHANGELOG.md)
[![Cloudflare Workers](https://img.shields.io/badge/Runtime-Cloudflare%20Workers%20%2B%20DO%20SQLite-F38020?logo=cloudflare&logoColor=white)](#architecture-vps-vs-cloudflare-edge)
[![Cloudflare Pages](https://img.shields.io/badge/Frontend-Workers%20Assets%20%7C%20Cloudflare%20Pages-F38020?logo=cloudflarepages&logoColor=white)](#deployment-options)
[![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D22.0.0-339933?logo=node.js&logoColor=white)](#local-development)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](#architecture-vps-vs-cloudflare-edge)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Security Policy](https://img.shields.io/badge/Security-Policy-0f766e)](./SECURITY.md)

Edge-native rebuild of **[SubFlow](https://github.com/gm0682020-hue/subflow-public)** engineered to run end-to-end on **Cloudflare Workers**, **Durable Objects with SQLite storage**, **Workers Static Assets**, and **Cloudflare Pages** — eliminating VPS, Nginx, systemd, and external databases while preserving full feature, accounting, security, and UI parity.

---

## Core Capabilities

- **Zero-VPS Serverless Core (`SubFlowCoreDO`):** Executes the complete Hono API, Telegram Webhook Bot (`grammy`), atomic SQLite wallet ledger, card pool rotation, promo engine, receipt storage, provisioning assurance, and web `/setup` inside a SQLite-backed Durable Object (`new_sqlite_classes`).
- **Full `v1.2.1` Upstream Parity (`0015` Schema):** Includes default **Instant Delivery** on receipt upload across purchases and renewals (`renewalCheckpointJson`), **Auto-Revoke** with non-negative `fraud_clawback`, **Soft Reject**, duplicate SHA-256 receipt blocking, clickable **360° User Command Drawer (`Ctrl+K`)**, dedicated **Financial Reports**, 6-group redesigned Web Admin with offline **`Vazirmatn`** (`400–700`, `tabular-nums`) and bespoke artwork, plus **28+ editable `bot_texts`**, enforced `forced_join_enabled`, and `@subflow/compat` bidirectional VPS ↔ Cloudflare conversion.
- **Multi-Panel & Custom REST Engine:** Full compatibility with **SolidLayer**, **PasarGuard**, **MH-Sanaei (`3x-ui`)**, and **Custom HTTP (`custom_http`)** adapters, including circuit breakers, automatic retries, quota/link synchronization, and SSRF protection.
- **Zero-Leak Mini App & Bilingual Web Admin (`FA/EN`):**
  - Preact Mini App (`<= 45 KB` Brotli entry budget) with zero upstream protocol names, brand leakage, inline styles, or third-party CDNs in unauthenticated bundles.
  - RTL Persian & LTR English Admin Dashboard with KPIs, P&L ledger, receipt review lightbox, per-user message logs, SQLite diagnostics, and `.subflow.json.gz` backup/restore.
- **Dual Deployment Topology:**
  - **Single-Worker Mode:** Serves the API, Telegram webhook, Mini App (`/`), Web Admin (`/panel/` or custom `PANEL_DOMAIN`), and `/setup` from one Worker deployment via `env.ASSETS`.
  - **Worker + Cloudflare Pages Mode:** Separates Mini App and Admin into two dedicated Cloudflare Pages projects communicating with the backend Worker via Cloudflare **Service Bindings** (`BACKEND`) with per-surface path isolation and `_headers` CSP enforcement.
- **R2-Optional Storage:** Receipt uploads and backups run completely inside Durable Object SQLite (`receipt_blobs` and `backup_snapshots`) on standard Free/Paid plans, and automatically mirror to **Cloudflare R2** (`RECEIPTS_BUCKET`) if bound.

---

## Architecture: VPS vs. Cloudflare Edge

| **Component** | **Upstream VPS (`subflow-public`)** | **Cloudflare Edition (`subflow-cf`)** |
| :--- | :--- | :--- |
| **Database & Transactions** | `better-sqlite3` (`WAL`, `BEGIN IMMEDIATE`) | **Durable Object SQLite** (`ctx.storage.sql` + `transactionSync` + `.changes` adapter) |
| **Migrations & Triggers** | Drizzle `0000`–`0014` on disk `.db` | Drizzle `0000`–`0015` (`0014_cloudflare_storage` + `0015_instant_delivery_trust_clawback`) bundled via Wrangler `Text` rules with triggers intact |
| **Receipt Images** | Local disk `RECEIPTS_DIR` (`chmod 600`) | DO SQLite `receipt_blobs` (with optional **Cloudflare R2** async mirroring) |
| **Backups & Restore** | `.db` file backup & swap scheduler | Atomic compressed `.subflow.json.gz` snapshot export, Telegram archive & single-tx restore |
| **Background Loops** | `setInterval` (20s / 30m) + `systemd` timers | **DO `alarm()`** + **Cron Triggers** (`* * * * *`) + 15-msg cooperative broadcast batching |
| **QR Code Generation** | `qrcode` + `pngjs` streams | Pure ESM **`uqr`** + lightweight lossless grayscale PNG (`node:zlib`) & SVG |
| **Auth & 2FA State** | `scryptSync` + in-memory TOTP Map | Fast `PBKDF2-SHA256` (with legacy `scrypt` verification) + persistent `admin_totp_challenges` table |
| **HTTP Client & SSRF** | `undici` + `node:dns` pinning | Native Worker `fetch` + pure-TS CIDR/IPv6 validation + Cloudflare DoH lookup |
| **Static Delivery & CSP** | Nginx + `.br` files + `nginx.conf` | Workers Static Assets (`ASSETS`) **and/or** Cloudflare Pages `_headers` + auto-emitted SHA-256 CSP |

---

## Quick Start

### One-Click Automated Installer (Recommended)

Download the standalone installer executable for your OS from the [**Latest GitHub Release**](https://github.com/gm0682020-hue/subflow-cf/releases/latest) (`subflow-cf-installer-windows-x64.exe`, `subflow-cf-installer-linux-x64`, or `subflow-cf-installer-macos-arm64`) — it signs in via Wrangler CLI, verifies your Telegram Bot Token, builds everything, creates optional R2 / Cloudflare Pages projects, generates and uploads all cryptographic secrets (`wrangler secret bulk`), registers your Telegram webhook, and verifies the live endpoints automatically.

Or run directly with one command:

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/gm0682020-hue/subflow-cf/main/scripts/install-cf.ps1 | iex
```

```bash
# Linux / macOS
curl -fsSL https://raw.githubusercontent.com/gm0682020-hue/subflow-cf/main/scripts/install-cf.sh | bash
```

### Prerequisites

- **Node.js `>= 22.0.0`** and **npm `>= 10`**
- A **Cloudflare account** (Workers Free or Paid; Durable Objects SQLite is included on Free plans too)
- A Telegram Bot Token from [`@BotFather`](https://t.me/BotFather)

### Local Development

```bash
git clone https://github.com/gm0682020-hue/subflow-cf.git
cd subflow-cf
npm ci
npm run typecheck
npm run build
npm run scan
npm test
```

Run locally with Wrangler:

```bash
cp packages/worker/.dev.vars.example packages/worker/.dev.vars
# Either leave secrets empty to test the /setup web wizard,
# or fill TELEGRAM_BOT_TOKEN, secrets, and BOOTSTRAP_ADMIN_* to boot directly.
npm run dev
```

When running without runtime secrets, open `http://127.0.0.1:8787/` to be redirected to `/setup`. Once configured and locked, `/setup` returns HTTP `404`, `/` serves the Mini App, and `/panel/` serves the Web Admin dashboard.

---

## Deployment Options

### Option 1: Single Unified Worker (Recommended)

Deploy everything (API, Telegram Bot Webhook, DO SQLite, Mini App, and Admin Panel) in one command:

```bash
# Set a bootstrap token to configure via the encrypted /setup wizard (min 32 chars):
npx wrangler secret put SETUP_BOOTSTRAP_TOKEN --config packages/worker/wrangler.jsonc

# Deploy Worker + static assets + Durable Object migrations:
npm run deploy:worker
```

Alternatively, pre-set all secrets via `wrangler secret put` (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `WEBHOOK_PATH_SECRET`, `MINIAPP_JWT_SECRET`, `ADMIN_SESSION_SECRET`, `APP_ENCRYPTION_KEY`, `BOOTSTRAP_ADMIN_USERNAME`, `BOOTSTRAP_ADMIN_PASSWORD`) to boot straight into runtime mode without `/setup`.

### Option 2: Dedicated Cloudflare Pages + Backend Worker

For domain-isolated hosting matching the upstream Nginx split (`app.example.com` and `panel.example.com`):

```bash
# 1. Deploy the backend Worker first (named "subflow" in wrangler.jsonc)
npm run deploy:worker

# 2. Deploy both Pages frontends (already pre-wired with Service Binding BACKEND -> subflow)
npm run deploy:miniapp-pages
npm run deploy:admin-pages
```

Set `MINIAPP_DOMAIN`, `PANEL_DOMAIN`, and `PUBLIC_URL` on the backend Worker when binding custom domains so Origin/CSRF validation and Telegram webhook URLs align. See [`docs/DEPLOY.md`](./docs/DEPLOY.md) for full details.

---

## Available Scripts

| Command | Description |
| :--- | :--- |
| `npm run typecheck` | Generates `worker-configuration.d.ts` and runs strict `tsc` across Worker, tests, Pages Functions, Mini App, and Admin. |
| `npm run build` | Builds Mini App and Admin frontends, syncs Worker static assets, injects exact `<style>` SHA-256 CSP hashes, and runs `wrangler deploy --dry-run`. |
| `npm run scan` | Enforces Mini App zero-leak checks, `< 40 KB` font & `<= 45 KB` Brotli entry budgets, CSP hash sync, and secret/Node-import hygiene. |
| `npm test` | Runs Vitest integration & E2E tests inside Miniflare/`workerd` against real Durable Object SQLite & `ASSETS`. |
| `npm run dev` | Builds frontends cleanly and launches local `wrangler dev`. |
| `npm run deploy:worker` | Builds frontends + Worker and deploys `subflow` to Cloudflare Workers. |
| `npm run deploy:miniapp-pages` | Builds and deploys `packages/web-miniapp/dist` to Cloudflare Pages (`subflow-miniapp`). |
| `npm run deploy:admin-pages` | Builds and deploys `packages/web-admin/dist` to Cloudflare Pages (`subflow-admin`). |
| `npm run deploy:all` | Deploys Worker and both Cloudflare Pages projects sequentially. |

---

## Documentation Index

| Document | Language | Focus |
| :--- | :--- | :--- |
| [`README.fa.md`](./README.fa.md) | Persian | Complete Persian project overview, architecture, and deployment guide |
| [`docs/CLOUDFLARE.md`](./docs/CLOUDFLARE.md) ([فارسی](./docs/fa/CLOUDFLARE.fa.md)) | EN / FA | Durable Object SQLite adapter, R2 mirroring, Alarms/Cron, Free vs. Paid quotas |
| [`docs/DEPLOY.md`](./docs/DEPLOY.md) ([فارسی](./docs/fa/DEPLOY.fa.md)) | EN / FA | Production Wrangler deploy, Pages Service Bindings, Custom Domains, GitHub CI/CD |
| [`docs/MIGRATION.md`](./docs/MIGRATION.md) ([فارسی](./docs/fa/MIGRATION.fa.md)) | EN / FA | Continuous VPS ↔ Cloudflare database translator, receipt migration & live HTTP bridge |
| [`docs/ADMIN_GUIDE.md`](./docs/ADMIN_GUIDE.md) ([فارسی](./docs/fa/ADMIN_GUIDE.fa.md)) | EN / FA | Admin control panel, P&L ledger, multi-panel setup, `/admin`, `.subflow.json.gz` backups |
| [`SECURITY.md`](./SECURITY.md) ([فارسی](./docs/fa/SECURITY.fa.md)) | EN / FA | Security boundaries, PBKDF2/scrypt, TOTP, CSP hashes, SSRF & setup lockdown |
| [`CHANGELOG.md`](./CHANGELOG.md) ([فارسی](./docs/fa/CHANGELOG.fa.md)) | EN / FA | Version history and Cloudflare migration changelog |
| [`CONTRIBUTING.md`](./CONTRIBUTING.md) ([فارسی](./docs/fa/CONTRIBUTING.fa.md)) | EN / FA | Branch workflow, quality gates, and contribution guidelines |

---

## License

MIT — see [`LICENSE`](./LICENSE).
