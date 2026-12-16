import { asc, desc, eq, gt, sql, and } from 'drizzle-orm';
import { InlineKeyboard, type Bot } from 'grammy';
import type { AppDatabase } from '../db/index.js';
import { auditLogs, campaigns, orders, subscriptions, users } from '../db/schema.js';
import { logger } from '../core/logging/logger.js';
import { runWithMessageKind } from './user-message.service.js';

export type CampaignAudience =
  | 'all'
  | 'active_subs'
  | 'no_orders'
  | 'trial_no_purchase'
  | 'has_wallet_balance'
  | 'expiring_soon_3d'
  | 'expired_subs'
  | `product:${number}`;
export type CampaignCtaType = 'none' | 'shop' | 'url';

function isTelegramForbidden403(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const errCode = (err as { error_code?: unknown }).error_code;
  if (errCode === 403) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /403|blocked|deactivated|chat not found/i.test(msg);
}

function getRetryAfterSeconds(err: unknown): number {
  if (!err || typeof err !== 'object') return 0;
  const retryAfter = (err as { parameters?: { retry_after?: unknown } }).parameters?.retry_after;
  return typeof retryAfter === 'number' && retryAfter > 0 ? retryAfter : 0;
}

export class CampaignService {
  private readonly activeRunners = new Set<number>();
  private scheduleTickCallback?: (delayMs: number) => void;

  constructor(
    private readonly db: AppDatabase,
    private readonly bot: Bot,
    private readonly miniappUrl: string,
  ) {}

  setScheduleAlarmCallback(cb: (delayMs: number) => void): void {
    this.scheduleTickCallback = cb;
  }

  listCampaigns(limit = 30) {
    return this.db
      .select()
      .from(campaigns)
      .orderBy(desc(campaigns.createdAt), desc(campaigns.id))
      .limit(limit)
      .all();
  }

  private audienceSqlCondition(audience: string) {
    const now = Date.now();
    const in3Days = now + 3 * 86_400_000;

    if (audience === 'active_subs') {
      return sql`EXISTS (SELECT 1 FROM ${subscriptions} s WHERE s.user_id = ${users.id} AND s.superseded_by_subscription_id IS NULL AND s.cached_status IN ('active', 'on_hold'))`;
    }
    if (audience === 'no_orders') {
      return sql`NOT EXISTS (SELECT 1 FROM ${orders} o WHERE o.user_id = ${users.id} AND o.order_type IN ('purchase', 'renew') AND o.status = 'completed')`;
    }
    if (audience === 'trial_no_purchase') {
      return sql`EXISTS (SELECT 1 FROM ${subscriptions} s WHERE s.user_id = ${users.id} AND s.is_trial = 1) AND NOT EXISTS (SELECT 1 FROM ${orders} o WHERE o.user_id = ${users.id} AND o.order_type IN ('purchase', 'renew') AND o.status = 'completed' AND o.payment_method != 'free')`;
    }
    if (audience === 'has_wallet_balance') {
      return sql`${users.walletBalance} > 0`;
    }
    if (audience === 'expiring_soon_3d') {
      return sql`EXISTS (SELECT 1 FROM ${subscriptions} s WHERE s.user_id = ${users.id} AND s.superseded_by_subscription_id IS NULL AND s.cached_status = 'active' AND s.cached_expires_at IS NOT NULL AND s.cached_expires_at > ${now} AND s.cached_expires_at <= ${in3Days})`;
    }
    if (audience === 'expired_subs') {
      return sql`EXISTS (SELECT 1 FROM ${subscriptions} s WHERE s.user_id = ${users.id} AND s.superseded_by_subscription_id IS NULL AND (s.cached_status = 'expired' OR (s.cached_expires_at IS NOT NULL AND s.cached_expires_at <= ${now})))`;
    }
    if (audience.startsWith('product:')) {
      const pid = Number(audience.slice('product:'.length));
      if (Number.isInteger(pid) && pid > 0) {
        return sql`EXISTS (SELECT 1 FROM ${subscriptions} s WHERE s.user_id = ${users.id} AND s.superseded_by_subscription_id IS NULL AND s.product_id = ${pid})`;
      }
    }
    return sql`1 = 1`;
  }

  countTargets(audience: string): number {
    const row = this.db
      .select({ cnt: sql<number>`count(*)` })
      .from(users)
      .where(
        sql`${users.isBanned} = 0 AND ${users.botBlockedAt} IS NULL AND ${this.audienceSqlCondition(audience)}`,
      )
      .get();
    return Number(row?.cnt ?? 0);
  }

