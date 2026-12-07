import { count } from 'drizzle-orm';
import { hashPassword } from '../core/security/crypto.js';
import type { AppDatabase } from './index.js';
import { adminUsers, settings } from './schema.js';

export interface SeedOptions {
  bootstrapAdminUsername?: string;
  bootstrapAdminPassword?: string;
  bootstrapAdminTelegramId?: number;
  adminIds?: number[];
  supportContact?: string;
  appName?: string;
  appTitle?: string;
  usernamePrefix?: string;
  defaultLocale?: string;
}

export { hashPassword };

export const DEFAULT_SETTINGS: Record<string, unknown> = {
  payment_card_number: '',
  payment_card_holder: '',
  support_telegram: '',
  faq_items: [],
  referral_enabled: true,
  referral_commission_percent: 20,
  brand_name: 'SubFlow',
  brand_title: 'پنل مدیریت SubFlow',
  miniapp_hero_subtitle: '',
  brand_accent_color: '',
  currency_label: 'تومان',
  wallet_topup_presets: [100000, 200000, 500000, 1000000],
  wallet_min_topup_toman: 10000,
  admin_locale: 'fa-IR',
  username_prefix: '',
  trial_provider_key: '',
  trial_provider_config: { services: [] },
  trial_volume_gb: 1,
  trial_duration_hours: 24,
  trial_max_total_per_user: 0,
  trial_provider_rules: {},
  wallet_confirm_mode: 'always',
  provider_pre_purchase_notices: {},
  provider_delivery_notices: {},
  trial_solidlayer_plan_config: { services: [] },
  trial_pasargad_plan_config: {
    group_ids: [1],
    initial_status: 'on_hold',
    data_limit_reset_strategy: 'no_reset',
  },
  trial_enabled: true,
  bot_texts: {
    welcome: 'به پنل کاربری SubFlow خوش آمدید. از منوی زیر گزینه مورد نظر را انتخاب کنید.',
    card_instructions:
      'لطفاً مبلغ دقیق را به شماره کارت زیر واریز کرده و تصویر رسید بانکی را ارسال کنید.',
    support_message: 'برای ارتباط با پشتیبانی از دکمه زیر استفاده کنید.',
    faq_intro: 'برای مشاهده پاسخ هر سوال، روی آن بزنید:',
    replacement_renewal_warning:
      'توجه: تمدید روی این سرویس باعث تغییر لینک اشتراک قبلی و دریافت لینک جدید خواهد شد. آیا ادامه می‌دهید؟',
    referral_message:
      'با دعوت دوستان خود از طریق لینک اختصاصی زیر، {percent}٪ از هر پرداخت آن‌ها به عنوان پاداش به کیف پول شما واریز می‌شود.',
    shop_button_label: 'فروشگاه SubFlow',
    menu_button_label: '',
    menu_buy: 'خرید اشتراک',
    menu_renew: 'تمدید اشتراک',
    menu_wallet: 'کیف پول',
    menu_subscriptions: 'اشتراک‌های من',
    menu_trial: 'تست رایگان',
    menu_guides: 'آموزش اتصال',
    menu_apps: 'اپلیکیشن‌ها',
    menu_support: 'پشتیبانی',
    menu_faq: 'سوالات متداول',
    menu_referral: 'دعوت دوستان',
    buy_choose_service_title: 'سرویس مورد نظر خود را انتخاب کنید:',
    buy_choose_service_intro: '',
    checkout_summary_footer: '',
    wallet_confirm_prompt:
      '🔔 پیش از پرداخت نهایی از کیف پول، مشخصات و شرایط زیر را بررسی و تایید کنید:\n\nسرویس: {product}\nبسته: {gb} گیگ • {days} روز\nنام کاربری: {username}\nمبلغ قابل کسر: {amount} تومان',
    wallet_confirm_button: '✅ تایید نهایی و پرداخت',
    wallet_cancel_button: '↩️ بازگشت / تغییر',
    card_submit_receipt_hint: 'لطفاً اکنون تصویر رسید پرداخت را ارسال کنید.',
    order_processing_message: '⏳ سفارش #{orderId} ثبت شد. در حال ساخت و تحویل اشتراک...',
    delivery_multiplier_note:
      '⚠️ توجه: در صورت وجود سرورهای دارای علامت ضریب (مثل x{multiplier}) در لیست، مصرف آن سرورها حدود {percent}٪ بیشتر و بقیه سرورها با نرخ عادی (x1) محاسبه می‌شود؛ نام و لیست سرورها ممکن است توسط پنل به‌روزرسانی شوند.',
  },
  bot_button_emoji_ids: {},
  happ_apps: {
    android: { label: 'Android Client', deliveryType: 'url', url: '', note: 'نسخه پیشنهادی اندروید' },
    ios: { label: 'iOS Client', deliveryType: 'url', url: '', note: 'نسخه پیشنهادی آیفون و آیپد' },
    windows: { label: 'Windows Client', deliveryType: 'url', url: '', note: 'نسخه پیشنهادی ویندوز' },
    macos: { label: 'macOS Client', deliveryType: 'url', url: '', note: 'نسخه پیشنهادی مک' },
    linux: { label: 'Linux Client', deliveryType: 'url', url: '', note: 'نسخه پیشنهادی لینوکس' },
  },
  connection_guides: {
    android: {
      title: 'راهنمای اتصال اندروید',
      steps: [
        'اپلیکیشن اتصال را از بخش اپلیکیشن‌ها نصب کنید.',
        'لینک اشتراک خود را کپی کنید.',
        'در برنامه گزینه افزودن اشتراک (Import from Clipboard) را بزنید.',
        'سرور را انتخاب و دکمه اتصال را لمس کنید.',
      ],
    },
    ios: {
      title: 'راهنمای اتصال آیفون (iOS)',
      steps: [
        'اپلیکیشن اتصال را از App Store یا بخش اپلیکیشن‌ها نصب کنید.',
        'لینک اشتراک را کپی کنید.',
        'در برنامه روی آیکون + بزنید و Paste / Import را انتخاب کنید.',
        'درخواست افزودن VPN را تایید و متصل شوید.',
      ],
    },
    windows: {
      title: 'راهنمای اتصال ویندوز',
      steps: [
        'نسخه ویندوز اپلیکیشن اتصال را دانلود و اجرا کنید.',
        'لینک اشتراک را کپی کرده و در برنامه Import کنید.',
        'حالت اتصال را انتخاب و دکمه Connect را بزنید.',
      ],
    },
    macos: {
      title: 'راهنمای اتصال macOS',
      steps: [
        'نسخه مک اپلیکیشن اتصال را نصب و باز کنید.',
        'لینک اشتراک خود را در بخش Subscriptions اضافه کنید.',
        'پروفایل را بروزرسانی کرده و متصل شوید.',
      ],
    },
    linux: {
      title: 'راهنمای اتصال لینوکس',
      steps: [
        'کلاینت سازگار را از بخش اپلیکیشن‌ها دریافت کنید.',
        'لینک اشتراک را وارد کرده و سرویس را فعال کنید.',
      ],
    },
  },
  admin_notify_chat_ids: [],
};

