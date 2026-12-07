# راهنمای مشارکت (`docs/fa/CONTRIBUTING.fa.md`)

> **زبان / Language:** **🇮🇷 فارسی** | [**🇬🇧 English Guide (CONTRIBUTING.md)**](../../CONTRIBUTING.md)

از مشارکت‌ها، گزارش خطاها، بهبود آداپتورها و بهینه‌سازی‌های مخصوص زیرساخت کلادفلر استقبال می‌کنیم.

## راه‌اندازی محیط توسعه

```bash
git clone https://github.com/gm0682020-hue/subflow-cloudflare.git
cd subflow-cloudflare
npm ci
cp packages/worker/.dev.vars.example packages/worker/.dev.vars
npm run typecheck
npm run build
npm test
```

## دروازه‌های کیفیت پیش از ارسال PR

پیش از ارسال Pull Request یا زدن تگ انتشار:

1. کار خود را روی شاخهٔ مجزا (`feat/...`، `fix/...`، `docs/...`) انجام دهید؛ نه مستقیماً روی `main`.
2. پیام کامیت‌ها را بر اساس استاندارد Conventional Commits بنویسید (`feat(worker): ...`، `fix(miniapp): ...`).
3. مطمئن شوید تمام بررسی‌های زیر با موفقیت کامل اجرا می‌شوند:
   - `npm run typecheck`
   - `npm run build`
   - `npm run scan`
   - `npm test`
   - `(cd packages/web-miniapp && npx wrangler pages functions build --build-output-directory=dist --outfile=/tmp/mini.js)` و همین دستور برای `packages/web-admin`
4. در کدهای ورکر از وابستگی‌های ناسازگار با `workerd` مانند `better-sqlite3`، `undici`، `node:fs` یا `node:child_process` استفاده نکنید.
5. باندل مینی‌اپ (`packages/web-miniapp`) باید همواره Zero-Leak باقی بماند (بدون کلمات فارسی هاردکدشده، نام برند/پنل، `style=` خطی یا لینک CDN خارجی).
6. هرگز فایل‌های `.dev.vars`، `.env`، `.wrangler/`، مسیرهای محلی یا توکن واقعی را کامیت نکنید.

## گزارش موارد امنیتی

لطفاً آسیب‌پذیری‌های امنیتی را طبق دستورالعمل [`docs/fa/SECURITY.fa.md`](./SECURITY.fa.md) به‌صورت خصوصی گزارش کنید.
