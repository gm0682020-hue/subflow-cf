# ساب‌فلو — نسخهٔ Cloudflare Workers، Durable Objects و Pages

> **زبان / Language:** **🇮🇷 فارسی** | [**🇬🇧 English Documentation (README.md)**](./README.md)

[![مستندات انگلیسی](https://img.shields.io/badge/Docs-English%20(README.md)-0f766e)](./README.md)
[![نسخه v1.2.1-cf.1](https://img.shields.io/badge/Release-v1.2.1--cf.1-111827)](./docs/fa/CHANGELOG.fa.md)
[![Cloudflare Workers](https://img.shields.io/badge/Runtime-Cloudflare%20Workers%20%2B%20DO%20SQLite-F38020?logo=cloudflare&logoColor=white)](#معماری-مقایسه-با-نسخه-vps)
[![Cloudflare Pages](https://img.shields.io/badge/Frontend-Workers%20Assets%20%7C%20Cloudflare%20Pages-F38020?logo=cloudflarepages&logoColor=white)](#روشهای-استقرار-روی-کلادفلر)
[![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D22.0.0-339933?logo=node.js&logoColor=white)](#راه‌اندازی-محلی)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](#معماری-مقایسه-با-نسخه-vps)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Security Policy](https://img.shields.io/badge/Security-Policy-0f766e)](./docs/fa/SECURITY.fa.md)

پورت کامل و بومی پروژهٔ **[SubFlow](https://github.com/gm0682020-hue/subflow-public)** برای اجرا روی زیرساخت لبهٔ **Cloudflare Workers**، **Durable Objects SQLite**، **Workers Static Assets** و **Cloudflare Pages**. در این نسخه هیچ نیازی به سرور VPS، Nginx، systemd یا پایگاه‌دادهٔ خارجی وجود ندارد؛ تمام منطق حسابداری، پرداخت کارت‌به‌کارت، ربات تلگرام، مینی‌اپ بدون نشت (Zero-Leak)، پنل مدیریت دوزبانه (فارسی/انگلیسی) و موتور چندپنلی عیناً روی کلادفلر اجرا می‌شوند.

---

## ویژگی‌های کلیدی

- **هستهٔ Serverless یکپارچه (`SubFlowCoreDO`):** اجرای کامل API مبتنی بر Hono، وب‌هوک ربات تلگرام (`grammy`)، دفتر کل کیف‌پول، چرخش هوشمند کارت‌های بانکی، کد تخفیف، بازیابی خودکار سفارش‌ها (`AssuranceService`) و صفحهٔ راه‌اندازی `/setup` داخل Durable Object دارای SQLite (`new_sqlite_classes`).
- **پشتیبانی از چندین پنل و API دلخواه:** سازگاری کامل با **SolidLayer**، **PasarGuard**، **MH-Sanaei (`3x-ui`)** و **Custom HTTP (`custom_http`)** همراه با Circuit Breaker، بررسی سلامت زنده و محافظت در برابر SSRF.
- **همگام‌سازی کامل با نسخهٔ `v1.2.1`:** تحویل‌آنی پیش‌فرض هنگام ارسال رسید (همراه با **ابطال خودکار** بدون منفی‌شدن کیف‌پول `fraud_clawback` و کشف رسیدهای تکراری SHA-256)، پروندهٔ ۳۶۰ درجهٔ کاربر (`Ctrl+K`)، گزارش‌های مالی اختصاصی، و ویرایش بیش از ۲۸ پیام ربات تلگرام (`bot_texts`) با اعمال واقعی عضویت اجباری (`forced_join_enabled`).
- **مینی‌اپ Zero-Leak و پنل مدیریت ۶ گروهی (`FA/EN`):**
  - مینی‌اپ فشردهٔ Preact همراه با فونت آفلاین **Vazirmatn (`400–700`)** بدون نام پنل‌ها، پروتکل‌ها، کلمات فارسی یا CDN خارجی در باندل عمومی.
  - پنل مدیریت دوزبانه با طراحی ۶ گروهی، آرت‌ورک اختصاصی، چارت‌های SVG تراز شده (`tabular-nums`)، گزارش سود و زیان (P&L)، بررسی تصویری رسیدها، تاریخچهٔ پیام‌های هر کاربر، آمار جدول‌های SQLite، ابزار مبدل `@subflow/compat` و بکاپ/بازیابی آنلاین `.subflow.json.gz`.
- **دو الگوی کامل استقرار:**
  - **روش تک‌ورکری (Single Worker + `ASSETS`):** کل سیستم (ربات، API، مینی‌اپ روی `/` و پنل مدیریت روی `/panel/` یا دامنهٔ اختصاصی) تنها با یک دستور روی یک ورکر منتشر می‌شود.
  - **روش تفکیک‌شده (Worker + دو پروژهٔ Cloudflare Pages):** مینی‌اپ و پنل ادمین به‌عنوان دو پروژهٔ مستقل Cloudflare Pages با **Service Binding (`BACKEND`)** به ورکر متصل می‌شوند و مسیرهای ادمین/داخلی میان آن‌ها کاملاً ایزوله می‌ماند.
- **عملکرد کامل بدون نیاز اجباری به R2:** تصاویر رسیدها و اسنپ‌شات‌های بکاپ به‌طور پیش‌فرض داخل جداول `receipt_blobs` و `backup_snapshots` در Durable Object SQLite نگهداری می‌شوند و در صورت فعال‌سازی R2 (`RECEIPTS_BUCKET`) به‌صورت خودکار در R2 نیز آینه می‌شوند.

---

## معماری: مقایسه با نسخهٔ VPS

| بخش | نسخهٔ سرور (`subflow-public`) | نسخهٔ کلادفلر (`subflow-cf`) |
| :--- | :--- | :--- |
| **دیتابیس و تراکنش** | `better-sqlite3` (`WAL`, `BEGIN IMMEDIATE`) | **Durable Object SQLite** (`ctx.storage.sql` + `transactionSync` اتمیک + شبیه‌سازی دقیق `.changes`) |
| **مایگریشن و تریگرها** | اجرای فایل‌های `0000`–`0014` روی دیسک | اجرای `0000`–`0015` (شامل `0014_cloudflare_storage` و `0015_instant_delivery_trust_clawback`) با حفظ کامل تریگرها و قیود `CHECK` |
| **ذخیره‌سازی رسیدها** | پوشهٔ دیسک `RECEIPTS_DIR` (`chmod 600`) | جدول `receipt_blobs` در DO SQLite + آینه‌سازی ناهمزمان اختیاری به **R2** |
| **بکاپ و بازیابی** | فایل `.db` و جایگزینی هنگام ری‌استارت | اسنپ‌شات فشرده و اتمیک **`.subflow.json.gz`** (قابل دانلود، بایگانی تلگرامی و بازیابی آنی) |
| **کارهای زمان‌بندی‌شده** | `setInterval` و تایمرهای `systemd` | **DO `alarm()`** + **Cron Trigger** (`* * * * *`) + ارسال دسته‌ای کمپین (حداکثر ۱۵ پیام در هر تیک) |
| **تولید QR کد** | کتابخانهٔ `qrcode` + جریان‌های `pngjs` | موتور خالص ESM با **`uqr`** و انکودر PNG خاکستری مبتنی بر `node:zlib` + خروجی SVG |
| **احراز هویت و 2FA** | `scryptSync` + Map حافظه برای TOTP | هش سریع **`PBKDF2-SHA256`** (همراه با اعتبارسنجی هش‌های قدیمی `scrypt`) + ذخیرهٔ TOTP در جدول `admin_totp_challenges` |
| **شبکه و محافظ SSRF** | `undici` + پینینگ `node:dns` | `fetch` نیتیو ورکر + اعتبارسنجی خالص IPv4/IPv6/CIDR + تفکیک DNS از طریق Cloudflare DoH |
| **سرو فرانت‌اند و CSP** | Nginx + فایل‌های `.br` | `env.ASSETS` ورکر و/یا `_headers` در Cloudflare Pages با تزریق خودکار هش‌های SHA-256 |

---

## نصب خودکار تک‌فایلی (پیشنهادی برای کامپیوتر شخصی)

فایل اجرایی آمادهٔ سیستم‌عامل خود را از بخش [**آخرین انتشار (GitHub Releases)**](https://github.com/gm0682020-hue/subflow-cf/releases/latest) دانلود و اجرا کنید (`subflow-cf-installer-windows-x64.exe` برای ویندوز، `subflow-cf-installer-linux-x64` برای لینوکس و `subflow-cf-installer-macos-arm64` برای مک). این فایل به‌صورت کاملاً خودکار از طریق ابزار CLI (`wrangler`) به حساب کلادفلر شما متصل می‌شود، توکن ربات تلگرام را راستی‌آزمایی می‌کند، پروژه را بیلد و روی Worker/Pages منتشر می‌کند، تمام کلیدهای رمزنگاری و سکرت‌ها را تولید و تزریق (`wrangler secret bulk`) می‌کند و وب‌هوک تلگرام را ثبت و تست می‌گیرد.

یا از طریق ترمینال با یک دستور اجرا کنید:

```powershell
# ویندوز (PowerShell)
irm https://raw.githubusercontent.com/gm0682020-hue/subflow-cf/main/scripts/install-cf.ps1 | iex
```

```bash
# لینوکس / مک
curl -fsSL https://raw.githubusercontent.com/gm0682020-hue/subflow-cf/main/scripts/install-cf.sh | bash
```

---

## راه‌اندازی محلی

پیش‌نیازها: **Node.js `>= 22.0.0`** و **npm `>= 10`** (به همراه حساب کلادفلر و توکن ربات تلگرام از [`@BotFather`](https://t.me/BotFather)).

```bash
git clone https://github.com/gm0682020-hue/subflow-cf.git
cd subflow-cf
npm ci
npm run typecheck
npm run build
npm run scan
npm test
```

اجرای محلی با Wrangler:

```bash
cp packages/worker/.dev.vars.example packages/worker/.dev.vars
# برای تست ویزارد /setup می‌توانید سکرت‌ها را خالی بگذارید؛
# یا سکرت‌های اجرایی و BOOTSTRAP_ADMIN_* را پر کنید تا مستقیم وارد حالت عملیاتی شود.
npm run dev
```

---

## روش‌های استقرار روی کلادفلر

### روش ۱: استقرار یکپارچه روی یک Worker (پیشنهادی و سریع)

در این حالت همه‌چیز از روی یک ورکر سرو می‌شود (مینی‌اپ در `/`، پنل ادمین در `/panel/` و صفحهٔ راه‌اندازی در `/setup`):

```bash
# تنظیم توکن اولیه برای ورود به ویزارد وب /setup (حداقل ۳۲ کاراکتر):
npx wrangler secret put SETUP_BOOTSTRAP_TOKEN --config packages/worker/wrangler.jsonc

# انتشار ورکر، فایل‌های استاتیک و کلاس Durable Object SQLite:
npm run deploy:worker
```

همچنین اگر به‌جای `/setup` مایل هستید کلیدها را مستقیم از ترمینال وارد کنید، متغیرهای `TELEGRAM_BOT_TOKEN`، `TELEGRAM_WEBHOOK_SECRET`، `WEBHOOK_PATH_SECRET`، `MINIAPP_JWT_SECRET`، `ADMIN_SESSION_SECRET`، `APP_ENCRYPTION_KEY`، `BOOTSTRAP_ADMIN_USERNAME` و `BOOTSTRAP_ADMIN_PASSWORD` را با `wrangler secret put` ست کرده و سپس `npm run deploy:worker` را اجرا کنید.

### روش ۲: جداسازی فرانت‌اندها روی Cloudflare Pages + بک‌اند Worker

برای جداسازی کامل دامنه و محیط اجرای مینی‌اپ و پنل ادمین مشابه تنظیمات Nginx نسخهٔ اصلی:

```bash
# ۱. ابتدا ورکر بک‌اند (با نام subflow) را منتشر کنید:
npm run deploy:worker

# ۲. سپس هر دو پروژهٔ Pages را دیپلوی کنید (اتصال Service Binding از پیش تعریف شده است):
npm run deploy:miniapp-pages
npm run deploy:admin-pages
```

هنگام اتصال دامنه‌های اختصاصی به پروژه‌های Pages، مقادیر `MINIAPP_DOMAIN`، `PANEL_DOMAIN` و `PUBLIC_URL` را در تنظیمات ورکر به‌روز کنید تا اعتبارسنجی `Origin` / `CSRF` و لینک وب‌هوک تلگرام به‌درستی تنظیم شوند. جزئیات کامل در [`docs/fa/DEPLOY.fa.md`](./docs/fa/DEPLOY.fa.md) آمده است.

---

## دستورات ورک‌اسپیس

| دستور | کاربرد |
| :--- | :--- |
| `npm run typecheck` | تولید تایپ‌های کلادفلر (`wrangler types`) و بررسی دقیق تایپ‌های ورکر، تست‌ها، توابع Pages و فرانت‌اندها |
| `npm run build` | بیلد مینی‌اپ و پنل ادمین، همگام‌سازی `dist-assets`، تزریق هش‌های SHA-256 CSP و بیلد آزمایشی ورکر |
| `npm run scan` | کنترل Zero-Leak باندل مینی‌اپ، بررسی سقف حجم فونت و JS Brotli، تطابق هش‌های CSP و نبود سکرت یا ماژول‌های ناسازگار |
| `npm test` | اجرای تست‌های یکپارچه و End-to-End در محیط واقعی `workerd` و Durable Object SQLite |
| `npm run dev` | بیلد فرانت‌اندها و اجرای لوکال `wrangler dev` |
| `npm run deploy:all` | انتشار متوالی ورکر `subflow` و هر دو پروژهٔ Cloudflare Pages (`subflow-miniapp` و `subflow-admin`) |

---

## فهرست مستندات

| سند | زبان | موضوع |
| :--- | :--- | :--- |
| [`docs/CLOUDFLARE.md`](./docs/CLOUDFLARE.md) \| [**فارسی**](./docs/fa/CLOUDFLARE.fa.md) | EN / FA | معماری دقیق Durable Object SQLite، بکاپ `.subflow.json.gz`، R2، Cron/Alarms و سهمیهٔ پلن رایگان/پولی |
| [`docs/DEPLOY.md`](./docs/DEPLOY.md) \| [**فارسی**](./docs/fa/DEPLOY.fa.md) | EN / FA | راهنمای کامل استقرار دستی و اتوماتیک GitHub Actions CI/CD، Pages Service Binding، دامنه اختصاصی و وب‌هوک |
| [`docs/MIGRATION.md`](./docs/MIGRATION.md) \| [**فارسی**](./docs/fa/MIGRATION.fa.md) | EN / FA | لایهٔ ترجمه و تبدیل دوطرفهٔ دیتابیس (`VPS ⇄ Cloudflare`)، استخراج/تزریق رسیدها و پل زندهٔ HTTP |
| [`docs/ADMIN_GUIDE.md`](./docs/ADMIN_GUIDE.md) \| [**فارسی**](./docs/fa/ADMIN_GUIDE.fa.md) | EN / FA | راهنمای بخش‌های پنل مدیریت، گزارش سود و زیان، چرخش کارت، مدیریت پنل‌ها و دستورات `/admin` |
| [`SECURITY.md`](./SECURITY.md) \| [**فارسی**](./docs/fa/SECURITY.fa.md) | EN / FA | سیاست امنیتی، رمزنگاری، احراز هویت دو مرحله‌ای، قفل `/setup` و حفاظت در برابر SSRF |
| [`CHANGELOG.md`](./CHANGELOG.md) \| [**فارسی**](./docs/fa/CHANGELOG.fa.md) | EN / FA | تاریخچهٔ تغییرات و نسخه‌های منتشرشده |
| [`CONTRIBUTING.md`](./CONTRIBUTING.md) \| [**فارسی**](./docs/fa/CONTRIBUTING.fa.md) | EN / FA | اصول ارسال PR، شاخه‌بندی، پیام کامیت‌ها و بررسی‌های پیش از انتشار |

---

## مجوز انتشار

این پروژه تحت مجوز **MIT** منتشر شده است ([`LICENSE`](./LICENSE)).
