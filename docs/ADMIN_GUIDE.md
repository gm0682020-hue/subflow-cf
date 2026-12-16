# Web Admin Panel & Operator Guide

> **Language / زبان:** **English** | [**🇮🇷 راهنمای کامل فارسی (ADMIN_GUIDE.fa.md)**](./fa/ADMIN_GUIDE.fa.md)

This guide covers everyday administration, multi-panel configuration, financial P&L monitoring, `.subflow.json.gz` snapshot backups, and Telegram `/admin` operations inside `subflow-cf`.

---

## 1. Initial Setup, Live Branding & Bilingual Mode

- **First-Run `/setup` Checklist:** Configures Telegram Bot credentials, webhook path secrets, signing keys, bootstrap admin credentials, optional panels, and archives channels cleanly inside Durable Object storage before locking `/setup` to HTTP `404`.
- **In-Panel 6-Step Setup Checklist (`Settings`):** Tracks live brand identity, connected panel health, catalog items, active bank card, Telegram channels, and free trial state.
- **Zero-Restart Live Branding:** Edit brand name (`APP_NAME` / live settings), admin title, username prefix (`USERNAME_PREFIX`), mini-app copy templates, currency label, and quick wallet preset amounts dynamically in Settings.
- **Bilingual Web Admin (`EN / فارسی`):** Instant RTL Persian (`fa-IR`) and LTR English (`en-US`) mode switch in the top header with automatic direction (`dir="rtl"` / `dir="ltr"`) and theme (`dark` / `light`) persistence.
- **Version & Release Checker:** Queries releases from `gm0682020-hue/subflow-cf` and displays whether an edge deploy (`npm run deploy:all`) is available.

---

## 2. Multi-Panel Engine & Custom HTTP Adapters

Inside **Panels & APIs**, operators can add, clone, pause (Kill Switch), and live-test multiple upstream VPN backends simultaneously:

- **SolidLayer & PasarGuard:** Dedicated credential forms supporting API Key / JWT auth and group/tag mapping.
- **MH-Sanaei (`3x-ui`):** Supports token or username/password authentication, automatic subscription URL (`subURI`) discovery via `/panel/api/setting/all`, and inbound selection via `/panel/api/inbounds/options`.
- **Custom HTTP (`custom_http`):** Generic REST adapter supporting Bearer, custom header, query parameter, Basic auth, and token/cookie login flows, plus configurable endpoint templates and JSON `dot-path` extractors.
- **Live Telemetry & SSRF Protection:** Displays panel latency and online status while validating every endpoint through DNS-over-HTTPS resolution and CIDR blocking before outbound calls leave Cloudflare.

---

## 3. Financial Overview, P&L & Receipt Processing

- **Sales, P&L & Financial Reports (`Overview` / `Financial Reports`):** Calculates gross sales, estimated upstream cost (`costPriceToman`), promo discounts, referral commissions, and net profit — separating customer purchases from internal/admin test provisions.
- **Deposit Receipts & Instant Delivery (`Receipts`):** High-speed lightbox with zoom/rotation reading receipts from DO SQLite (`receipt_blobs`) or R2 fallback, duplicate SHA-256 indicators, instant-delivery **Auto-Revoke** (with non-negative `fraud_clawback`) or **Soft Reject**, full approvals, and underpayment adjustments.
- **Transactions Split & Safe Delete:** Separates external deposits/top-ups from internal wallet debits/purchases, supports CSV export, and provides audited transaction removal with optional wallet balance adjustment.
- **Catalog, Margin Calculator & Bulk Pricing (`Catalog`):** Define products, durations, traffic limits, net profit margin preview, 1-click 30d preset plans, upstream panel targets, pre-purchase notices (`prePurchaseMessageFa`), multiplier notes, and bulk percentage price previews.

---

## 4. Customers, Subscriptions, Trials & Marketing

- **360° User Command Drawer (`Users & Configs`, `Ctrl+K`):** Click any subscriber badge across tabs to review receipts, toggle/reset/resend configs, rollback renewals, adjust balances, inspect `user_messages`, or promote/demote Telegram admins.
- **Full Editable Bot Texts & Enforced Toggles (`Bot Texts`):** Search, filter, and reset 28+ customer-facing bot messages (`forced_join_*`, `payment_methods_disabled`, `trial_*`, `reminder_*`, `receipt_*`, etc.) while enforcing `forced_join_enabled` and payment toggles live.
- **Per-Provider Free Trials:** Configure global per-user trial limits plus independent per-panel rules (quotas, volume, days, labels, target service).
- **Referral System & Promo Codes:** Set global or per-referrer commission percentages (first deposit or recurring) and issue promo codes restricted by user, referrer, first-order status, or product.
- **Cooperative Broadcast Campaigns:** Compose Telegram HTML broadcasts with live safety preview; Durable Object Alarms dispatch batches of **15 messages per tick** reliably across Cloudflare execution limits.
- **Dynamic FAQ Manager:** Manage up to 20 store-specific FAQ items exposed consistently inside both the Telegram bot and Compact Mini App.

---

## 5. Snapshots, Diagnostics & Telegram `/admin` Command Center

- **SQLite Inspector & Atomic Snapshots (`Settings -> Backups`):** Inspect row counts per table and live Durable Object SQLite database size (`databaseSizeBytes`). Export verified `.subflow.json.gz` snapshots, dispatch archives to your configured Telegram channel, or perform an atomic single-transaction restore with automatic pre-restore safety capture.
- **Channel-Based Receipt Queue:** Forward payment receipts into a private admin Telegram channel for one-tap verification, adjustment, or rejection without cluttering personal chats.
- **Telegram `/admin` Command:** Access live revenue/P&L summaries, pending receipts, Assurance failed-order retries, user lookup & gifting, panel Kill Switches, and instant `.subflow.json.gz` backups directly inside Telegram.
