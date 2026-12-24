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
  AiEngineId,
  OrbitConfig,
  OrbitConversation,
  OrbitProject,
  OrbitSnapshot,
  PendingOp,
  TriageJobState,
  TriageProposal,
} from '../shared/types.js';
import {
  getAiCapabilityStatus,
  summarizeConversationsWithAi,
  testAiEngineConnection,
} from './aiSummarizer.js';
import {
  resolveLsCredentials,
  resolveVerifiedLsCredentials,
  updateConversationLive,
} from './lsClient.js';
import { atomicWriteFile, type GeminiPaths } from './paths.js';
import { readPbtxtFile, writePbtxtPatch } from './pbtxt.js';
import { extractSummaryPreviewFromProto } from './protoPatch.js';
import { applyQueueOffline, undoLastBatchOffline } from './offlineWorker.js';
import { OrbitStateStore } from './state.js';
import { extractBoundedTranscriptSnippet } from './transcriptReader.js';

interface SummaryRow {
  conversation_id: string;
  title?: string;
  preview?: string;
  step_count?: number;
  last_modified_time?: string;
  project_id?: string;
  raw_summary?: Uint8Array | null;
}

export interface BatchConvUpdateItem {
  conversationId: string;
  title?: string;
  summary?: string;
  tags?: string[];
  pinned?: boolean;
  archived?: boolean;
}

export class OrbitService {
  private triageJob: TriageJobState | null = null;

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
    const savedSummaries = this.stateStore.loadSummaries();
    const sources: Array<{ dbPath: string; source: 'antigravity' | 'antigravity-cli' }> = [
      { dbPath: this.paths.summariesDb, source: 'antigravity' },
      { dbPath: this.paths.cliSummariesDb, source: 'antigravity-cli' },
    ];

