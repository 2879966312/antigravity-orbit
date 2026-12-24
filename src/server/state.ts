import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_ORBIT_CONFIG } from '../shared/naming.js';
import type { OrbitConfig, PendingOp, UndoBatch } from '../shared/types.js';
import { atomicWriteFile } from './paths.js';

export class OrbitStateStore {
  readonly dataDir: string;
  readonly configPath: string;
  readonly queuePath: string;
  readonly historyPath: string;
  readonly watcherPidPath: string;
  readonly summariesPath: string;

  constructor(dataDir?: string) {
    this.dataDir = dataDir
      ? path.resolve(dataDir)
      : path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'antigravity-orbit');
    this.configPath = path.join(this.dataDir, 'config.json');
    this.queuePath = path.join(this.dataDir, 'pending_ops.json');
    this.historyPath = path.join(this.dataDir, 'undo_history.jsonl');
    this.watcherPidPath = path.join(this.dataDir, 'watcher.pid');
    this.summariesPath = path.join(this.dataDir, 'summaries.json');
    fs.mkdirSync(this.dataDir, { recursive: true });
  }

  loadConfig(): OrbitConfig {
    if (!fs.existsSync(this.configPath)) return structuredClone(DEFAULT_ORBIT_CONFIG);
    try {
      const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8')) as Partial<OrbitConfig>;
      return {
        ...structuredClone(DEFAULT_ORBIT_CONFIG),
        lang: parsed.lang === 'en' ? 'en' : 'zh',
        namingPreset:
          parsed.namingPreset === 'en_bracket' || parsed.namingPreset === 'none'
            ? parsed.namingPreset
            : 'zh_bracket',
        autoRewriteOnMove:
          typeof parsed.autoRewriteOnMove === 'boolean'
            ? parsed.autoRewriteOnMove
            : DEFAULT_ORBIT_CONFIG.autoRewriteOnMove,
        transitionRules: Array.isArray(parsed.transitionRules)
          ? parsed.transitionRules
          : structuredClone(DEFAULT_ORBIT_CONFIG.transitionRules),
        defaultTagPalette: Array.isArray(parsed.defaultTagPalette)
          ? parsed.defaultTagPalette
          : [...DEFAULT_ORBIT_CONFIG.defaultTagPalette],
      };
    } catch {
      return structuredClone(DEFAULT_ORBIT_CONFIG);
    }
  }

  loadSummaries(): Record<string, string> {
    if (!fs.existsSync(this.summariesPath)) return {};
    try {
      const parsed = JSON.parse(fs.readFileSync(this.summariesPath, 'utf8'));
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
    } catch {
      return {};
    }
  }

  saveSummaries(updates: Record<string, string>): void {
    const cur = this.loadSummaries();
    let changed = false;
    for (const [id, text] of Object.entries(updates)) {
      const clean = String(text || '').trim();
      if (clean && cur[id] !== clean) {
        cur[id] = clean;
        changed = true;
      }
    }
    if (changed) {
      atomicWriteFile(this.summariesPath, JSON.stringify(cur, null, 2));
    }
  }

  saveConfig(next: OrbitConfig): OrbitConfig {
    atomicWriteFile(this.configPath, JSON.stringify(next, null, 2));
    return next;
  }

  loadQueue(): PendingOp[] {
    if (!fs.existsSync(this.queuePath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.queuePath, 'utf8'));
      return Array.isArray(parsed) ? (parsed as PendingOp[]) : [];
    } catch {
      return [];
    }
  }

  saveQueue(ops: PendingOp[]): void {
    atomicWriteFile(this.queuePath, JSON.stringify(ops, null, 2));
  }

  clearQueue(): void {
    this.saveQueue([]);
  }

  appendUndoBatch(batch: UndoBatch): void {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.appendFileSync(this.historyPath, `${JSON.stringify(batch)}\n`, 'utf8');
  }

  readUndoHistory(): UndoBatch[] {
    if (!fs.existsSync(this.historyPath)) return [];
    try {
      return fs
        .readFileSync(this.historyPath, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => JSON.parse(l) as UndoBatch);
    } catch {
      return [];
    }
  }

  popLastUndoBatch(): UndoBatch | null {
    const list = this.readUndoHistory();
    if (list.length === 0) return null;
    const last = list.pop()!;
    atomicWriteFile(
      this.historyPath,
      list.length ? `${list.map((b) => JSON.stringify(b)).join('\n')}\n` : '',
    );
    return last;
  }

  isWatcherAlive(): boolean {
    if (!fs.existsSync(this.watcherPidPath)) return false;
    try {
      const pid = Number(fs.readFileSync(this.watcherPidPath, 'utf8').trim());
      if (!Number.isInteger(pid) || pid <= 0) return false;
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  setWatcherPid(pid: number | null): void {
    if (pid === null) {
      try {
        fs.unlinkSync(this.watcherPidPath);
      } catch {
        // ignore
      }
      return;
    }
    atomicWriteFile(this.watcherPidPath, String(pid));
  }
}