export function seedDatabase(db: AppDatabase, opts: SeedOptions = {}): void {
  const now = Date.now();
  const resolvedBrandName = opts.appName?.trim() || 'SubFlow';
  const resolvedLocale = opts.defaultLocale?.toLowerCase().startsWith('en') ? 'en-US' : 'fa-IR';
  const rawTitle = opts.appTitle?.trim();
  const isGenericTitle =
    !rawTitle ||
    rawTitle === 'SubFlow Admin Panel' ||
    rawTitle === `${resolvedBrandName} Admin Panel`;
  const resolvedBrandTitle = !isGenericTitle
    ? rawTitle
    : resolvedLocale === 'en-US'
      ? `${resolvedBrandName} Admin Panel`
      : `پنل مدیریت ${resolvedBrandName}`;
  const defaultBotTexts = DEFAULT_SETTINGS.bot_texts as Record<string, string>;
  const resolvedBotTexts = {
    ...defaultBotTexts,
    welcome: `به پنل کاربری ${resolvedBrandName} خوش آمدید. از منوی زیر گزینه مورد نظر را انتخاب کنید.`,
    shop_button_label: `فروشگاه ${resolvedBrandName}`,
    menu_button_label: `فروشگاه ${resolvedBrandName}`,
  };
  const resolvedPrefix = opts.usernamePrefix?.trim().toLowerCase() ?? '';

  const initialSettings: Record<string, unknown> = {
    ...DEFAULT_SETTINGS,
    brand_name: resolvedBrandName,
    brand_title: resolvedBrandTitle,
    admin_locale: resolvedLocale,
    username_prefix: resolvedPrefix,
    bot_texts: resolvedBotTexts,
    ...(opts.supportContact?.trim() ? { support_telegram: opts.supportContact.trim() } : {}),
    ...(opts.adminIds && opts.adminIds.length > 0 ? { admin_notify_chat_ids: opts.adminIds } : {}),
  };

  for (const [key, value] of Object.entries(initialSettings)) {
    db.insert(settings)
      .values({
        key,
        valueJson: JSON.stringify(value),
        updatedAt: now,
        updatedBy: null,
      })
      .onConflictDoNothing()
      .run();
  }

  const adminCountRow = db.select({ total: count() }).from(adminUsers).get();
  if ((adminCountRow?.total ?? 0) === 0 && opts.bootstrapAdminUsername && opts.bootstrapAdminPassword) {
    db.insert(adminUsers)
      .values({
        username: opts.bootstrapAdminUsername,
        passwordHash: hashPassword(opts.bootstrapAdminPassword),
        telegramUserId: opts.bootstrapAdminTelegramId ?? null,
        isActive: 1,
        createdAt: now,
      })
      .run();
  }
}
