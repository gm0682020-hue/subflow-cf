import type { AuditService } from './audit.service.js';

export const DEFAULT_GITHUB_REPO = 'gm0682020-hue/subflow-cf';
export const PUBLIC_GITHUB_REPO = DEFAULT_GITHUB_REPO;
export const WORKER_APP_VERSION = '1.1.1-cf.2';
export const CANONICAL_UPGRADE_COMMAND = 'npm run deploy:all';

export function resolveGithubRepoSlug(override?: string): string {
  const cand = (override ?? '').trim();
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cand)) {
    return cand;
  }
  return DEFAULT_GITHUB_REPO;
}

export interface SystemUpdateStatus {
  currentVersion: string;
  gitCommit: string;
  gitBranch: string;
  repoSlug: string;
  latestVersion: string | null;
  releaseName: string | null;
  releaseUrl: string | null;
  publishedAt: string | null;
  releaseNotes: string | null;
  updateAvailable: boolean;
  updaterMode: 'systemd_path' | 'manual_cli';
  updateState: 'idle' | 'queued' | 'running' | 'completed' | 'failed';
  updateMessage: string | null;
  checkedAt: number;
  checkError: string | null;
  manualCommand: string;
  totalInstalls: number | null;
  totalReleaseDownloads: number | null;
}

export function normalizeSemver(raw: string): [number, number, number, number] | null {
  const clean = raw.trim().replace(/^v/i, '');
  const m = clean.match(/^(\d+)\.(\d+)\.(\d+)(?:-cf\.(\d+))?/i);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? Number(m[4]) : 0];
}

export function compareSemver(a: string, b: string): number {
  const pa = normalizeSemver(a);
  const pb = normalizeSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 4; i++) {
    if (pa[i]! > pb[i]!) return 1;
    if (pa[i]! < pb[i]!) return -1;
  }
  return 0;
}

export class SystemUpdateService {
  private readonly currentVersion: string;
  private readonly gitCommit: string;
  private readonly gitBranch: string;
  private readonly repoSlug: string;
  private readonly auditService?: AuditService;
  private cachedRelease: {
    latestVersion: string | null;
    releaseName: string | null;
    releaseUrl: string | null;
    publishedAt: string | null;
    releaseNotes: string | null;
    totalInstalls: number | null;
    totalReleaseDownloads: number | null;
    checkedAt: number;
    checkError: string | null;
  } | null = null;

  constructor(opts: {
    dataDir?: string;
    appRoot?: string;
    auditService?: AuditService;
    githubRepo?: string;
    version?: string;
  } = {}) {
    this.currentVersion = opts.version?.trim() || WORKER_APP_VERSION;
    this.gitCommit = 'cloudflare';
    this.gitBranch = 'main';
    this.repoSlug = resolveGithubRepoSlug(opts.githubRepo);
    this.auditService = opts.auditService;
  }

  getCurrentVersion(): string {
    return this.currentVersion;
  }

  async checkUpdates(forceRefresh = false): Promise<SystemUpdateStatus> {
    const cacheFresh =
      !forceRefresh &&
      this.cachedRelease !== null &&
      Date.now() - this.cachedRelease.checkedAt < 5 * 60_000;

    if (!cacheFresh) {
      let latestVersion: string | null = null;
      let releaseName: string | null = null;
      let releaseUrl: string | null = `https://github.com/${this.repoSlug}/releases`;
      let publishedAt: string | null = null;
      let releaseNotes: string | null = null;
      let totalReleaseDownloads: number | null = null;
      let totalInstalls: number | null = null;
      let checkError: string | null = null;

      try {
        const headers = {
          Accept: 'application/vnd.github+json',
          'User-Agent': `SubFlow-Cloudflare/${this.currentVersion}`,
        };
        const res = await fetch(
          `https://api.github.com/repos/${this.repoSlug}/releases/latest`,
          { headers, signal: AbortSignal.timeout(5000) },
        );
        if (res.ok) {
          const data = (await res.json()) as {
            tag_name?: string;
            name?: string;
            html_url?: string;
            published_at?: string;
            body?: string;
            assets?: Array<{ download_count?: number }>;
          };
          latestVersion = (data.tag_name ?? '').replace(/^v/i, '').trim() || null;
          releaseName = data.name?.trim() || data.tag_name?.trim() || null;
          releaseUrl = data.html_url?.trim() || releaseUrl;
          publishedAt = data.published_at ?? null;
          releaseNotes = data.body ? data.body.slice(0, 1200) : null;
          if (Array.isArray(data.assets)) {
            totalReleaseDownloads = data.assets.reduce(
              (acc, a) => acc + (Number(a.download_count) || 0),
              0,
            );
          }
        } else {
          checkError = `GitHub HTTP ${res.status}`;
        }

        if (totalReleaseDownloads !== null) {
          totalInstalls = totalReleaseDownloads;
        }
      } catch (err) {
        checkError = err instanceof Error ? err.message : 'GitHub check unavailable';
      }

      this.cachedRelease = {
        latestVersion,
        releaseName,
        releaseUrl,
        publishedAt,
        releaseNotes,
        totalInstalls,
        totalReleaseDownloads,
        checkedAt: Date.now(),
        checkError,
      };
    }

    const rel = this.cachedRelease!;
    const updateAvailable =
      Boolean(rel.latestVersion) && compareSemver(rel.latestVersion!, this.currentVersion) > 0;

    return {
      currentVersion: this.currentVersion,
      gitCommit: this.gitCommit,
      gitBranch: this.gitBranch,
      repoSlug: this.repoSlug,
      latestVersion: rel.latestVersion,
      releaseName: rel.releaseName,
      releaseUrl: rel.releaseUrl,
      publishedAt: rel.publishedAt,
      releaseNotes: rel.releaseNotes,
      updateAvailable,
      updaterMode: 'manual_cli',
      updateState: 'idle',
      updateMessage: 'به‌روزرسانی ورکر کلادفلر با Wrangler CLI یا GitHub Actions انجام می‌شود.',
      checkedAt: rel.checkedAt,
      checkError: rel.checkError,
      manualCommand: CANONICAL_UPGRADE_COMMAND,
      totalInstalls: rel.totalInstalls,
      totalReleaseDownloads: rel.totalReleaseDownloads,
    };
  }

  triggerUpdate(
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
    locale = 'fa-IR',
  ): {
    started: boolean;
    mode: 'systemd_path' | 'manual_cli';
    manualCommand: string;
    message: string;
  } {
    const manualCommand = CANONICAL_UPGRADE_COMMAND;
    const isEn = locale === 'en-US';

    this.auditService?.record({
      adminUserId,
      action: 'system.update_trigger',
      targetType: 'system',
      targetId: this.currentVersion,
      ...meta,
      payload: { mode: 'cloudflare_workers_deploy', branch: this.gitBranch },
    });

    return {
      started: false,
      mode: 'manual_cli',
      manualCommand,
      message: isEn
        ? 'Cloudflare Workers runtime is immutable at edge; deploy new releases using Wrangler (`npm run deploy:all`).'
        : 'محیط Cloudflare Workers بدون دیسک لوکال است؛ برای ارتقا دستور `npm run deploy:all` را اجرا کنید.',
    };
  }
}
