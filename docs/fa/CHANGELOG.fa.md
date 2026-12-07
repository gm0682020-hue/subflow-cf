# تاریخچهٔ تغییرات (`docs/fa/CHANGELOG.fa.md`)

> **زبان / Language:** **🇮🇷 فارسی** | [**🇬🇧 English Changelog (CHANGELOG.md)**](../../CHANGELOG.md)

تمامی تغییرات مهم پروژهٔ `subflow-cloudflare` بر اساس استاندارد [Semantic Versioning](https://semver.org/) در این فایل ثبت می‌شوند.

## [1.1.1-cf.1] - 2026-12-07

### افزوده شده
- **هستهٔ بومی Cloudflare Workers و Durable Objects (SQLite) (`@subflow/worker`):**
  - پیاده‌سازی `SubFlowCoreDO` همراه با آداپتور همگام `DurableSqliteSession` / `SqliteClient` (`transactionSync` اتمیک، دقت `.changes`، سازگاری `PRAGMA` با محدودیت‌های Workers SQLite و فیلتر جدول‌های داخلی `_cf_*`).
  - باندل تمام مایگریشن‌های Drizzle (`0000`–`0013`) به‌علاوهٔ مایگریشن اختصاصی کلادفلر `0014_cloudflare_storage.sql` (`receipt_blobs`، `backup_snapshots` و جدول پایدار `admin_totp_challenges`).
  - پیاده‌سازی ذخیرهٔ دوحالتهٔ رسیدها (`ReceiptStorage`) با نگهداری پیش‌فرض در DO SQLite و آینه‌سازی ناهمزمان اختیاری به Cloudflare R2 (`RECEIPTS_BUCKET`).
  - جایگزینی بکاپ فایلی `.db` با اسنپ‌شات‌های فشرده و اتمیک `.subflow.json.gz` همراه با کنترل SHA-256، ارسال به کانال بایگانی و بازیابی در یک تراکنش.
  - جایگزینی حلقه‌های `setInterval` نود با **DO `alarm()`** و **Cron Trigger (`* * * * *`)** و ارسال دسته‌ای کمپین‌ها (حداکثر ۱۵ پیام در هر تیک).
  - تولیدگر تمام‌ESM بارکد QR (`uqr` + انکودر PNG خاکستری مبتنی بر `node:zlib` و SVG)، محافظ SSRF سازگار با ورکر (`http-helpers.ts`) و قفل‌گذاری ویزارد `/setup` در حافظهٔ پایدار DO.
- **میزبانی دوگانهٔ فرانت‌اند (Workers Static Assets و Cloudflare Pages):**
  - سرو فایل‌های ایستا از طریق `env.ASSETS` روی `/` (مینی‌اپ) و `/panel/` یا دامنهٔ اختصاصی `PANEL_DOMAIN` (پنل ادمین) با کش `immutable` و تزریق خودکار هش‌های SHA-256 CSP.
  - پیکربندی مستقل پروژه‌های Cloudflare Pages (`@subflow/web-miniapp` و `@subflow/web-admin`) با توابع Service Binding (`BACKEND -> subflow`) و همگام‌سازی خودکار `_headers`.
- **تست‌های محیط `workerd` و خطوط استقرار CI/CD:**
  - افزودن تست‌های یکپارچه و End-to-End مبتنی بر `@cloudflare/vitest-plugin` برای آداپتور SQLite، پایداری 2FA، محافظت SSRF، حسابداری، ذخیرهٔ رسید، بازیابی سفارش، کمپین‌های Alarm و ویزارد `/setup`.
  - تعریف ورک‌فلوهای کامل GitHub Actions برای CI (`ci.yml`)، استقرار اتوماتیک روی کلادفلر (`deploy.yml`) و انتشار نسخه (`release.yml`).

### هماهنگی کامل با نسخهٔ اصلی SubFlow (`v1.0.0` – `v1.1.1`)
- **پیام‌های پیش از خرید، تاییدیهٔ کیف‌پول و تحلیل‌گر کانفیگ (`v1.1.1`):** یادداشت‌های پیش از خرید محصول و پنل، حالت‌های `wallet_confirm_mode` و تشخیص خودکار ضریب مصرف کانفیگ‌های تحویلی.
- **موتور چندپنلی، تست رایگان تفکیکی، لاگ پیام‌های کاربر و پنل دوزبانه (`v1.0.0` – `v1.1.0`):** پشتیبانی کامل از `solidlayer`، `pasargad`، `sanaei` (`3x-ui`) و `custom_http`، تفکیک تراکنش‌ها، سوالات متداول پویا و پنل ادمین دوزبانهٔ فارسی RTL / انگلیسی LTR.