  resolveTargetBatch(audience: string, afterUserId: number, limit = 50): number[] {
    return this.db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          gt(users.id, afterUserId),
          sql`${users.isBanned} = 0 AND ${users.botBlockedAt} IS NULL AND ${this.audienceSqlCondition(audience)}`,
        ),
      )
      .orderBy(asc(users.id))
      .limit(limit)
      .all()
      .map((r) => r.id);
  }

  resolveTargetUserIds(audience: CampaignAudience): number[] {
    return this.db
      .select({ id: users.id })
      .from(users)
      .where(
        sql`${users.isBanned} = 0 AND ${users.botBlockedAt} IS NULL AND ${this.audienceSqlCondition(audience)}`,
      )
      .orderBy(asc(users.id))
      .all()
      .map((r) => r.id);
  }

  private buildReplyMarkup(ctaType: CampaignCtaType, ctaLabel?: string | null, ctaUrl?: string | null) {
    if (ctaType === 'shop') {
      return new InlineKeyboard().webApp(ctaLabel || 'باز کردن فروشگاه SubFlow', this.miniappUrl);
    }
    if (ctaType === 'url' && ctaUrl) {
      return new InlineKeyboard().url(ctaLabel || 'مشاهده', ctaUrl);
    }
    return undefined;
  }

  async sendTestToAdmin(
    input: {
      messageText: string;
      ctaLabel?: string;
      ctaType: CampaignCtaType;
      ctaUrl?: string;
    },
    adminTelegramId: number,
  ): Promise<void> {
    const replyMarkup = this.buildReplyMarkup(input.ctaType, input.ctaLabel, input.ctaUrl);
    await this.bot.api.sendMessage(adminTelegramId, input.messageText.trim(), {
      parse_mode: 'HTML',
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
  }

  launchCampaign(input: {
    title: string;
    messageText: string;
    audience: CampaignAudience;
    ctaLabel?: string;
    ctaType: CampaignCtaType;
    ctaUrl?: string;
    adminUserId: number;
    meta?: { ipAddress?: string; userAgent?: string };
  }) {
    const totalTargets = this.countTargets(input.audience);
    const now = Date.now();
    const created = this.db
      .insert(campaigns)
      .values({
        title: input.title.trim(),
        messageText: input.messageText.trim(),
        audience: input.audience,
        ctaLabel: input.ctaLabel?.trim() || null,
        ctaType: input.ctaType,
        ctaUrl: input.ctaUrl?.trim() || null,
        status: totalTargets === 0 ? 'completed' : 'sending',
        totalTargets,
        sentCount: 0,
        failedCount: 0,
        lastSentUserId: 0,
        createdByAdminId: input.adminUserId,
        createdAt: now,
        completedAt: totalTargets === 0 ? now : null,
      })
      .returning()
      .get();

    this.db
      .insert(auditLogs)
      .values({
        adminUserId: input.adminUserId,
        action: 'campaign.launch',
        targetType: 'campaign',
        targetId: String(created.id),
        ipAddress: input.meta?.ipAddress ?? null,
        userAgent: input.meta?.userAgent ?? null,
        payloadJson: JSON.stringify({
          title: created.title,
          audience: created.audience,
          totalTargets,
        }),
        createdAt: now,
      })
      .run();

    if (totalTargets > 0) {
      if (this.scheduleTickCallback) {
        this.scheduleTickCallback(150);
      } else {
        void this.dispatchCampaignFromCursor(created.id);
      }
    }

    return created;
  }

  pauseCampaign(campaignId: number, adminUserId: number) {
    const now = Date.now();
    const updated = this.db
      .update(campaigns)
      .set({ status: 'paused', pausedAt: now })
      .where(and(eq(campaigns.id, campaignId), eq(campaigns.status, 'sending')))
      .returning()
      .get();
    if (updated) {
      this.db
        .insert(auditLogs)
        .values({
          adminUserId,
          action: 'campaign.pause',
          targetType: 'campaign',
          targetId: String(campaignId),
          payloadJson: JSON.stringify({ status: 'paused' }),
          createdAt: now,
        })
        .run();
    }
    return updated ?? null;
  }

  resumeCampaign(campaignId: number, adminUserId: number) {
    const now = Date.now();
    const updated = this.db
      .update(campaigns)
      .set({ status: 'sending', pausedAt: null })
      .where(and(eq(campaigns.id, campaignId), eq(campaigns.status, 'paused')))
      .returning()
      .get();
    if (updated) {
      this.db
        .insert(auditLogs)
        .values({
          adminUserId,
          action: 'campaign.resume',
          targetType: 'campaign',
          targetId: String(campaignId),
          payloadJson: JSON.stringify({ status: 'sending' }),
          createdAt: now,
        })
        .run();
      if (this.scheduleTickCallback) {
        this.scheduleTickCallback(150);
      } else {
        void this.dispatchCampaignFromCursor(updated.id);
      }
    }
    return updated ?? null;
  }

  cancelCampaign(campaignId: number, adminUserId: number) {
    const now = Date.now();
    const updated = this.db
      .update(campaigns)
      .set({ status: 'cancelled', cancelledAt: now, completedAt: now })
      .where(
        and(
          eq(campaigns.id, campaignId),
          sql`${campaigns.status} IN ('sending', 'paused', 'draft')`,
        ),
      )
      .returning()
      .get();
    if (updated) {
      this.db
        .insert(auditLogs)
        .values({
          adminUserId,
          action: 'campaign.cancel',
          targetType: 'campaign',
          targetId: String(campaignId),
          payloadJson: JSON.stringify({ status: 'cancelled' }),
          createdAt: now,
        })
        .run();
    }
    return updated ?? null;
  }

  resumeInterruptedCampaigns(): number {
    const interrupted = this.db
      .select({ id: campaigns.id })
      .from(campaigns)
      .where(eq(campaigns.status, 'sending'))
      .all();
    if (interrupted.length > 0 && this.scheduleTickCallback) {
      this.scheduleTickCallback(500);
    } else {
      for (const c of interrupted) {
        void this.dispatchCampaignFromCursor(c.id);
      }
    }
    return interrupted.length;
  }

  /**
   * Cooperative batch runner for Durable Object alarms so large broadcasts
   * never exceed Cloudflare's per-invocation subrequest/CPU limits.
   * Returns `true` if another tick should be scheduled (`delayMs`).
   */
  async processAlarmBatch(maxMessages = 15): Promise<{ hasMore: boolean; nextDelayMs: number }> {
    const active = this.db
      .select()
      .from(campaigns)
      .where(eq(campaigns.status, 'sending'))
      .orderBy(asc(campaigns.id))
      .limit(1)
      .get();
    if (!active) {
      return { hasMore: false, nextDelayMs: 0 };
    }
    if (this.activeRunners.has(active.id)) {
      return { hasMore: true, nextDelayMs: 1500 };
    }
    this.activeRunners.add(active.id);
    try {
      let sent = active.sentCount;
      let failed = active.failedCount;
      let lastSentUserId = active.lastSentUserId;

      const batch = this.resolveTargetBatch(active.audience, lastSentUserId, maxMessages);
      if (batch.length === 0) {
        this.db
          .update(campaigns)
          .set({ status: 'completed', completedAt: Date.now() })
          .where(and(eq(campaigns.id, active.id), eq(campaigns.status, 'sending')))
          .run();
        const remainingActive = this.db
          .select({ id: campaigns.id })
          .from(campaigns)
          .where(eq(campaigns.status, 'sending'))
          .limit(1)
          .get();
        return { hasMore: Boolean(remainingActive), nextDelayMs: remainingActive ? 500 : 0 };
      }

      const replyMarkup = this.buildReplyMarkup(
        active.ctaType as CampaignCtaType,
        active.ctaLabel,
        active.ctaUrl,
      );

      for (const chatId of batch) {
        const cur = this.db
          .select({ status: campaigns.status })
          .from(campaigns)
          .where(eq(campaigns.id, active.id))
          .get();
        if (!cur || cur.status !== 'sending') {
          return { hasMore: false, nextDelayMs: 0 };
        }
        try {
          await runWithMessageKind('campaign', () =>
            this.bot.api.sendMessage(chatId, active.messageText, {
              parse_mode: 'HTML',
              ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
            }),
          );
          sent++;
          lastSentUserId = chatId;
        } catch (err: unknown) {
          const retryAfter = getRetryAfterSeconds(err);
          if (retryAfter > 0 && retryAfter <= 120) {
            this.db
              .update(campaigns)
              .set({ lastSentUserId, sentCount: sent, failedCount: failed })
              .where(eq(campaigns.id, active.id))
              .run();
            return { hasMore: true, nextDelayMs: (retryAfter + 1) * 1000 };
          }
          failed++;
          lastSentUserId = chatId;
          if (isTelegramForbidden403(err)) {
            this.db
              .update(users)
              .set({ botBlockedAt: Date.now(), updatedAt: Date.now() })
              .where(eq(users.id, chatId))
              .run();
          }
        }
      }

      this.db
        .update(campaigns)
        .set({ lastSentUserId, sentCount: sent, failedCount: failed })
        .where(eq(campaigns.id, active.id))
        .run();

      const more = this.resolveTargetBatch(active.audience, lastSentUserId, 1);
      if (more.length === 0) {
        this.db
          .update(campaigns)
          .set({ status: 'completed', completedAt: Date.now() })
          .where(and(eq(campaigns.id, active.id), eq(campaigns.status, 'sending')))
          .run();
      }

      const anySending = this.db
        .select({ id: campaigns.id })
        .from(campaigns)
        .where(eq(campaigns.status, 'sending'))
        .limit(1)
        .get();
      return { hasMore: Boolean(anySending), nextDelayMs: anySending ? 1000 : 0 };
    } finally {
      this.activeRunners.delete(active.id);
    }
  }

  async dispatchCampaignFromCursor(campaignId: number): Promise<void> {
    if (this.activeRunners.has(campaignId)) return;
    this.activeRunners.add(campaignId);

    try {
      const initial = this.db.select().from(campaigns).where(eq(campaigns.id, campaignId)).get();
      if (!initial || initial.status !== 'sending') return;

      let sent = initial.sentCount;
      let failed = initial.failedCount;
      let lastSentUserId = initial.lastSentUserId;

      const replyMarkup = this.buildReplyMarkup(
        initial.ctaType as CampaignCtaType,
        initial.ctaLabel,
        initial.ctaUrl,
      );

      while (true) {
        const current = this.db
          .select({ status: campaigns.status })
          .from(campaigns)
          .where(eq(campaigns.id, campaignId))
          .get();
        if (!current || current.status !== 'sending') {
          return;
        }

        const batch = this.resolveTargetBatch(initial.audience, lastSentUserId, 50);
        if (batch.length === 0) {
          break;
        }

        for (const chatId of batch) {
          const check = this.db
            .select({ status: campaigns.status })
            .from(campaigns)
            .where(eq(campaigns.id, campaignId))
            .get();
          if (!check || check.status !== 'sending') {
            return;
          }

          try {
            await runWithMessageKind('campaign', () =>
              this.bot.api.sendMessage(chatId, initial.messageText, {
                parse_mode: 'HTML',
                ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
              }),
            );
            sent++;
          } catch (err: unknown) {
            const retryAfter = getRetryAfterSeconds(err);
            if (retryAfter > 0 && retryAfter <= 60) {
              await new Promise((r) => setTimeout(r, (retryAfter + 1) * 1000));
              try {
                await runWithMessageKind('campaign', () =>
                  this.bot.api.sendMessage(chatId, initial.messageText, {
                    parse_mode: 'HTML',
                    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
                  }),
                );
                sent++;
              } catch (retryErr: unknown) {
                failed++;
                if (isTelegramForbidden403(retryErr)) {
                  this.db
                    .update(users)
                    .set({ botBlockedAt: Date.now(), updatedAt: Date.now() })
                    .where(eq(users.id, chatId))
                    .run();
                }
              }
            } else {
              failed++;
              if (isTelegramForbidden403(err)) {
                this.db
                  .update(users)
                  .set({ botBlockedAt: Date.now(), updatedAt: Date.now() })
                  .where(eq(users.id, chatId))
                  .run();
              }
            }
          }

          lastSentUserId = chatId;
          await new Promise((r) => setTimeout(r, 50)); // <= 20 msg/sec
        }

        this.db
          .update(campaigns)
          .set({
            lastSentUserId,
            sentCount: sent,
            failedCount: failed,
          })
          .where(eq(campaigns.id, campaignId))
          .run();
      }

      this.db
        .update(campaigns)
        .set({
          lastSentUserId,
          sentCount: sent,
          failedCount: failed,
          status: 'completed',
          completedAt: Date.now(),
        })
        .where(and(eq(campaigns.id, campaignId), eq(campaigns.status, 'sending')))
        .run();
      logger.info('campaign', 'Campaign broadcast completed', { campaignId, sent, failed });
    } catch (err) {
      logger.error('campaign', 'Campaign dispatch error', { campaignId, err });
      this.db
        .update(campaigns)
        .set({
          status: 'failed',
          errorSummary: err instanceof Error ? err.message.slice(0, 300) : 'Unknown error',
        })
        .where(eq(campaigns.id, campaignId))
        .run();
    } finally {
      this.activeRunners.delete(campaignId);
    }
  }
}
