CREATE TABLE IF NOT EXISTS `receipt_blobs` (
	`file_key` text PRIMARY KEY NOT NULL,
	`mime` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`sha256` text NOT NULL,
	`data` blob NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_receipt_blobs_created_at` ON `receipt_blobs` (`created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `backup_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`format` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`sha256` text NOT NULL,
	`tables_count` integer NOT NULL,
	`data` blob NOT NULL,
	`note` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_backup_snapshots_created_at` ON `backup_snapshots` (`created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `admin_totp_challenges` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`admin_user_id` integer NOT NULL REFERENCES `admin_users`(`id`) ON DELETE CASCADE,
	`attempts` integer DEFAULT 0 NOT NULL,
	`invalidated` integer DEFAULT 0 NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_admin_totp_challenges_expires` ON `admin_totp_challenges` (`expires_at`);
