# راهنمای جامع تبدیل دیتابیس و جابه‌جایی مداوم بین VPS و کلادفلر (`docs/fa/MIGRATION.fa.md`)

> **زبان / Language:** **🇮🇷 فارسی** | [**🇬🇧 English Guide (MIGRATION.md)**](../MIGRATION.md)

مجموعهٔ **`@subflow/compat`** به همراه ابزارهای داخلی پنل مدیریت `subflow-cf` این امکان را می‌دهند که بدون از دست رفتن کاربران، موجودی کیف‌پول، اشتراک‌ها، پنل‌ها، کمپین‌ها، شناسه‌های `AUTOINCREMENT` یا تصاویر رسیدها، **به‌صورت مداوم و دوطرفه** بین معماری **سرور مجازی (`subflow-public`)** و **کلادفلر (`subflow-cf`)** جابه‌جا شوید.

---

## جدول تطبیق لایه‌های VPS و کلادفلر

| بخش | نسخهٔ سرور VPS (`subflow-public`) | نسخهٔ کلادفلر (`subflow-cf`) | عملکرد لایهٔ سازگاری `@subflow/compat` |
| :--- | :--- | :--- | :--- |
| **فرمت دیتابیس** | فایل باینری SQLite (`.db` / `.db.gz`؛ اسکیمای `0000`–`0014`) | اسنپ‌شات DO SQLite (`.subflow.json.gz`؛ `0000`–`0015`) | ترجمهٔ بدون اتلاف + ارتقای اسکیمای قدیمی + ثبت دقیق هش‌های Drizzle + حفظ `sqlite_sequence` (حذف خودکار جدول‌های اختصاصی کلادفلر در برگشت به VPS) |
| **تصاویر رسیدها** | فایل روی دیسک داخل `RECEIPTS_DIR` | باینری داخل جدول `receipt_blobs` (+ آینهٔ اختیاری R2) | در تبدیل `vps-to-cf` تصاویر از دیسک/HTTP وارد `receipt_blobs` می‌شوند؛ در `cf-to-vps` با نام و فرمت دقیق به پوشهٔ `--out-receipts-dir` استخراج می‌شوند |
| **رمز عبور ادمین** | فرمت `scrypt` (`<salt>:<hex>`) | `PBKDF2-SHA256` پیش‌فرض **+** پشتیبانی از `scrypt` | از تب **گزارش‌ها -> دیتابیس** داخل پنل کلادفلر یک‌بار رمز را به `scrypt` دوزبانه تبدیل کنید (روی هر دو کار می‌کند) یا از `--admin-password user=pass` استفاده کنید |
| **کلید رمزنگاری** | `AES-256-GCM` با `APP_ENCRYPTION_KEY` | `AES-256-GCM` یکسان با `APP_ENCRYPTION_KEY` | با کلید یکسان بدون تغییر کار می‌کند؛ در صورت تفاوت کلید با `--from-key` و `--to-key` رمزگشایی و بازرمزنگاری خودکار انجام می‌شود |
| **نشانی پنل‌ها** | امکان استفاده از `127.0.0.1` / `localhost` | نیازمند دامنهٔ عمومی `https://` قابل دسترس از اینترنت | شناسایی خودکار آدرس‌های لوپ‌بک/خصوصی و جایگزینی امن با `--panel-url-map old=new` |
| **ممیزی `audit_logs`** | تریگرهای عدم تغییر (`BEFORE UPDATE/DELETE`) | تریگرهای یکسان در DO SQLite | حذف موقت و بازسازی خودکار تریگرها هنگام بازیابی اتمیک بدون دست‌کاری تاریخچه |

---

## تبدیل آفلاین از خط فرمان (`npm run db:convert`)

پیش از اولین اجرا مطمئن شوید بیلد انجام شده است (`npm run build`).

