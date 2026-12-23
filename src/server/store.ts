import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  analyzeConversationLocally,
  cleanSummarySnippet,
  isConversationUntriaged,
  rewriteTitleForTargetProject,
} from '../shared/naming.js';
import type {
  OrbitConfig,
  OrbitConversation,
  OrbitProject,
  OrbitSnapshot,
  PendingOp,
  TriageProposal,
} from '../shared/types.js';
import { resolveLsCredentials, updateConversationLive } from './lsClient.js';
import { atomicWriteFile, type GeminiPaths } from './paths.js';
import { readPbtxtFile, writePbtxtPatch } from './pbtxt.js';
import { extractSummaryPreviewFromProto } from './protoPatch.js';
import { applyQueueOffline, undoLastBatchOffline } from './offlineWorker.js';
import { OrbitStateStore } from './state.js';

interface SummaryRow {
  conversation_id: string;
  title?: string;
  preview?: string;
  step_count?: number;
  last_modified_time?: string;
  project_id?: string;
  raw_summary?: Uint8Array | null;
}

export class OrbitService {
  constructor(
    readonly paths: GeminiPaths,
    readonly stateStore: OrbitStateStore,
  ) {}

  listProjects(conversations: OrbitConversation[]): OrbitProject[] {
    const countMap = new Map<string, number>();
    for (const c of conversations) {
      if (!c.archived) {
        countMap.set(c.projectId, (countMap.get(c.projectId) || 0) + 1);
      }
    }

    const projects: OrbitProject[] = [
      {
        id: 'outside-of-project',
        name: 'Outside of Project',
        folderUris: [],
        fixed: true,
        conversationCount: countMap.get('outside-of-project') || 0,
      },
    ];

    if (fs.existsSync(this.paths.projectsDir)) {
      for (const fileName of fs.readdirSync(this.paths.projectsDir)) {
        if (!fileName.endsWith('.json')) continue;
        try {
          const raw = JSON.parse(
            fs.readFileSync(path.join(this.paths.projectsDir, fileName), 'utf8'),
          ) as {
            id?: string;
            name?: string;
            projectResources?: { resources?: Array<{ folderUri?: string }> };
            sidecar?: unknown;
          };
          // Skip internal sidecar pseudo-projects unless they hold conversations
          const id = raw.id || path.basename(fileName, '.json');
          const count = countMap.get(id) || 0;
          if (raw.sidecar && count === 0) continue;
          const uris = (raw.projectResources?.resources || [])
            .map((r) => r.folderUri)
            .filter((u): u is string => Boolean(u));
          projects.push({
            id,
            name: raw.name || id,
            folderUris: uris,
            conversationCount: count,
          });
        } catch {
          // ignore malformed project file
        }
      }
    }

    return projects;
  }

  listConversations(): OrbitConversation[] {
    const map = new Map<string, OrbitConversation>();
    const sources: Array<{ dbPath: string; source: 'antigravity' | 'antigravity-cli' }> = [
      { dbPath: this.paths.summariesDb, source: 'antigravity' },
      { dbPath: this.paths.cliSummariesDb, source: 'antigravity-cli' },
    ];

    for (const { dbPath, source } of sources) {
      if (!fs.existsSync(dbPath)) continue;
      let db: DatabaseSync | null = null;
      try {
        db = new DatabaseSync(dbPath, { readOnly: true });
        const rows = db
          .prepare(
            'SELECT conversation_id, title, preview, step_count, last_modified_time, project_id, raw_summary FROM conversation_summaries',
          )
          .all() as unknown as SummaryRow[];
        for (const r of rows) {
          if (!r.conversation_id) continue;
          if (map.has(r.conversation_id) && source === 'antigravity-cli') continue;
          const annPath = path.join(this.paths.annotationsDir, `${r.conversation_id}.pbtxt`);
          const ann = readPbtxtFile(annPath);
          const title = ann.title || (r.title || '').trim() || r.conversation_id;
          const rawPreview = r.raw_summary ? extractSummaryPreviewFromProto(r.raw_summary) : '';
          const summary = cleanSummarySnippet(r.preview || rawPreview || '');
          const stepCount = Number(r.step_count || 0);
          // Skip 0-step ghost stubs with no title
          if (stepCount === 0 && !ann.title && !(r.title || '').trim()) continue;

          const conv: OrbitConversation = {
            id: r.conversation_id,
            title,
            summary,
            projectId: r.project_id || 'outside-of-project',
            tags: ann.tags,
            pinned: ann.pinned,
            archived: ann.archived,
            lastModifiedTime: r.last_modified_time || '',
            stepCount,
            source,
            needsTriage: false,
          };
          conv.needsTriage = isConversationUntriaged(conv);
          map.set(r.conversation_id, conv);
        }
      } catch {
        // ignore read error if locked
      } finally {
        try {
          db?.close();
        } catch {
          // ignore
        }
      }
    }

    return Array.from(map.values()).sort((a, b) =>
      b.lastModifiedTime.localeCompare(a.lastModifiedTime),
    );
  }

