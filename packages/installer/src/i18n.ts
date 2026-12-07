import type { InstallerLang } from './types.js';

export interface InstallerMessages {
  bannerTitle: string;
  bannerSubtitle: string;
  stepPrereqs: string;
  stepRepo: string;
  stepAuth: string;
  stepConfig: string;
  stepBuild: string;
  stepResources: string;
  stepDeploy: string;
  stepMigrate: string;
  stepVerify: string;
  doneTitle: string;
  missingToolPrompt: string;
  installingTools: string;
  cfCheckingAuth: string;
  cfOpeningLogin: string;
  cfLoggedInAs: string;
  promptWorkspaceDir: string;
  promptTopology: string;
  promptSetupMode: string;
  promptWorkerName: string;
  promptMiniappPages: string;
  promptAdminPages: string;
  promptEnableR2: string;
  promptR2Bucket: string;
  promptBotToken: string;
  botVerified: string;
  botInvalidRetry: string;
  promptAppName: string;
  promptAppTitle: string;
  promptPrefix: string;
  promptAdminUser: string;
  promptAdminPass: string;
  promptAdminTgId: string;
  promptArchiveChan: string;
  promptCustomDomains: string;
  promptMiniDomain: string;
  promptPanelDomain: string;
  promptMigrateVps: string;
  promptVpsDbPath: string;
  promptReceiptsDir: string;
  summaryWorkerUrl: string;
  summaryMiniappUrl: string;
  summaryAdminUrl: string;
  summarySetupUrl: string;
  summaryBotUrl: string;
  summaryAdminUser: string;
  summaryAdminPass: string;
  summaryCredFile: string;
  pressEnterExit: string;
}

