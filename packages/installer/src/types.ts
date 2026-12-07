export type InstallerLang = 'fa' | 'en';
export type DeployTopology = 'unified' | 'split-pages';
export type SetupMode = 'full-cli' | 'web-setup';

export interface InstallerPlan {
  lang: InstallerLang;
  workspaceDir: string;
  repoUrl: string;
  branch: string;
  topology: DeployTopology;
  setupMode: SetupMode;
  workerName: string;
  miniappPagesName: string;
  adminPagesName: string;
  enableR2: boolean;
  r2BucketName: string;
  appName: string;
  appTitle: string;
  usernamePrefix: string;
  telegramBotToken: string;
  adminUsername: string;
  adminPassword: string;
  adminTelegramId: string;
  receiptArchiveChannelId: string;
  adminAlertChannelId: string;
  rootDomain: string;
  miniappDomain: string;
  panelDomain: string;
  publicUrl: string;
  cfApiToken?: string;
  cfAccountId?: string;
  fromVpsDbPath?: string;
  receiptsDir?: string;
  vpsEncryptionKey?: string;
  skipBuild?: boolean;
  skipVerify?: boolean;
  nonInteractive?: boolean;
}

export interface GeneratedSecrets {
  SETUP_BOOTSTRAP_TOKEN: string;
  WEBHOOK_PATH_SECRET: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  MINIAPP_JWT_SECRET: string;
  ADMIN_SESSION_SECRET: string;
  APP_ENCRYPTION_KEY: string;
  BACKUP_ENCRYPTION_KEY: string;
}

export interface InstallerResult {
  ok: true;
  topology: DeployTopology;
  setupMode: SetupMode;
  workspaceDir: string;
  accountId: string;
  accountName: string;
  workerName: string;
  workerUrl: string;
  miniappUrl: string;
  adminUrl: string;
  setupUrl: string | null;
  webhookUrl: string | null;
  botUsername: string | null;
  r2BucketName: string | null;
  adminUsername: string;
  adminPassword: string;
  credentialsFilePath: string;
  warnings: string[];
}
