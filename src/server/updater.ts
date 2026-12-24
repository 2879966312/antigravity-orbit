import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PluginUpdateInfo, PluginUpdateState } from '../shared/types.js';
import { atomicWriteFile } from './paths.js';
import { fetchBufferWithProxy } from './proxy.js';

declare const __ORBIT_VERSION__: string | undefined;

export const GITHUB_REPO_OWNER = '2879966312';
export const GITHUB_REPO_NAME = 'antigravity-orbit';
export const GITHUB_LATEST_RELEASE_URL = `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/latest`;
export const BUNDLE_ASSET_NAME = 'antigravity-orbit-bundle.zip';
export const UPDATE_CHECK_TTL_MS = 6 * 60 * 60 * 1000;
const STALE_IN_PROGRESS_MS = 2 * 60 * 1000;

export type UpdateFetcher = (
  url: string,
  opts?: { headers?: Record<string, string>; timeoutMs?: number; maxBytes?: number },
) => Promise<{ status: number; body: Buffer }>;

export function resolveDefaultPluginDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  if (fs.existsSync(path.join(here, 'plugin.json'))) {
    return here;
  }
  return path.join(os.homedir(), '.gemini', 'config', 'plugins', 'antigravity-orbit');
}

export function getInstalledPluginVersion(pluginDir?: string): string {
  const candidates = [
    pluginDir ? path.join(pluginDir, 'plugin.json') : '',
    path.join(resolveDefaultPluginDir(), 'plugin.json'),
  ].filter(Boolean);
  for (const manifest of candidates) {
    if (!fs.existsSync(manifest)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { version?: string };
      if (typeof parsed.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim().replace(/^v/i, '');
      }
    } catch {
      // ignore malformed manifest
    }
  }
  if (typeof __ORBIT_VERSION__ === 'string' && __ORBIT_VERSION__.trim()) {
    return __ORBIT_VERSION__.trim().replace(/^v/i, '');
  }
  return '1.0.4';
}

export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const clean = String(v || '').trim().replace(/^v/i, '');
    const [core, pre] = clean.split('-', 2);
    const nums = core.split('.').map((n) => Number.parseInt(n, 10) || 0);
    return {
      major: nums[0] || 0,
      minor: nums[1] || 0,
      patch: nums[2] || 0,
      pre: pre || '',
    };
  };
  const x = parse(a);
  const y = parse(b);
  if (x.major !== y.major) return x.major > y.major ? 1 : -1;
  if (x.minor !== y.minor) return x.minor > y.minor ? 1 : -1;
  if (x.patch !== y.patch) return x.patch > y.patch ? 1 : -1;
  if (!x.pre && !y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre.localeCompare(y.pre);
}

export function readUpdateCheckCache(dataDir: string): PluginUpdateInfo | null {
  const cachePath = path.join(dataDir, 'update-check.json');
  if (!fs.existsSync(cachePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(cachePath, 'utf8')) as PluginUpdateInfo;
  } catch {
    return null;
  }
}

export function readUpdateState(dataDir: string): PluginUpdateState {
  const statePath = path.join(dataDir, 'update-state.json');
  if (!fs.existsSync(statePath)) return { status: 'idle', updatedAt: 0 };
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8')) as PluginUpdateState;
    if (
      ['downloading', 'verifying', 'installing'].includes(parsed.status) &&
      Date.now() - (parsed.updatedAt || 0) > STALE_IN_PROGRESS_MS
    ) {
      return {
        status: 'failed',
        targetVersion: parsed.targetVersion,
        error: 'Update timed out',
        updatedAt: parsed.updatedAt,
      };
    }
    return parsed;
  } catch {
    return { status: 'idle', updatedAt: 0 };
  }
}

export function writeUpdateState(dataDir: string, state: PluginUpdateState): PluginUpdateState {
  const statePath = path.join(dataDir, 'update-state.json');
  atomicWriteFile(statePath, JSON.stringify(state, null, 2));
  return state;
}