const FA: InstallerMessages = {
  bannerTitle: 'SubFlow CF — نصب‌کنندهٔ خودکار روی کلادفلر',
  bannerSubtitle: 'پیکربندی کامل Worker، Durable Object SQLite، سکرت‌ها، Pages، R2 و وب‌هوک تلگرام به‌صورت خودکار',
  stepPrereqs: '[۱/۸] بررسی ابزارهای سیستم (Node.js >= 22، npm، Git)...',
  stepRepo: '[۲/۸] آماده‌سازی سورس پروژه و نصب پکیج‌ها...',
  stepAuth: '[۳/۸] بررسی و ورود به حساب کلادفلر (Wrangler)...',
  stepConfig: '[۴/۸] دریافت و اعتبارسنجی تنظیمات پروژه...',
  stepBuild: '[۵/۸] بیلد فرانت‌اندها، فایل‌های استاتیک و باندل ورکر...',
  stepResources: '[۶/۸] ایجاد منابع کلادفلر (R2 / پروژه‌های Pages در صورت نیاز)...',
  stepDeploy: '[۷/۸] استقرار روی لبه کلادفلر، تزریق امن سکرت‌ها و ثبت وب‌هوک...',
  stepVerify: '[۸/۸] راستی‌آزمایی زنده سرویس و ذخیره فایل مشخصات محلی...',
  stepMigrate: '[+] انتقال خودکار دیتابیس VPS به کلادفلر (@subflow/compat)...',
  doneTitle: 'نصب و استقرار کامل روی کلادفلر با موفقیت انجام شد!',
  missingToolPrompt: 'ابزار(های) پیش‌نیاز یافت نشد. آیا به‌صورت خودکار نصب شوند؟ (Y/n): ',
  installingTools: 'در حال نصب ابزارهای مورد نیاز...',
  cfCheckingAuth: 'در حال بررسی نشست فعلی کلادفلر...',
  cfOpeningLogin: 'مرورگر برای ورود رسمی به حساب کلادفلر باز می‌شود (در صورت نبود مرورگر، CLOUDFLARE_API_TOKEN را ست کنید)...',
  cfLoggedInAs: 'متصل به حساب کلادفلر:',
  promptWorkspaceDir: 'مسیر نگهداری پروژه روی سیستم',
  promptTopology: 'نوع استقرار روی کلادفلر:\n  1) تک‌ورکری یکپارچه (پیشنهادی — ۱ ورکر برای مینی‌اپ، پنل، ربات و API)\n  2) ورکر بک‌اند + ۲ پروژه Cloudflare Pages مجزا\nانتخاب [1]: ',
  promptSetupMode: 'روش پیکربندی اولیه:\n  1) نصب کامل خودکار CLI (پیشنهادی — ساخت کلیدها، ست کردن ربات، ادمین و وب‌هوک)\n  2) استقرار با ویزارد وب /setup (تنظیم نهایی از مرورگر)\nانتخاب [1]: ',
  promptWorkerName: 'نام Worker اصلی در کلادفلر',
  promptMiniappPages: 'نام پروژه Cloudflare Pages برای مینی‌اپ',
  promptAdminPages: 'نام پروژه Cloudflare Pages برای پنل ادمین',
  promptEnableR2: 'آیا باکت Cloudflare R2 برای آینه‌سازی رسیدها و بکاپ فعال شود؟ (y/N): ',
  promptR2Bucket: 'نام باکت R2',
  promptBotToken: 'توکن ربات تلگرام (از @BotFather): ',
  botVerified: 'ربات تایید شد:',
  botInvalidRetry: 'توکن ربات معتبر نبود یا خطای ارتباطی رخ داد؛ دوباره تلاش کنید:',
  promptAppName: 'نام کوتاه برند',
  promptAppTitle: 'عنوان پنل مدیریت',
  promptPrefix: 'پیشوند نام کاربری اشتراک‌ها (حروف/عدد انگلیسی)',
  promptAdminUser: 'نام کاربری ادمین اولیه',
  promptAdminPass: 'رمز عبور ادمین اولیه (خالی = ساخت رمز تصادفی امن)',
  promptAdminTgId: 'آیدی عددی تلگرام ادمین برای دستور /admin (اختیاری)',
  promptArchiveChan: 'آیدی کانال بایگانی رسید تلگرام مثل -100... (اختیاری)',
  promptCustomDomains: 'آیا دامنه اختصاصی (Custom Domain) دارید یا فعلاً از workers.dev/pages.dev استفاده شود؟ (y=دامنه اختصاصی / N=دامنه رایگان کلادفلر): ',
  promptMiniDomain: 'دامنه مینی‌اپ بدون https (مثلاً app.example.com): ',
  promptPanelDomain: 'دامنه پنل ادمین بدون https (مثلاً panel.example.com یا خالی = هم‌دامنه): ',
  promptMigrateVps: 'آیا دیتابیس .db از نسخه VPS برای انتقال خودکار دارید؟ (y/N): ',
  promptVpsDbPath: 'مسیر فایل دیتابیس VPS (.db یا .db.gz): ',
  promptReceiptsDir: 'مسیر پوشه RECEIPTS_DIR روی سیستم (اختیاری): ',
  summaryWorkerUrl: 'نشانی Worker',
  summaryMiniappUrl: 'نشانی مینی‌اپ',
  summaryAdminUrl: 'نشانی پنل ادمین',
  summarySetupUrl: 'نشانی ویزارد /setup',
  summaryBotUrl: 'لینک ربات تلگرام',
  summaryAdminUser: 'نام کاربری ادمین',
  summaryAdminPass: 'رمز عبور ادمین',
  summaryCredFile: 'فایل امن اطلاعات ورود (فقط روی سیستم شما)',
  pressEnterExit: '\nبرای بستن پنجره کلید Enter را بزنید...',
};

