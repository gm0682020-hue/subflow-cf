import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface CommandRunner {
  exec(
    cmd: string,
    args: string[],
    opts?: {
      cwd?: string;
      env?: Record<string, string | undefined>;
      stdin?: string;
      stream?: boolean;
    },
  ): Promise<ExecResult>;
}

export class SystemCommandRunner implements CommandRunner {
  async exec(
    cmd: string,
    args: string[],
    opts: {
      cwd?: string;
      env?: Record<string, string | undefined>;
      stdin?: string;
      stream?: boolean;
    } = {},
  ): Promise<ExecResult> {
    const mergedEnv = { ...process.env, ...(opts.env ?? {}) };
    const isWindowsCmd =
      process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd);

    return new Promise((resolve, reject) => {
      const child = spawn(cmd, args, {
        cwd: opts.cwd,
        env: mergedEnv,
        stdio: [opts.stdin !== undefined ? 'pipe' : 'inherit', 'pipe', 'pipe'],
        shell: isWindowsCmd,
        windowsHide: true,
      });

      let stdout = '';
      let stderr = '';

      child.stdout?.on('data', (chunk: Buffer) => {
        const s = chunk.toString('utf8');
        stdout += s;
        if (opts.stream) process.stdout.write(s);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        const s = chunk.toString('utf8');
        stderr += s;
        if (opts.stream) process.stderr.write(s);
      });

      child.on('error', reject);
      child.on('close', (code) => {
        resolve({
          exitCode: code ?? 1,
          stdout,
          stderr,
        });
      });

      if (opts.stdin !== undefined && child.stdin) {
        child.stdin.write(opts.stdin);
        child.stdin.end();
      }
    });
  }
}

export interface DetectedTools {
  nodeBin: string | null;
  nodeMajor: number;
  npmBin: string | null;
  gitBin: string | null;
}

function getCandidateExecutableDirs(): string[] {
  const dirs = new Set<string>();
  const pathVar = process.env.PATH ?? process.env.Path ?? '';
  for (const part of pathVar.split(path.delimiter)) {
    if (part.trim()) dirs.add(part.trim());
  }
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles ?? 'C:\\Program Files';
    const localApp = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
    dirs.add(path.join(pf, 'nodejs'));
    dirs.add(path.join(pf, 'Git', 'cmd'));
    dirs.add(path.join(localApp, 'Programs', 'nodejs'));
    dirs.add(path.join(localApp, 'Programs', 'Git', 'cmd'));
  } else {
    dirs.add('/usr/local/bin');
    dirs.add('/usr/bin');
    dirs.add('/opt/homebrew/bin');
    dirs.add(path.join(os.homedir(), '.nvm', 'current', 'bin'));
  }
  return Array.from(dirs);
}

export function findSystemExecutable(names: string[]): string | null {
  const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  for (const dir of getCandidateExecutableDirs()) {
    for (const base of names) {
      for (const ext of exts) {
        const full = path.join(dir, `${base}${ext}`);
        try {
          if (fs.existsSync(full) && fs.statSync(full).isFile()) {
            return full;
          }
        } catch {
          // ignore permission errors
        }
      }
    }
  }
  return null;
}