export async function checkForPluginUpdate(opts: {
  pluginDir?: string;
  dataDir: string;
  force?: boolean;
  fetcher?: UpdateFetcher;
}): Promise<PluginUpdateInfo> {
  const pluginDir = opts.pluginDir || resolveDefaultPluginDir();
  const currentVersion = getInstalledPluginVersion(pluginDir);
  const cached = readUpdateCheckCache(opts.dataDir);
  if (!opts.force && cached && !cached.error && Date.now() - cached.checkedAt < UPDATE_CHECK_TTL_MS) {
    const latestVersion = cached.latestVersion || currentVersion;
    return {
      ...cached,
      currentVersion,
      hasUpdate: compareVersions(latestVersion, currentVersion) > 0,
    };
  }

  const fetcher = opts.fetcher || fetchBufferWithProxy;
  const cachePath = path.join(opts.dataDir, 'update-check.json');

  try {
    const res = await fetcher(GITHUB_LATEST_RELEASE_URL, {
      headers: { Accept: 'application/vnd.github+json' },
      timeoutMs: 10_000,
      maxBytes: 1024 * 1024,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`GitHub API HTTP ${res.status}`);
    }
    const release = JSON.parse(res.body.toString('utf8')) as {
      tag_name?: string;
      html_url?: string;
      published_at?: string;
      body?: string;
      assets?: Array<{
        name?: string;
        browser_download_url?: string;
        size?: number;
        digest?: string;
      }>;
    };

    const latestVersion = String(release.tag_name || '').trim().replace(/^v/i, '') || currentVersion;
    const bundle = (release.assets || []).find((a) => a.name === BUNDLE_ASSET_NAME);
    const shaMatch = typeof bundle?.digest === 'string' ? /^sha256:([0-9a-f]{64})$/i.exec(bundle.digest.trim()) : null;

    const info: PluginUpdateInfo = {
      currentVersion,
      latestVersion,
      hasUpdate: compareVersions(latestVersion, currentVersion) > 0,
      releaseUrl: release.html_url || `https://github.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases`,
      assetUrl: bundle?.browser_download_url || null,
      assetSha256: shaMatch ? shaMatch[1].toLowerCase() : null,
      assetSize: typeof bundle?.size === 'number' ? bundle.size : null,
      releaseNotes: String(release.body || '').trim().slice(0, 600),
      publishedAt: release.published_at || null,
      checkedAt: Date.now(),
      error: null,
    };
    atomicWriteFile(cachePath, JSON.stringify(info, null, 2));
    return info;
  } catch (err) {
    const message = (err as Error).message || 'Failed to check GitHub releases';
    if (cached && !cached.error) {
      return {
        ...cached,
        currentVersion,
        hasUpdate: compareVersions(cached.latestVersion, currentVersion) > 0,
        error: message,
      };
    }
    return {
      currentVersion,
      latestVersion: currentVersion,
      hasUpdate: false,
      releaseUrl: `https://github.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases`,
      assetUrl: null,
      assetSha256: null,
      assetSize: null,
      releaseNotes: '',
      publishedAt: null,
      checkedAt: Date.now(),
      error: message,
    };
  }
}