  getSnapshot(): OrbitSnapshot {
    const config = this.stateStore.loadConfig();
    const creds = resolveLsCredentials();
    const conversations = this.listConversations();
    const projects = this.listProjects(conversations);
    const pendingOps = this.stateStore.loadQueue();
    const history = this.stateStore.readUndoHistory();
    const last = history.length ? history[history.length - 1] : null;

    return {
      config,
      lsConnected: Boolean(creds),
      lsAddress: creds?.baseUrl || null,
      projects,
      conversations,
      pendingOps,
      watcherActive: this.stateStore.isWatcherAlive(),
      lastAppliedBatch: last
        ? { batchId: last.batchId, timestamp: last.timestamp, appliedCount: last.appliedCount }
        : null,
      undoAvailable: history.length > 0,
    };
  }

  async updateConversationLiveOrQueue(
    conversationId: string,
    patch: { title?: string; tags?: string[]; pinned?: boolean; archived?: boolean },
  ): Promise<{ mode: 'live' | 'queued'; snapshot: OrbitSnapshot }> {
    const creds = resolveLsCredentials();
    let appliedLive = false;
    if (creds) {
      try {
        appliedLive = await updateConversationLive(conversationId, patch, creds);
      } catch {
        appliedLive = false;
      }
    }

    if (appliedLive) {
      // Also keep local pbtxt aligned when running live
      const annPath = path.join(this.paths.annotationsDir, `${conversationId}.pbtxt`);
      if (fs.existsSync(this.paths.annotationsDir)) {
        try {
          writePbtxtPatch(annPath, patch);
        } catch {
          // ignore
        }
      }
      return { mode: 'live', snapshot: this.getSnapshot() };
    }

    // Queue for safe offline application on exit
    const ops = this.stateStore.loadQueue().filter(
      (o) => !(o.kind === 'update_annotation' && o.conversationId === conversationId),
    );
    ops.push({
      id: `op-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      kind: 'update_annotation',
      conversationId,
      ...patch,
      createdAt: new Date().toISOString(),
    });
    this.stateStore.saveQueue(ops);
    return { mode: 'queued', snapshot: this.getSnapshot() };
  }

  savePendingOps(ops: PendingOp[], startWatcher = false, relaunchNow = false): OrbitSnapshot {
    this.stateStore.saveQueue(ops);
    if (relaunchNow && ops.length > 0) {
      this.spawnApplyAndRestart();
    } else if (startWatcher && ops.length > 0) {
      this.ensureExitWatcherRunning();
    }
    return this.getSnapshot();
  }

  generateLocalTriage(conversationIds?: string[]): TriageProposal[] {
    const config = this.stateStore.loadConfig();
    const convs = this.listConversations();
    const projects = this.listProjects(convs);
    const targets = conversationIds?.length
      ? convs.filter((c) => conversationIds.includes(c.id))
      : convs.filter((c) => c.needsTriage);
    return targets.map((c) => analyzeConversationLocally(c, projects, config));
  }

  computeMovePreviewTitle(conversationId: string, targetProjectName: string): string {
    const config = this.stateStore.loadConfig();
    const conv = this.listConversations().find((c) => c.id === conversationId);
    if (!conv) return '';
    return rewriteTitleForTargetProject(conv.title, targetProjectName, config);
  }

  updateConfig(patch: Partial<OrbitConfig>): OrbitSnapshot {
    const cur = this.stateStore.loadConfig();
    this.stateStore.saveConfig({ ...cur, ...patch });
    return this.getSnapshot();
  }

  applyOfflineNowIfIdle(): { appliedCount: number; snapshot: OrbitSnapshot } {
    const res = applyQueueOffline(this.paths, this.stateStore);
    return { appliedCount: res.appliedCount, snapshot: this.getSnapshot() };
  }

  undoLastBatch(): { undone: boolean; snapshot: OrbitSnapshot } {
    const res = undoLastBatchOffline(this.paths, this.stateStore);
    return { undone: Boolean(res), snapshot: this.getSnapshot() };
  }

  spawnApplyAndRestart(): boolean {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const workerScript = path.join(here, 'offline-worker.mjs');
    if (!fs.existsSync(workerScript)) return false;
    const exe = this.findAntigravityExe();
    const args = [
      workerScript,
      '--close-first',
      `--data-dir=${this.stateStore.dataDir}`,
      `--gemini-dir=${this.paths.geminiDir}`,
      ...(exe ? [`--relaunch=${exe}`] : []),
    ];

    if (process.platform === 'win32') {
      // Escape Electron Job Object via explorer.exe launching a static .cmd wrapper
      const cmdPath = path.join(this.stateStore.dataDir, 'orbit-relaunch.cmd');
      const quotedArgs = args.map((a) => `"${a}"`).join(' ');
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
      return true;
    }

    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    child.unref();
    return true;
  }

  ensureExitWatcherRunning(relaunch = false): boolean {
    if (this.stateStore.isWatcherAlive()) return true;
    const here = path.dirname(fileURLToPath(import.meta.url));
    const workerScript = path.join(here, 'offline-worker.mjs');
    if (!fs.existsSync(workerScript)) return false;

    const args = [
      workerScript,
      '--watch',
      `--data-dir=${this.stateStore.dataDir}`,
      `--gemini-dir=${this.paths.geminiDir}`,
    ];
    if (relaunch) {
      const exe = this.findAntigravityExe();
      if (exe) args.push(`--relaunch=${exe}`);
    }

    if (process.platform === 'win32') {
      const cmdPath = path.join(this.stateStore.dataDir, 'orbit-watch.cmd');
      const quotedArgs = args.map((a) => `"${a}"`).join(' ');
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
      return true;
    }

    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    child.unref();
    return true;
  }

  generateSmartLauncherScript(): string {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const workerScript = path.join(here, 'offline-worker.mjs');
    const exe = this.findAntigravityExe();
    if (process.platform === 'win32') {
      const outPath = path.join(os.homedir(), 'Desktop', 'Orbit-Launch-Antigravity.cmd');
      const nodeExe = process.execPath;
      const content = [
        '@echo off',
        'chcp 65001 >nul',
        'setlocal',
        'set ELECTRON_RUN_AS_NODE=1',
        `if exist "${this.stateStore.queuePath}" (`,
        `  "${nodeExe}" "${workerScript}" --apply-now --data-dir="${this.stateStore.dataDir}" --gemini-dir="${this.paths.geminiDir}" >nul 2>&1`,
        ')',
        `start "" "${exe || 'Antigravity.exe'}"`,
        '',
      ].join('\r\n');
      atomicWriteFile(outPath, content);
      return outPath;
    }
    const outPath = path.join(os.homedir(), 'Desktop', 'orbit-launch-antigravity.sh');
    const content = [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      `if [ -f "${this.stateStore.queuePath}" ]; then`,
      `  ELECTRON_RUN_AS_NODE=1 "${process.execPath}" "${workerScript}" --apply-now --data-dir="${this.stateStore.dataDir}" --gemini-dir="${this.paths.geminiDir}" || true`,
      'fi',
      exe ? `open "${exe}" || "${exe}" &` : 'echo "Antigravity executable not found"',
      '',
    ].join('\n');
    atomicWriteFile(outPath, content);
    try {
      fs.chmodSync(outPath, 0o755);
    } catch {
      // ignore
    }
    return outPath;
  }

  private findAntigravityExe(): string | null {
    if (process.platform === 'win32') {
      const candidates = [
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'antigravity', 'Antigravity.exe'),
        path.join(process.env.ProgramFiles || '', 'Antigravity', 'Antigravity.exe'),
      ];
      return candidates.find((p) => p && fs.existsSync(p)) || null;
    }
    if (process.platform === 'darwin') {
      const macApp = '/Applications/Antigravity.app';
      return fs.existsSync(macApp) ? macApp : null;
    }
    return null;
  }
}
