import { sqliteTable, text, integer, blob, index } from 'drizzle-orm/sqlite-core';
import { adminUsers } from './schema.js';

export const receiptBlobs = sqliteTable(
  'receipt_blobs',
  {
    fileKey: text('file_key').primaryKey(),
    mime: text('mime').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    data: blob('data', { mode: 'buffer' }).notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('idx_receipt_blobs_created_at').on(t.createdAt)]
);

export const backupSnapshots = sqliteTable(
  'backup_snapshots',
  {
    id: text('id').primaryKey(),
    format: text('format').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    tablesCount: integer('tables_count').notNull(),
    data: blob('data', { mode: 'buffer' }).notNull(),
    note: text('note'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('idx_backup_snapshots_created_at').on(t.createdAt)]
);

export const adminTotpChallenges = sqliteTable(
  'admin_totp_challenges',
  {
    tokenHash: text('token_hash').primaryKey(),
    adminUserId: integer('admin_user_id')
      .notNull()
      .references(() => adminUsers.id, { onDelete: 'cascade' }),
    attempts: integer('attempts').notNull().default(0),
    invalidated: integer('invalidated').notNull().default(0),
    expiresAt: integer('expires_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('idx_admin_totp_challenges_expires').on(t.expiresAt)]
);