export function extractZipArchive(zipPath: string, destDir: string): void {
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });
  if (process.platform === 'win32') {
    const res = spawnSync('tar.exe', ['-xf', zipPath, '-C', destDir], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30_000,
    });
    if (res.status !== 0) {
      throw new Error(`tar.exe extract failed: ${(res.stderr || res.stdout || '').trim()}`);
    }
    return;
  }
  const res = spawnSync('unzip', ['-o', zipPath, '-d', destDir], {
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (res.status !== 0) {
    throw new Error(`unzip failed: ${(res.stderr || res.stdout || '').trim()}`);
  }
}

export function applyStagedPluginUpdate(opts: {
  stagedDir: string;
  pluginDir: string;
  backupDir: string;
}): void {
  const { stagedDir, pluginDir, backupDir } = opts;
  if (!fs.existsSync(path.join(stagedDir, 'plugin.json')) || !fs.existsSync(path.join(stagedDir, 'server.mjs'))) {
    throw new Error('Staged update bundle is missing plugin.json or server.mjs');
  }

  fs.rmSync(backupDir, { recursive: true, force: true });
  fs.mkdirSync(backupDir, { recursive: true });
  if (fs.existsSync(pluginDir)) {
    fs.cpSync(pluginDir, backupDir, { recursive: true });
  }

  try {
    fs.mkdirSync(pluginDir, { recursive: true });
    for (const entry of fs.readdirSync(stagedDir)) {
      const src = path.join(stagedDir, entry);
      const dst = path.join(pluginDir, entry);
      if (fs.statSync(src).isDirectory()) {
        fs.rmSync(dst, { recursive: true, force: true });
        fs.cpSync(src, dst, { recursive: true });
      } else {
        fs.copyFileSync(src, dst);
      }
    }
    if (!fs.existsSync(path.join(pluginDir, 'plugin.json')) || !fs.existsSync(path.join(pluginDir, 'server.mjs'))) {
      throw new Error('Post-install verification failed');
    }
  } catch (err) {
    // Rollback to backup
    try {
      if (fs.existsSync(backupDir)) {
        fs.rmSync(pluginDir, { recursive: true, force: true });
        fs.mkdirSync(pluginDir, { recursive: true });
        fs.cpSync(backupDir, pluginDir, { recursive: true });
      }
    } catch {
      // ignore rollback secondary error
    }
    throw err;
  }
}

export async function runPluginUpdateJob(opts: {
  pluginDir?: string;
  dataDir: string;
  fetcher?: UpdateFetcher;
  applyInline?: boolean;
}): Promise<PluginUpdateState> {
  const pluginDir = opts.pluginDir || resolveDefaultPluginDir();
  const currentState = readUpdateState(opts.dataDir);
  if (['downloading', 'verifying', 'installing'].includes(currentState.status)) {
    return currentState;
  }

  const info = await checkForPluginUpdate({
    pluginDir,
    dataDir: opts.dataDir,
    force: true,
    fetcher: opts.fetcher,
  });

  if (!info.hasUpdate || !info.assetUrl) {
    const errMsg = info.error || (!info.hasUpdate ? 'Already on latest version' : 'No release bundle asset found');
    return writeUpdateState(opts.dataDir, {
      status: 'failed',
      targetVersion: info.latestVersion,
      error: errMsg,
      updatedAt: Date.now(),
    });
  }

  const updatesDir = path.join(opts.dataDir, 'updates');
  const zipPath = path.join(updatesDir, BUNDLE_ASSET_NAME);
  const stagedDir = path.join(updatesDir, 'staged');
  const backupDir = path.join(updatesDir, `backup-${info.currentVersion}`);
  fs.mkdirSync(updatesDir, { recursive: true });

  try {
    writeUpdateState(opts.dataDir, {
      status: 'downloading',
      targetVersion: info.latestVersion,
      message: `Downloading v${info.latestVersion}…`,
      updatedAt: Date.now(),
    });

    const fetcher = opts.fetcher || fetchBufferWithProxy;
    const dl = await fetcher(info.assetUrl, { timeoutMs: 60_000, maxBytes: 30 * 1024 * 1024 });
    if (dl.status < 200 || dl.status >= 300) {
      throw new Error(`Download failed with HTTP ${dl.status}`);
    }
    fs.writeFileSync(zipPath, dl.body);

    writeUpdateState(opts.dataDir, {
      status: 'verifying',
      targetVersion: info.latestVersion,
      message: 'Verifying SHA-256 checksum & extracting bundle…',
      updatedAt: Date.now(),
    });

    if (info.assetSha256) {
      const actualSha = crypto.createHash('sha256').update(dl.body).digest('hex').toLowerCase();
      if (actualSha !== info.assetSha256) {
        throw new Error(`SHA-256 mismatch: expected ${info.assetSha256.slice(0, 12)}, got ${actualSha.slice(0, 12)}`);
      }
    }

    extractZipArchive(zipPath, stagedDir);
    if (!fs.existsSync(path.join(stagedDir, 'plugin.json')) || !fs.existsSync(path.join(stagedDir, 'server.mjs'))) {
      throw new Error('Downloaded archive does not contain valid Orbit plugin files');
    }

    writeUpdateState(opts.dataDir, {
      status: 'installing',
      targetVersion: info.latestVersion,
      message: `Installing v${info.latestVersion}…`,
      updatedAt: Date.now(),
    });

    const here = path.dirname(fileURLToPath(import.meta.url));
    const workerSrc = path.join(here, 'update-worker.mjs');
    if (opts.applyInline || !fs.existsSync(workerSrc)) {
      applyStagedPluginUpdate({ stagedDir, pluginDir, backupDir });
      return writeUpdateState(opts.dataDir, {
        status: 'completed',
        targetVersion: info.latestVersion,
        message: `Updated to v${info.latestVersion}. Restart Antigravity to load the new version.`,
        needsRestart: true,
        updatedAt: Date.now(),
      });
    }

    // Copy worker outside pluginDir before spawning so Windows never holds a lock inside pluginDir
    const workerRunPath = path.join(updatesDir, 'update-worker.mjs');
    fs.copyFileSync(workerSrc, workerRunPath);
    const workerArgs = [
      workerRunPath,
      `--staged=${stagedDir}`,
      `--plugin=${pluginDir}`,
      `--backup=${backupDir}`,
      `--data-dir=${opts.dataDir}`,
      `--version=${info.latestVersion}`,
    ];

    if (process.platform === 'win32') {
      const cmdPath = path.join(updatesDir, 'orbit-update.cmd');
      const quotedArgs = workerArgs.map((a) => `"${a}"`).join(' ');
      const cmdBody = [
        '@echo off',
        'setlocal',
        'set ELECTRON_RUN_AS_NODE=1',
        `"${process.execPath}" ${quotedArgs}`,
        '',
      ].join('\r\n');
      atomicWriteFile(cmdPath, cmdBody);
      const explorer = process.env.SystemRoot
        ? path.join(process.env.SystemRoot, 'explorer.exe')
        : 'explorer.exe';
      const child = spawn(explorer, [cmdPath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
    } else {
      const child = spawn(process.execPath, workerArgs, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      });
      child.unref();
    }

    return readUpdateState(opts.dataDir);
  } catch (err) {
    return writeUpdateState(opts.dataDir, {
      status: 'failed',
      targetVersion: info.latestVersion,
      error: (err as Error).message || 'Update failed',
      updatedAt: Date.now(),
    });
  }
}
