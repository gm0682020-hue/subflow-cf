import { count } from 'drizzle-orm';
import { hashPassword } from '../core/security/crypto.js';
import { DEFAULT_SETTINGS } from './default-settings.js';
import type { AppDatabase } from './index.js';
import { adminUsers, bankCards, settings } from './schema.js';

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
  initialCard?: { number: string; holder: string; label?: string };
}

export { DEFAULT_SETTINGS, hashPassword };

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

  const cardNum = opts.initialCard?.number?.replace(/\s+/g, '').trim() ?? '';
  const cardHolder = opts.initialCard?.holder?.trim() ?? '';
  if (cardNum && cardHolder) {
    const cardsCountRow = db.select({ total: count() }).from(bankCards).get();
    if ((cardsCountRow?.total ?? 0) === 0) {
      const inserted = db
        .insert(bankCards)
        .values({
          label: opts.initialCard?.label?.trim() || 'کارت اصلی',
          cardNumber: cardNum,
          cardHolder,
          dailyCapToman: 0,
          isActive: 1,
          sortOrder: 0,
          lastAssignedAt: 0,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();
      if (inserted) {
        for (const [k, v] of Object.entries({
          payment_card_number: cardNum,
          payment_card_holder: cardHolder,
          active_card_id: inserted.id,
        })) {
          db.insert(settings)
            .values({ key: k, valueJson: JSON.stringify(v), updatedAt: now, updatedBy: null })
            .onConflictDoUpdate({
              target: settings.key,
              set: { valueJson: JSON.stringify(v), updatedAt: now, updatedBy: null },
            })
            .run();
        }
      }
    }
  }
}