export function getNodeMajorVersion(nodeBin: string): number {
  try {
    const res = spawnSync(nodeBin, ['-p', 'process.versions.node'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (res.status !== 0) return 0;
    const major = Number((res.stdout ?? '').trim().split('.')[0]);
    return Number.isFinite(major) ? major : 0;
  } catch {
    return 0;
  }
}

export function detectSystemTools(): DetectedTools {
  let nodeBin = findSystemExecutable(['node']);
  let nodeMajor = nodeBin ? getNodeMajorVersion(nodeBin) : 0;

  // Fallback if running non-SEA normal node directly
  if ((!nodeBin || nodeMajor < 22) && path.basename(process.execPath).toLowerCase().startsWith('node')) {
    const selfMajor = getNodeMajorVersion(process.execPath);
    if (selfMajor >= 22) {
      nodeBin = process.execPath;
      nodeMajor = selfMajor;
    }
  }

  const npmBin = findSystemExecutable(['npm']);
  const gitBin = findSystemExecutable(['git']);

  return {
    nodeBin: nodeMajor >= 22 ? nodeBin : null,
    nodeMajor,
    npmBin,
    gitBin,
  };
}

export async function tryAutoInstallPrerequisites(
  tools: DetectedTools,
  runner: CommandRunner,
): Promise<DetectedTools> {
  const needsNode = !tools.nodeBin || tools.nodeMajor < 22;
  const needsGit = !tools.gitBin;

  if (!needsNode && !needsGit) return tools;

  if (process.platform === 'win32') {
    const winget = findSystemExecutable(['winget']);
    if (winget) {
      if (needsNode) {
        await runner.exec(
          winget,
          ['install', '-e', '--id', 'OpenJS.NodeJS.LTS', '--accept-package-agreements', '--accept-source-agreements'],
          { stream: true },
        );
      }
      if (needsGit) {
        await runner.exec(
          winget,
          ['install', '-e', '--id', 'Git.Git', '--accept-package-agreements', '--accept-source-agreements'],
          { stream: true },
        );
      }
    }
  } else if (process.platform === 'darwin') {
    const brew = findSystemExecutable(['brew']);
    if (brew) {
      if (needsNode) await runner.exec(brew, ['install', 'node@22'], { stream: true });
      if (needsGit) await runner.exec(brew, ['install', 'git'], { stream: true });
    }
  }

  return detectSystemTools();
}

export function isSubflowCfWorkspace(dir: string): boolean {
  try {
    const pkgPath = path.join(dir, 'package.json');
    const workerCfg = path.join(dir, 'packages', 'worker', 'wrangler.jsonc');
    if (!fs.existsSync(pkgPath) || !fs.existsSync(workerCfg)) return false;
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { name?: string };
    return pkg.name === 'subflow-cf';
  } catch {
    return false;
  }
}

export async function ensureWorkspaceRepo(opts: {
  workspaceDir: string;
  repoUrl: string;
  branch: string;
  gitBin: string;
  npmBin: string;
  runner: CommandRunner;
}): Promise<{ workspaceDir: string; clonedFresh: boolean }> {
  const targetDir = path.resolve(opts.workspaceDir);
  let clonedFresh = false;

  if (!isSubflowCfWorkspace(targetDir)) {
    if (fs.existsSync(targetDir) && fs.readdirSync(targetDir).length > 0) {
      throw new Error(
        `Directory "${targetDir}" exists and is not a subflow-cf checkout. Choose another --dir.`,
      );
    }
    fs.mkdirSync(path.dirname(targetDir), { recursive: true });
    const cloneRes = await opts.runner.exec(
      opts.gitBin,
      ['clone', '--branch', opts.branch, '--depth', '1', opts.repoUrl, targetDir],
      { stream: true },
    );
    if (cloneRes.exitCode !== 0) {
      throw new Error(`git clone failed (${cloneRes.exitCode}): ${cloneRes.stderr || cloneRes.stdout}`);
    }
    clonedFresh = true;
  }

  const nodeModulesOk = fs.existsSync(path.join(targetDir, 'node_modules', 'wrangler', 'bin', 'wrangler.js'));
  if (clonedFresh || !nodeModulesOk) {
    const npmArgs = fs.existsSync(path.join(targetDir, 'package-lock.json')) ? ['ci'] : ['install'];
    const installRes = await opts.runner.exec(opts.npmBin, npmArgs, {
      cwd: targetDir,
      stream: true,
    });
    if (installRes.exitCode !== 0) {
      throw new Error(`npm ${npmArgs[0]} failed (${installRes.exitCode}).`);
    }
  }

  return { workspaceDir: targetDir, clonedFresh };
}
