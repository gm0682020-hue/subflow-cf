# معماری کلادفلر در SubFlow (`docs/fa/CLOUDFLARE.fa.md`)

> **زبان / Language:** **🇮🇷 فارسی** | [**🇬🇧 English (CLOUDFLARE.md)**](../CLOUDFLARE.md)

پروژهٔ `subflow-cf` پیاده‌سازی بومی و کامل **[SubFlow](https://github.com/gm0682020-hue/subflow-public)** روی **Cloudflare Workers**، **Durable Objects (SQLite)**، **Workers Static Assets** و **Cloudflare Pages** است؛ بدون نیاز به سرور مجازی (VPS)، Nginx، سرویس‌منیجر systemd یا دیتابیس خارجی.

---

## ۱. مسیر‌دهی درخواست‌ها و توپولوژی اجرا

```text
وب‌هوک تلگرام (/wh/<WEBHOOK_PATH_SECRET>) ───────┐
مینی‌اپ کاربران (/ و /api/miniapp/*) ──────────────┼──▶ ورودی ورکر (src/worker.ts)
پنل ادمین (/panel/* و /api/admin/*) ─────────────┤       ├── /assets/* و /panel/assets/* ──▶ env.ASSETS (کش Immutable در لبه)
ویزارد راه‌اندازی اولیه (/setup*) ─────────────────┘       └── API / ربات / HTML پویا ──────▶ SubFlowCoreDO (SQLite + Alarm)

حالت تفکیک‌شده (Cloudflare Pages + Service Binding):
- پروژه subflow-miniapp ──(Service Binding: BACKEND)──▶ SubFlowCoreDO (/api/miniapp/*, /wh/*, /setup*)
- پروژه subflow-admin   ──(Service Binding: BACKEND)──▶ SubFlowCoreDO (/api/admin/*, /setup*)
```

### لایهٔ ورودی ورکر (`packages/worker/src/worker.ts`)
- تمام درخواست‌های `.map` (سورس‌مپ) را با کد `404` مسدود می‌کند.
- فایل‌های استاتیک دارای هش (`/assets/*`، `/panel/assets/*`، `/favicon.ico` و `/favicon.svg`) را مستقیماً از طریق `env.ASSETS` با هدر `Cache-Control: public, max-age=31536000, immutable` و هدرهای کامل CSP سرو می‌کند تا نیاز به بیدار کردن Durable Object در درخواست‌های asset به حداقل برسد.
- مسیرهای API، وب‌هوک ربات تلگرام، HTML پویای برندشده و ویزارد `/setup` را به نمونهٔ واحد `SubFlowCoreDO` (`idFromName('primary')`) هدایت می‌کند.
- زمان‌بند Cron (`* * * * *`) را به متد `stub.runScheduledCron(controller.cron)` متصل می‌کند.

---

## ۲. موتور پایگاه‌دادهٔ Durable Object SQLite

### آداپتور `DurableSqliteClient` (`packages/worker/src/db/durable-sqlite-adapter.ts`)
در نسخهٔ سرور از `better-sqlite3` استفاده می‌شود؛ در نسخهٔ کلادفلر، لایهٔ آداپتور روی `ctx.storage.sql` قرار گرفته و تمام رفتارهای مورد نیاز سیستم حسابداری و Drizzle ORM را بدون تغییر منطق تجاری فراهم می‌کند:

- **تراکنش‌های اتمیک (`transactionSync`):** عملیات حساسی مانند کسر کیف‌پول، چرخش کارت بانکی، ثبت سفارش و بازیابی اسنپ‌شات همگی داخل `ctx.storage.transactionSync(...)` اجرا می‌شوند.
- **دقت کامل `.changes`:** مقدار `rowsWritten` از کرسر SQLite کلادفلر استخراج می‌شود تا قفل‌های خوش‌بینانه و بررسی کسر موجودی کاملاً دقیق عمل کنند.
- **سازگاری PRAGMA و جدول‌های سیستمی:** دستورات `PRAGMA` ناسازگار با `SQLITE_AUTH` ایمن‌سازی شده و جدول‌های داخلی `_cf_*` از آمار و بازرس دیتابیس فیلتر می‌شوند.
- **مایگریشن‌های `0000` تا `0015` و تریگرها:** فایل‌های SQL (شامل `0000`–`0013`، جدول‌های اختصاصی کلادفلر `0014_cloudflare_storage.sql` و تحویل‌آنی/اعتماد `0015_instant_delivery_trust_clawback.sql`) به کمک قانون `Text` در `wrangler.jsonc` داخل ورکر باندل می‌شوند و تمام قیدهای `CHECK` و تریگرهای عدم تغییر `audit_logs` (`BEFORE UPDATE` / `BEFORE DELETE`) عیناً اجرا می‌شوند.

### جدول‌های اختصاصی کلادفلر (`0014_cloudflare_storage.sql`)
1. `receipt_blobs`: نگهداری بایت‌های تصویر رسیدهای پرداخت (پس از تایید Magic Bytes)، نوع MIME، حجم و هش SHA-256 داخل SQLite.
2. `backup_snapshots`: نگهداری بکاپ‌های فشرده و اتمیک `.subflow.json.gz` همراه با چک‌سام SHA-256.
3. `admin_totp_challenges`: جایگزینی `Map` موقت حافظه با جدول پایدار SQLite تا چالش‌های ورود دو مرحله‌ای ادمین حتی با Sleep شدن ورکر حفظ شوند.

---

## ۳. ذخیرهٔ رسیدها و اتصال اختیاری R2

در [`packages/worker/src/platform/receipt-storage.ts`](../../packages/worker/src/platform/receipt-storage.ts):

- همهٔ رسیدهای آپلودشده پس از بررسی امضای بایتی تصویر (`MAX_RECEIPT_BYTES`) و محاسبهٔ هش SHA-256، به‌صورت همگام داخل `receipt_blobs` ذخیره می‌شوند؛ بنابراین بدون نیاز به فعال‌سازی R2 نیز سیستم ۱۰۰٪ کامل کار می‌کند.
- در صورت تعریف باکت R2 با نام `RECEIPTS_BUCKET` در `packages/worker/wrangler.jsonc`، ذخیره و حذف تصاویر به‌صورت غیرهمگام (`ctx.waitUntil`) در R2 آینه می‌شود و در صورت نبود فایل در SQLite به‌عنوان پشتیبان از R2 خوانده می‌شود.

---

## ۴. بکاپ و بازیابی اتمیک (`.subflow.json.gz`)

به‌دلیل دسترسی‌نداشتن Durable Objects به سیستم فایل دیسک (`.db`)، از اسنپ‌شات استاندارد فشرده استفاده می‌شود:

- **خروجی (Export):** تمام جدول‌های دیتابیس سریالایز شده، با `node:zlib` (`gzip`) فشرده می‌شوند، با SHA-256 امضا می‌شوند و علاوه بر دانلود مستقیم، به کانال بایگانی تلگرام و (در صورت فعال بودن) باکت R2 نیز ارسال می‌شوند.
- **بازیابی (Restore):** فایل‌های `.subflow.json.gz` پیش از هر تغییر اعتبارسنجی می‌شوند، ابتدا اسنپ‌شات ایمنی فعلی گرفته می‌شود، در صورت نیاز ساختار جدول‌ها ارتقا می‌یابد و تمام رکوردها به‌صورت اتمیک در یک `transactionSync` بازنشانی می‌شوند.

---

## ۵. کارهای زمان‌بندی‌شده: Cron و Alarmهای Durable Object

- **Cron هر دقیقه‌ای (`* * * * *`):** بررسی سلامت پنل‌ها، همگام‌سازی اشتراک‌ها، یادآوری تمدید، پاک‌سازی تست‌ها و بکاپ زمان‌بندی‌شده.
- **مکانیزم `alarm()` برای کمپین و Assurance:** ارسال پیام‌های همگانی در دسته‌های **حداکثر ۱۵ پیام در هر تیک** انجام می‌شود تا حتی برای فروشگاه‌های پرجمعیت، سقف subrequest هر اجرای ورکر (`50` در پلن رایگان و `1000` در پلن پولی) هرگز نقض نشود.

---

## ۶. امنیت، رمزنگاری و محافظت SSRF

- **هش رمز عبور:** استفاده پیش‌فرض از `PBKDF2-SHA256` نیتیو (`100,000` تکرار) برای سرعت بالا و مصرف کم CPU در ورکرها، با حفظ پشتیبانی کامل از تایید هش‌های قدیمی `scrypt`.
- **تولید QR بدون وابستگی بومی:** تولید SVG و PNG کم‌حجم با `uqr` و `node:zlib`.
- **مقابله با SSRF:** مسدودسازی محدوده‌های خصوصی IPv4/IPv6 و CGNAT در TypeScript خالص، تفکیک DNS از طریق Cloudflare DoH و حذف هدرهای حساس در ریدایرکت‌های بین‌دامنه‌ای.

---

## ۷. راهنمای پلن رایگان در برابر پلن پولی کلادفلر

| قابلیت | پلن رایگان (Workers Free) | پلن پولی (Workers Paid) |
| :--- | :--- | :--- |
| **Durable Objects SQLite** | پشتیبانی کامل (`new_sqlite_classes`) | پشتیبانی با سقف حافظه و درخواست بسیار بالاتر |
| **نگهداری رسیدها** | داخل DO SQLite (بدون نیاز به R2) | DO SQLite + امکان آینه‌سازی به R2 |
| **سقف subrequest هر اجرا** | ۵۰ (مدیریت‌شده با ارسال ۱۵تایی و سلامت دوره‌ای) | ۱٬۰۰۰ (مناسب پنل‌های متعدد و کمپین‌های بزرگ) |
| **Cron و Cloudflare Pages** | فعال و کامل | فعال با سقف بیلد و ترافیک بالاتر |

برای مراحل عملی استقرار به [`DEPLOY.fa.md`](./DEPLOY.fa.md) مراجعه کنید.
