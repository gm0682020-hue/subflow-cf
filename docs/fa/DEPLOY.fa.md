# راهنمای جامع استقرار و CI/CD روی کلادفلر (`docs/fa/DEPLOY.fa.md`)

> **زبان / Language:** **🇮🇷 فارسی** | [**🇬🇧 English Guide (DEPLOY.md)**](../DEPLOY.md)

این راهنما تمام مراحل استقرار واقعی `subflow-cloudflare` روی کلادفلر، تنظیم سکرت‌ها، دامنه‌های اختصاصی، فعال‌سازی R2 و اتوماسیون GitHub Actions CI/CD را پوشش می‌دهد.

---

## پیش‌نیازها

1. نصب **Node.js `>= 22.0.0`** و **npm `>= 10`**
2. احراز هویت ابزار **Wrangler CLI**:
   ```bash
   npx wrangler login
   npx wrangler whoami
   ```
3. دریافت توکن ربات تلگرام از [`@BotFather`](https://t.me/BotFather)

---

## روش‌های استقرار

### روش الف: استقرار یکپارچه روی یک Worker (سریع‌ترین مسیر)
در این الگو کل بک‌اند API، ربات تلگرام، دیتابیس Durable Object SQLite، مینی‌اپ (`/`)، پنل ادمین (`/panel/`) و ویزارد `/setup` روی یک ورکر با نام `subflow` اجرا می‌شوند.

1. اجرای بررسی‌های محلی پیش از انتشار:
   ```bash
   npm ci
   npm run build
   npm run scan
   npm test
   ```
2. تنظیم سکرت‌ها به یکی از دو روش زیر:
   - **گزینه ۱ — راه‌اندازی از طریق ویزارد وب `/setup` (پیشنهادی):**
     فقط توکن اولیهٔ `/setup` (حداقل ۳۲ کاراکتر) را ست کنید و پس از دیپلوی، بقیه تنظیمات را داخل مرورگر روی `https://<worker-domain>/setup` انجام دهید:
     ```bash
     npx wrangler secret put SETUP_BOOTSTRAP_TOKEN --config packages/worker/wrangler.jsonc
     ```
   - **گزینه ۲ — تزریق مستقیم تمام سکرت‌ها از ترمینال (بدون `/setup`):**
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
3. انتشار ورکر و مایگریشن‌های SQLite:
   ```bash
   npm run deploy:worker
   ```

---

### روش ب: ورکر بک‌اند + دو پروژهٔ مستقل Cloudflare Pages
این الگو دقیقاً مشابه تفکیک دامنه‌ای Nginx در نسخهٔ اصلی است:

- پروژهٔ `subflow-miniapp` صرفاً مسیرهای `/api/miniapp/*`، `/wh/*` و `/setup*` را به ورکر `subflow` ارسال می‌کند و `/api/admin/*` و `/internal/*` را با کد `404` مسدود می‌سازد.
- پروژهٔ `subflow-admin` صرفاً مسیرهای `/api/admin/*` و `/setup*` را به ورکر `subflow` می‌فرستد و `/api/miniapp/*`، `/wh/*` و `/internal/*` را با کد `404` مسدود می‌کند.

مراحل استقرار:

```bash
# ۱. ابتدا ورکر بک‌اند را منتشر کنید (اتصال Service Binding به وجود ورکر نیاز دارد)
npm run deploy:worker

# ۲. در اولین استقرار، دو پروژهٔ Pages را بسازید
npx wrangler pages project create subflow-miniapp --production-branch=main
npx wrangler pages project create subflow-admin --production-branch=main

# ۳. انتشار هر دو پروژهٔ Pages
npm run deploy:miniapp-pages
npm run deploy:admin-pages
```

برای تست محلی کامپایل توابع Pages:

```bash
(cd packages/web-miniapp && npx wrangler pages functions build --build-output-directory=dist --outfile=/tmp/miniapp-functions.js)
(cd packages/web-admin && npx wrangler pages functions build --build-output-directory=dist --outfile=/tmp/admin-functions.js)
```

---

## دامنه‌های اختصاصی و همگام‌سازی Origin / CSRF

در صورت اتصال دامنهٔ اختصاصی (برای مینی‌اپ یا پنل ادمین)، مقادیر زیر را در تنظیمات ورکر ست کنید:

| متغیر | نمونه | کاربرد |
| :--- | :--- | :--- |
| `ROOT_DOMAIN` | `example.com` | دامنهٔ اصلی سیستم |
| `MINIAPP_DOMAIN` | `app.example.com` | دامنهٔ مینی‌اپ و مبدا مجاز درخواست‌های مشتریان |
| `PANEL_DOMAIN` | `panel.example.com` | دامنهٔ اختصاصی پنل مدیریت (درخواست‌های ریشه `/` روی این دامنه مستقیم پنل ادمین را باز می‌کنند) |
| `PUBLIC_URL` | `https://app.example.com` | نشانی HTTPS عمومی برای دکمهٔ مینی‌اپ و وب‌هوک تلگرام |

---

## ثبت وب‌هوک تلگرام

آدرس وب‌هوک ربات تلگرام به شکل زیر است:

```text
https://<MINIAPP_DOMAIN_OR_PUBLIC_URL>/wh/<WEBHOOK_PATH_SECRET>
```

پس از اتمام ویزارد `/setup` یا هنگام ست شدن متغیرها، این وب‌هوک به‌صورت خودکار ثبت می‌شود و با هدر رمزنگاری‌شدهٔ `X-Telegram-Bot-Api-Secret-Token` محافظت می‌گردد.

---

## فعال‌سازی اختیاری R2 برای رسیدها و اسنپ‌شات‌ها

سیستم به‌طور پیش‌فرض بدون R2 هم کاملاً کار می‌کند. اگر مایل به آینه‌سازی در R2 هستید:

```bash
npx wrangler r2 bucket create subflow-receipts
```

سپس بلوک زیر را به `packages/worker/wrangler.jsonc` اضافه و مجدداً دیپلوی کنید:

```jsonc
"r2_buckets": [
  {
    "binding": "RECEIPTS_BUCKET",
    "bucket_name": "subflow-receipts"
  }
]
```

---

## اتوماسیون استقرار با GitHub Actions CI/CD

سه ورک‌فلو در مسیر `.github/workflows/` قرار دارند:

1. **`ci.yml`:** اجرای خودکار `npm ci`، `typecheck`، `build`، `test` (`workerd`)، بیلد توابع Pages، `scan` و بررسی سلامت بهداشت کد (نبود سکرت یا مسیر محلی) روی پوش‌ها و PRها.
2. **`deploy.yml`:** استقرار خودکار ورکر و پروژه‌های Pages روی کلادفلر با `cloudflare/wrangler-action@v3` (به‌صورت دستی با انتخاب هدف `all` / `worker` / `miniapp-pages` / `admin-pages` و یا خودکار روی پوش `main` در صورت تنظیم متغیر `CF_DEPLOY_ENABLED=true`).
   - **سکرت‌های مورد نیاز در GitHub Settings -> Secrets:**
     - `CLOUDFLARE_API_TOKEN`
     - `CLOUDFLARE_ACCOUNT_ID`
3. **`release.yml`:** هنگام زدن تگ نسخه (`v*.*.*`)، پس از عبور از تمام تست‌ها، بستهٔ انتشار `.tar.gz` و فایل `SHA256SUMS.txt` را ساخته و Release گیت‌هاب ایجاد می‌کند.

---

## ارتقا و بازگشت به نسخهٔ قبل (Rollback)

1. پیش از ارتقا، یک فایل بکاپ `.subflow.json.gz` از پنل ادمین دانلود کنید.
2. کد جدید را دریافت کرده و با `npm run deploy:all` منتشر کنید.
3. برای بازگشت سریع ورکر بدون از دست دادن داده‌های DO SQLite:
   ```bash
   npx wrangler rollback --config packages/worker/wrangler.jsonc
   ```