    for (const { dbPath, source } of sources) {
      if (!fs.existsSync(dbPath)) continue;
      let db: DatabaseSync | null = null;
      try {
        db = new DatabaseSync(dbPath, { readOnly: true });
        // Stream rows one-by-one instead of .all() so large BLOBs never spike heap simultaneously
        const stmt = db.prepare(
          'SELECT conversation_id, title, preview, step_count, last_modified_time, project_id, raw_summary FROM conversation_summaries',
        );
        for (const row of stmt.iterate() as IterableIterator<Record<string, unknown>>) {
          const r = row as unknown as SummaryRow;
          if (!r.conversation_id) continue;
          if (map.has(r.conversation_id) && source === 'antigravity-cli') continue;

          const annPath = path.join(this.paths.annotationsDir, `${r.conversation_id}.pbtxt`);
          const ann = readPbtxtFile(annPath);
          const title = ann.title || (r.title || '').trim() || r.conversation_id;

          let summary = savedSummaries[r.conversation_id] || cleanSummarySnippet(r.preview || '');
          if (!summary && r.raw_summary && r.raw_summary.byteLength <= 32_768) {
            summary = cleanSummarySnippet(extractSummaryPreviewFromProto(r.raw_summary));
          }

          const stepCount = Number(r.step_count || 0);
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
    const creds = resolveLsCredentials(process.env, this.paths.geminiDir);
    const conversations = this.listConversations();
    const projects = this.listProjects(conversations);
    const pendingOps = this.stateStore.loadQueue();
    const history = this.stateStore.readUndoHistory();
    const last = history.length ? history[history.length - 1] : null;

    return {
      config,
      lsConnected: Boolean(creds),
      lsAddress: creds?.baseUrl || null,
      aiStatus: getAiCapabilityStatus(config),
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
    patch: { title?: string; summary?: string; tags?: string[]; pinned?: boolean; archived?: boolean },
  ): Promise<{ mode: 'live' | 'queued'; snapshot: OrbitSnapshot }> {
    const res = await this.batchUpdateConversations([{ conversationId, ...patch }]);
    return { mode: res.liveCount > 0 ? 'live' : 'queued', snapshot: res.snapshot };
  }

  async batchUpdateConversations(
    items: BatchConvUpdateItem[],
  ): Promise<{ liveCount: number; queuedCount: number; snapshot: OrbitSnapshot }> {
    if (items.length === 0) {
      return { liveCount: 0, queuedCount: 0, snapshot: this.getSnapshot() };
    }

    // Persist any generated 1-line summaries locally right away
    const summaryUpdates: Record<string, string> = {};
    for (const it of items) {
      if (it.summary?.trim()) summaryUpdates[it.conversationId] = it.summary.trim();
    }
    this.stateStore.saveSummaries(summaryUpdates);

    const creds = await resolveVerifiedLsCredentials(process.env, this.paths.geminiDir);
    let liveCount = 0;
    const queuedItems: BatchConvUpdateItem[] = [];

    // Execute live LS updates in bounded concurrency chunks of 4
    const chunkSize = 4;
    for (let i = 0; i < items.length; i += chunkSize) {
      const chunk = items.slice(i, i + chunkSize);
      await Promise.all(
        chunk.map(async (item) => {
          const patch = {
            ...(item.title !== undefined ? { title: item.title } : {}),
            ...(item.tags !== undefined ? { tags: item.tags } : {}),
            ...(item.pinned !== undefined ? { pinned: item.pinned } : {}),
            ...(item.archived !== undefined ? { archived: item.archived } : {}),
          };
          if (Object.keys(patch).length === 0) {
            liveCount += 1;
            return;
          }
          let ok = false;
          if (creds) {
            try {
              ok = await updateConversationLive(item.conversationId, patch, creds);
            } catch {
              ok = false;
            }
          }
          if (ok) {
            liveCount += 1;
            const annPath = path.join(this.paths.annotationsDir, `${item.conversationId}.pbtxt`);
            if (fs.existsSync(this.paths.annotationsDir)) {
              try {
                writePbtxtPatch(annPath, patch);
              } catch {
                // ignore
              }
            }
          } else {
            queuedItems.push(item);
          }
        }),
      );
    }

    if (queuedItems.length > 0) {
      const existing = this.stateStore.loadQueue();
      const queuedIds = new Set(queuedItems.map((q) => q.conversationId));
      const filtered = existing.filter(
        (o) => !(o.kind === 'update_annotation' && queuedIds.has(o.conversationId)),
      );
      for (const q of queuedItems) {
        filtered.push({
          id: `op-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          kind: 'update_annotation',
          conversationId: q.conversationId,
          title: q.title,
          summary: q.summary,
          tags: q.tags,
          pinned: q.pinned,
          archived: q.archived,
          createdAt: new Date().toISOString(),
        });
      }
      this.stateStore.saveQueue(filtered);
    }

    return {
      liveCount,
      queuedCount: queuedItems.length,
      snapshot: this.getSnapshot(),
    };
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
    return targets.slice(0, 25).map((c) => {
      const proposal = analyzeConversationLocally(c, projects, config);
      const excerpt = extractBoundedTranscriptSnippet(this.paths, c.id, c.summary, 200);
      return {
        ...proposal,
        transcriptPreview: excerpt,
      };
    });
  }

  async generateAiTriage(
    conversationIds?: string[],
    engineOverride?: AiEngineId,
    autoApply = false,
  ): Promise<{
    engineUsed: 'api' | 'codex' | 'claude';
    proposals: TriageProposal[];
    remainingCount: number;
    snapshot?: OrbitSnapshot;
  }> {
    const config = this.stateStore.loadConfig();
    const convs = this.listConversations();
    const projects = this.listProjects(convs);
    const targets = conversationIds?.length
      ? convs.filter((c) => conversationIds.includes(c.id))
      : convs.filter((c) => c.needsTriage);

    const res = await summarizeConversationsWithAi({
      paths: this.paths,
      conversations: targets,
      projects,
      config,
      engineOverride,
    });

    let snapshot: OrbitSnapshot | undefined;
    if (autoApply && res.proposals.length > 0) {
      const applied = await this.batchUpdateConversations(
        res.proposals.map((p) => ({
          conversationId: p.conversationId,
          title: p.suggestedTitle,
          summary: p.suggestedSummary,
          tags: p.suggestedTags,
        })),
      );
      snapshot = applied.snapshot;
    }

    return {
      ...res,
      remainingCount: Math.max(0, targets.length - res.proposals.length),
      ...(snapshot ? { snapshot } : {}),
    };
  }

  buildAgentHandoffPrompt(conversationIds?: string[]): { prompt: string; count: number } {
    const config = this.stateStore.loadConfig();
    const convs = this.listConversations();
    const targets = (
      conversationIds?.length
        ? convs.filter((c) => conversationIds.includes(c.id))
        : convs.filter((c) => c.needsTriage)
    ).slice(0, 6);

    const blocks = targets.map((c, idx) => {
      const excerpt = extractBoundedTranscriptSnippet(this.paths, c.id, c.summary, 700);
      return `${idx + 1}. id=${c.id} | title="${c.title}"\n   excerpt: ${excerpt || '(empty)'}`;
    });

    const prompt = [
      `Please summarize, tag, and normalize titles for these ${targets.length} conversations (naming preset: ${config.namingPreset}, language: ${config.lang}), then immediately call the MCP tool \`orbit_apply_triage\` with your results:`,
      '',
      ...blocks,
    ].join('\n');

    return { prompt, count: targets.length };
  }

  async testAiConnection(): Promise<{ ok: boolean; message: string }> {
    const config = this.stateStore.loadConfig();
    return testAiEngineConnection(config);
  }

  startTriageJob(opts: { conversationIds?: string[]; mode?: 'ai' | 'local' }): {
    ok: boolean;
    error?: string;
    job: TriageJobState | null;
  } {
    const config = this.stateStore.loadConfig();
    const status = getAiCapabilityStatus(config);
    const mode: 'ai' | 'local' = opts.mode === 'local' ? 'local' : 'ai';

    if (mode === 'ai' && status.preferredEngine === 'local') {
      return { ok: false, error: 'NO_AI_ENGINE', job: this.triageJob };
    }

    const convs = this.listConversations();
    const targets = opts.conversationIds?.length
      ? opts.conversationIds
      : convs.filter((c) => !c.archived && c.needsTriage).map((c) => c.id);

    if (targets.length === 0) {
      return { ok: true, job: this.triageJob };
    }

    if (this.triageJob && this.triageJob.running) {
      const seen = new Set([
        ...this.triageJob.queuedIds,
        ...this.triageJob.activeIds,
        ...this.triageJob.doneIds,
      ]);
      const added = targets.filter((id) => !seen.has(id));
      if (added.length > 0) {
        this.triageJob.queuedIds.push(...added);
        this.triageJob.total += added.length;
        this.triageJob.updatedAt = Date.now();
      }
      return { ok: true, job: { ...this.triageJob } };
    }

    const jobId = `job-${Date.now()}`;
    this.triageJob = {
      jobId,
      running: true,
      cancelRequested: false,
      mode,
      engineLabel: mode === 'local' ? 'local' : status.preferredEngine,
      total: targets.length,
      completed: 0,
      queuedIds: [...targets],
      activeIds: [],
      doneIds: [],
      failed: {},
      suggestedMoves: [],
      lastError: null,
      updatedAt: Date.now(),
    };

    void this.runTriageJobWorker(jobId);
    return { ok: true, job: { ...this.triageJob } };
  }

  getTriageJobStatus(sinceUpdatedAt = 0): {
    job: TriageJobState | null;
    changed: boolean;
    snapshot?: OrbitSnapshot;
  } {
    if (!this.triageJob) {
      return { job: null, changed: false };
    }
    const changed = this.triageJob.updatedAt > sinceUpdatedAt;
    const jobCopy: TriageJobState = {
      ...this.triageJob,
      queuedIds: [...this.triageJob.queuedIds],
      activeIds: [...this.triageJob.activeIds],
      doneIds: [...this.triageJob.doneIds],
      failed: { ...this.triageJob.failed },
      suggestedMoves: [...this.triageJob.suggestedMoves],
    };
    return changed
      ? { job: jobCopy, changed: true, snapshot: this.getSnapshot() }
      : { job: jobCopy, changed: false };
  }

  stopTriageJob(): { job: TriageJobState | null } {
    if (!this.triageJob) return { job: null };
    this.triageJob.cancelRequested = true;
    this.triageJob.queuedIds = [];
    this.triageJob.updatedAt = Date.now();
    return { job: { ...this.triageJob } };
  }

  private async runTriageJobWorker(jobId: string): Promise<void> {
    try {
      while (
        this.triageJob &&
        this.triageJob.jobId === jobId &&
        !this.triageJob.cancelRequested &&
        this.triageJob.queuedIds.length > 0
      ) {
        const config = this.stateStore.loadConfig();
        const status = getAiCapabilityStatus(config);
        const chunkSize =
          this.triageJob.mode === 'local'
            ? 8
            : status.preferredEngine === 'api'
              ? 4
              : 2;

        const chunk = this.triageJob.queuedIds.splice(0, chunkSize);
        this.triageJob.activeIds = chunk;
        this.triageJob.updatedAt = Date.now();

        try {
          let proposals: TriageProposal[] = [];
          if (this.triageJob.mode === 'local') {
            proposals = this.generateLocalTriage(chunk);
            if (proposals.length > 0) {
              await this.batchUpdateConversations(
                proposals.map((p) => ({
                  conversationId: p.conversationId,
                  title: p.suggestedTitle,
                  summary: p.suggestedSummary,
                  tags: p.suggestedTags,
                })),
              );
            }
          } else {
            const res = await this.generateAiTriage(chunk, undefined, true);
            proposals = res.proposals;
            this.triageJob.engineLabel = res.engineUsed;
          }

          if (!this.triageJob || this.triageJob.jobId !== jobId) break;
          for (const p of proposals) {
            if (p.suggestedProjectId) {
              this.triageJob.suggestedMoves.push({
                conversationId: p.conversationId,
                suggestedProjectId: p.suggestedProjectId,
                suggestedTitle: p.suggestedTitle,
                suggestedSummary: p.suggestedSummary,
                suggestedTags: p.suggestedTags,
              });
            }
          }
          this.triageJob.doneIds.push(...chunk);
          this.triageJob.completed += chunk.length;
          this.triageJob.activeIds = [];
          this.triageJob.updatedAt = Date.now();
        } catch (err) {
          const msg = (err as Error).message || 'AI request failed';
          if (this.triageJob && this.triageJob.jobId === jobId) {
            for (const id of chunk) this.triageJob.failed[id] = msg;
            this.triageJob.lastError = msg;
            this.triageJob.activeIds = [];
            this.triageJob.queuedIds = [];
            this.triageJob.updatedAt = Date.now();
          }
          break;
        }
      }
    } finally {
      if (this.triageJob && this.triageJob.jobId === jobId) {
        this.triageJob.running = false;
        this.triageJob.activeIds = [];
        this.triageJob.updatedAt = Date.now();
      }
    }
  }

  computeMovePreviewTitle(conversationId: string, targetProjectName: string): string {
    const config = this.stateStore.loadConfig();
    const conv = this.listConversations().find((c) => c.id === conversationId);
    if (!conv) return '';
    return rewriteTitleForTargetProject(conv.title, targetProjectName, config);
  }

  updateConfig(patch: Partial<OrbitConfig>): OrbitSnapshot {
    const cur = this.stateStore.loadConfig();
    const next: OrbitConfig = {
      ...cur,
      ...patch,
      aiApi: patch.aiApi ? { ...cur.aiApi, ...patch.aiApi } : cur.aiApi,
    };
    this.stateStore.saveConfig(next);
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