const EN: InstallerMessages = {
  bannerTitle: 'SubFlow CF — Automated Cloudflare Installer',
  bannerSubtitle: 'Provisions Worker, Durable Object SQLite, Secrets, optional R2, optional Pages & Telegram Webhook end-to-end',
  stepPrereqs: '[1/8] Checking system prerequisites (Node.js >= 22, npm, Git)...',
  stepRepo: '[2/8] Preparing repository & installing dependencies...',
  stepAuth: '[3/8] Verifying Cloudflare Wrangler authentication...',
  stepConfig: '[4/8] Collecting & validating configuration...',
  stepBuild: '[5/8] Building frontends, static assets & Worker bundle...',
  stepResources: '[6/8] Provisioning Cloudflare resources (R2 / Pages projects if enabled)...',
  stepDeploy: '[7/8] Deploying to Cloudflare edge, pushing secrets & registering Telegram webhook...',
  stepVerify: '[8/8] Verifying live endpoints & writing local credentials receipt...',
  stepMigrate: '[+] Migrating existing VPS SQLite database to Cloudflare (@subflow/compat)...',
  doneTitle: 'SubFlow CF deployment completed successfully!',
  missingToolPrompt: 'Missing prerequisite(s). Attempt automatic installation? (Y/n): ',
  installingTools: 'Installing missing prerequisites...',
  cfCheckingAuth: 'Checking existing Cloudflare session...',
  cfOpeningLogin: 'Opening browser for official Cloudflare Wrangler login (or set CLOUDFLARE_API_TOKEN)...',
  cfLoggedInAs: 'Connected to Cloudflare account:',
  promptWorkspaceDir: 'Local workspace install directory',
  promptTopology: 'Deployment topology:\n  1) Single Unified Worker (Recommended — 1 Worker serves Mini App, Admin, Bot & API)\n  2) Backend Worker + Two Dedicated Cloudflare Pages Projects\nSelect [1]: ',
  promptSetupMode: 'Initialization mode:\n  1) Zero-touch CLI Full Setup (Recommended — auto-generates secrets, configures admin, bot & webhook)\n  2) Deploy with Browser /setup Wizard\nSelect [1]: ',
  promptWorkerName: 'Cloudflare Worker name',
  promptMiniappPages: 'Mini App Cloudflare Pages project name',
  promptAdminPages: 'Web Admin Cloudflare Pages project name',
  promptEnableR2: 'Enable optional Cloudflare R2 bucket for receipt/backup mirroring? (y/N): ',
  promptR2Bucket: 'R2 bucket name',
  promptBotToken: 'Telegram Bot Token (from @BotFather): ',
  botVerified: 'Verified Telegram bot:',
  botInvalidRetry: 'Invalid bot token or network failure; please try again:',
  promptAppName: 'Brand short name',
  promptAppTitle: 'Admin panel title',
  promptPrefix: 'Subscription username prefix (alphanumeric)',
  promptAdminUser: 'Initial admin username',
  promptAdminPass: 'Initial admin password (leave blank to auto-generate strong password)',
  promptAdminTgId: 'Admin numeric Telegram ID for /admin command (optional)',
  promptArchiveChan: 'Telegram archive channel ID e.g. -100... (optional)',
  promptCustomDomains: 'Configure custom domain(s) now? (y=custom domains / N=use *.workers.dev / *.pages.dev): ',
  promptMiniDomain: 'Mini App domain without https (e.g. app.example.com): ',
  promptPanelDomain: 'Web Admin domain without https (leave blank for same host /panel/): ',
  promptMigrateVps: 'Migrate an existing VPS .db database right now? (y/N): ',
  promptVpsDbPath: 'Path to VPS SQLite file (.db or .db.gz): ',
  promptReceiptsDir: 'Path to VPS RECEIPTS_DIR folder (optional): ',
  summaryWorkerUrl: 'Worker URL',
  summaryMiniappUrl: 'Mini App URL',
  summaryAdminUrl: 'Web Admin URL',
  summarySetupUrl: 'Setup Wizard URL',
  summaryBotUrl: 'Telegram Bot',
  summaryAdminUser: 'Admin Username',
  summaryAdminPass: 'Admin Password',
  summaryCredFile: 'Saved local credentials file (0600)',
  pressEnterExit: '\nPress Enter to exit...',
};

export function getMessages(lang: InstallerLang): InstallerMessages {
  return lang === 'fa' ? FA : EN;
}