### ۱. بررسی سلامت و سازگاری پیش از انتقال
```bash
npm run db:inspect -- ./app.db --receipts-dir ./data/receipts --key "$APP_ENCRYPTION_KEY"
# یا بررسی اسنپ‌شات کلادفلر:
npm run db:inspect -- ./backup.subflow.json.gz --key "$APP_ENCRYPTION_KEY"
```

### ۲. تبدیل VPS (`.db` / `.db.gz`) به کلادفلر (`.subflow.json.gz`)
```bash
npm run db:convert -- vps-to-cf ./data/app.db \
  --receipts-dir ./data/receipts \
  -o ./migrated.subflow.json.gz \
  --panel-url-map http://127.0.0.1:2053=https://xui.example.com
```
در صورت تفاوت `APP_ENCRYPTION_KEY` بین سرور و کلادفلر:
```bash
npm run db:convert -- vps-to-cf ./data/app.db \
  --receipts-dir ./data/receipts \
  --from-key "$VPS_ENCRYPTION_KEY" \
  --to-key "$CF_ENCRYPTION_KEY" \
  -o ./migrated.subflow.json.gz
```
فایل `migrated.subflow.json.gz` را از مسیر **پنل وب کلادفلر -> گزارش‌ها و ممیزی -> دیتابیس و بکاپ -> آپلود اسنپ‌شات** بازیابی کنید (یا مستقیماً با `--push-url https://panel.example.com --push-user admin --push-pass "..."` بفرستید).

### ۳. تبدیل کلادفلر (`.subflow.json.gz`) به VPS (`.db` + رسیدها)
۱. *(پیشنهادی پیش از خروجی)* در پنل وب کلادفلر وارد **گزارش‌ها و ممیزی -> دیتابیس** شوید و در بخش **«لایه سازگاری و جابه‌جایی بین VPS و کلادفلر»** رمز فعلی خود را وارد کرده و دکمهٔ **«تبدیل به فرمت سازگار (`scrypt`)»** را بزنید تا همان رمز روی نسخهٔ سرور هم بدون تغییر کار کند.
۲. دکمهٔ **«خروجی پورتابل برای تبدیل به VPS»** را بزنید و سپس تبدیل کنید:
```bash
npm run db:convert -- cf-to-vps ./subflow-portable.subflow.json.gz \
  -o ./app.db \
  --out-receipts-dir ./data/receipts \
  --panel-url-map https://xui.example.com=http://127.0.0.1:2053
```
*(اگر ادمینی هنوز هش `pbkdf2$` داشته باشد، با `--admin-password admin=NewStrongPass123!` هنگام تبدیل به `scrypt` تبدیل می‌شود.)*

---

## پل انتقال زنده از طریق HTTP (بدون نیاز به SSH)

انتقال مستقیم بین یک پنل زندهٔ VPS و یک پنل زندهٔ کلادفلر (همراه با دانلود خودکار تصاویر رسیدها از API):

```bash
# انتقال زنده از VPS به کلادفلر:
npm run db:convert -- bridge \
  --direction vps-to-cf \
  --pull-url https://old-vps-panel.example.com \
  --pull-user admin --pull-pass "..." \
  --push-url https://cf-panel.example.com \
  --push-user admin --push-pass "..." \
  -o ./last-vps-to-cf.subflow.json.gz

# انتقال زنده از کلادفلر به VPS:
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

## نکات مهم هنگام سوییچ نهایی ترافیک تلگرام

1. متغیرهای `TELEGRAM_BOT_TOKEN` و ترجیحاً `APP_ENCRYPTION_KEY` را در مقصد هماهنگ نگه دارید.
2. پس از انتقال به **کلادفلر** سرویس `subflow` را روی VPS متوقف کرده و دامنهٔ وب‌هوک کلادفلر (`PUBLIC_URL`) را فعال کنید.
3. هنگام بازگشت به **VPS** سرویس `subflow` را استارت کنید تا وب‌هوک ربات تلگرام دوباره روی سرور VPS ثبت شود.
