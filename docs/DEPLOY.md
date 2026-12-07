# Production Deployment & CI/CD Guide

> **Language / زبان:** **English** | [**🇮🇷 راهنمای کامل فارسی (DEPLOY.fa.md)**](./fa/DEPLOY.fa.md)

This guide covers all production deployment topologies for `subflow-cloudflare`, Cloudflare secrets, custom domains, Telegram webhook activation, optional R2 mirroring, and automated GitHub Actions deployments.

---

## Prerequisites

1. **Node.js `>= 22.0.0`** and **npm `>= 10`**
2. Authenticated **Wrangler CLI**:
   ```bash
   npx wrangler login
   npx wrangler whoami
   ```
3. A Telegram Bot Token from [`@BotFather`](https://t.me/BotFather).

---

## Deployment Topologies

### Topology A: Single Unified Worker (Fastest Setup)
Deploys the API, Telegram webhook handler, Durable Object SQLite database, Mini App (`/`), Admin Panel (`/panel/`), and first-run `/setup` wizard under a single Worker named `subflow`.

1. Verify all builds, scans, and runtime tests pass locally:
   ```bash
   npm ci
   npm run build
   npm run scan
   npm test
   ```
2. Configure secrets (choose **one** initialization strategy):
   - **Option A1 — Interactive Web `/setup` Wizard (Recommended):**
     Set only a strong setup token (`>= 32` characters), then configure everything cleanly through your browser at `https://<your-worker-domain>/setup`:
     ```bash
     npx wrangler secret put SETUP_BOOTSTRAP_TOKEN --config packages/worker/wrangler.jsonc
     ```
   - **Option A2 — Headless CLI Secrets (Skips `/setup` completely):**
     ```bash
     for KEY in \
       TELEGRAM_BOT_TOKEN \
       TELEGRAM_WEBHOOK_SECRET \
       WEBHOOK_PATH_SECRET \
       MINIAPP_JWT_SECRET \
       ADMIN_SESSION_SECRET \
       APP_ENCRYPTION_KEY \
       BOOTSTRAP_ADMIN_USERNAME \
       BOOTSTRAP_ADMIN_PASSWORD
     do
       npx wrangler secret put "$KEY" --config packages/worker/wrangler.jsonc
     done
     ```
3. Deploy the Worker and Durable Object SQLite migrations:
   ```bash
   npm run deploy:worker
   ```

---

### Topology B: Backend Worker + Two Dedicated Cloudflare Pages Frontends
Matches the upstream dual-domain architecture (`app.example.com` for customers, `panel.example.com` for operators) with zero public cross-exposure between surfaces:

- `subflow-miniapp` forwards only `/api/miniapp/*`, `/wh/*`, and `/setup*` to `BACKEND` (`subflow`), blocking `/api/admin/*` and `/internal/*` with HTTP `404`.
- `subflow-admin` forwards only `/api/admin/*` and `/setup*` to `BACKEND` (`subflow`), blocking `/api/miniapp/*`, `/wh/*`, and `/internal/*` with HTTP `404`.

Deploy in order:

```bash
# 1. Deploy the backend Worker first (Service Bindings require the Worker to exist)
npm run deploy:worker

# 2. Create the two Cloudflare Pages projects (first time only)
npx wrangler pages project create subflow-miniapp --production-branch=main
npx wrangler pages project create subflow-admin --production-branch=main

# 3. Deploy both Pages frontends
npm run deploy:miniapp-pages
npm run deploy:admin-pages
```

Verify the Cloudflare Pages Functions bundles locally before deploying:

```bash
(cd packages/web-miniapp && npx wrangler pages functions build --build-output-directory=dist --outfile=/tmp/miniapp-functions.js)
(cd packages/web-admin && npx wrangler pages functions build --build-output-directory=dist --outfile=/tmp/admin-functions.js)
```

---

## Custom Domains & CORS / Origin Alignment

When attaching custom domains (via Cloudflare DNS / Worker Routes / Pages Custom Domains), align these runtime variables so Origin/CSRF checks and Telegram Mini App links match:

| Variable | Example | Purpose |
| :--- | :--- | :--- |
| `ROOT_DOMAIN` | `example.com` | Base domain metadata |
| `MINIAPP_DOMAIN` | `app.example.com` | Allowed customer Mini App host + default asset routing |
| `PANEL_DOMAIN` | `panel.example.com` | Allowed Web Admin host (Worker switches root path `/` to Admin UI when `Host === PANEL_DOMAIN`) |
| `PUBLIC_URL` | `https://app.example.com` | Canonical HTTPS origin for Telegram WebApp buttons & webhook registration |

You can set them via `/setup`, via `vars` in `packages/worker/wrangler.jsonc`, or via `wrangler secret put`.

---

## Telegram Webhook Registration

When using `/setup` or after changing `PUBLIC_URL` / `MINIAPP_DOMAIN`, SubFlow registers the Telegram webhook automatically to:

```text
https://<MINIAPP_DOMAIN_OR_PUBLIC_URL>/wh/<WEBHOOK_PATH_SECRET>
```

You can inspect live webhook status inside Web Admin (**Settings**) or verify via Telegram's Bot API `getWebhookInfo`. Never share `WEBHOOK_PATH_SECRET` or `TELEGRAM_WEBHOOK_SECRET`.

---

## Optional: Cloudflare R2 Mirroring for Receipts & Snapshots

Receipt images and `.subflow.json.gz` snapshots already work 100% inside Durable Object SQLite without R2. To also offload/mirror blobs into R2:

```bash
npx wrangler r2 bucket create subflow-receipts
```

Add the binding to `packages/worker/wrangler.jsonc`:

```jsonc
"r2_buckets": [
  {
    "binding": "RECEIPTS_BUCKET",
    "bucket_name": "subflow-receipts"
  }
]
```

Redeploy with `npm run deploy:worker`. New receipts and snapshots will mirror to R2 asynchronously while retaining SQLite consistency.

---

## Automated GitHub Actions CI/CD

The repository ships with three GitHub Actions workflows under `.github/workflows/`:

1. **`ci.yml`** (runs on push to `main` / `feat/**` / `fix/**` and Pull Requests):
   - Installs dependencies with `npm ci` on Node 22.
   - Runs `npm run typecheck`, `npm run build`, `npm test` (`workerd`), Pages Functions compilation for both frontends, `npm run scan` (zero-leak, Brotli size budget, CSP sync), and tracked repository hygiene scans.
2. **`deploy.yml`** (automated Cloudflare deployment):
   - Triggers manually (`workflow_dispatch`, selectable target: `all`, `worker`, `miniapp-pages`, `admin-pages`) or automatically on `main` when repository variable `CF_DEPLOY_ENABLED` equals `true`.
   - Runs full verification before calling `cloudflare/wrangler-action@v3`.
   - **Required GitHub Repository Secrets:**
     - `CLOUDFLARE_API_TOKEN` (scoped to *Workers Scripts: Edit*, *Cloudflare Pages: Edit*, *Account Settings: Read*)
     - `CLOUDFLARE_ACCOUNT_ID`
   - **Optional GitHub Repository Variable:**
     - `CF_DEPLOY_ENABLED` = `true` (enable automatic CD on pushes to `main`)
3. **`release.yml`** (runs on tags `v*.*.*`):
   - Runs full CI verification, archives clean source tarballs + `SHA256SUMS.txt`, extracts release notes from `CHANGELOG.md`, and publishes a GitHub Release.

---

## Upgrades & Rollback Strategy

1. Export a safety `.subflow.json.gz` snapshot from **Web Admin -> Settings -> Backups** (or send `/backup` via Telegram `/admin`).
2. Pull the latest release tag and deploy:
   ```bash
   git pull origin main
   npm ci
   npm run build
   npm run scan
   npm test
   npm run deploy:all
   ```
3. To roll back a bad Worker release while keeping DO SQLite state intact:
   ```bash
   npx wrangler rollback --config packages/worker/wrangler.jsonc
   ```
   (Or restore an earlier schema state using a downloaded `.subflow.json.gz` snapshot.)
