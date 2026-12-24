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
  AgentTriageSessionState,
  OrbitConfig,
  OrbitConversation,
  OrbitProject,
  OrbitSnapshot,
  PendingOp,
  PluginUpdateInfo,
  PluginUpdateState,
  TriageJobState,
  TriageProposal,
} from '../shared/types.js';
import {
  checkForPluginUpdate,
  compareVersions,
  getInstalledPluginVersion,
  readUpdateCheckCache,
  readUpdateState,
  resolveDefaultPluginDir,
  runPluginUpdateJob,
  type UpdateFetcher,
} from './updater.js';
import {
  createConversation,
  getConversationState,
  resolveLsCredentials,
  resolveVerifiedLsCredentials,
  updateConversationLive,
} from './lsClient.js';
import { atomicWriteFile, type GeminiPaths } from './paths.js';
import { readPbtxtFile, writePbtxtPatch } from './pbtxt.js';
import {
  extractSummaryPreviewFromProto,
  extractTrajectoryLinkFromProto,
} from './protoPatch.js';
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
  private updateJobPromise: Promise<PluginUpdateState> | null = null;
  private agentTriageObservedRunning = false;
  private agentTriage: AgentTriageSessionState = {
    running: false,
    conversationId: null,
    initialUntriaged: 0,
    remainingUntriaged: 0,
    processedCount: 0,
    error: null,
    updatedAt: 0,
  };
  readonly pluginDir: string;

  constructor(
    readonly paths: GeminiPaths,
    readonly stateStore: OrbitStateStore,
    pluginDir?: string,
  ) {
    this.pluginDir = pluginDir || resolveDefaultPluginDir();
  }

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

          if (r.raw_summary && r.raw_summary.byteLength <= 262_144) {
            const link = extractTrajectoryLinkFromProto(r.raw_summary);
            if (
              link.parentConversationId ||
              (link.rootConversationId && link.rootConversationId !== r.conversation_id)
            ) {
              continue;
            }
          }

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
    const pluginVersion = getInstalledPluginVersion(this.pluginDir);
    const creds = resolveLsCredentials(process.env, this.paths.geminiDir);
    const conversations = this.listConversations();
    const projects = this.listProjects(conversations);
    const pendingOps = this.stateStore.loadQueue();
    const history = this.stateStore.readUndoHistory();
    const last = history.length ? history[history.length - 1] : null;
    const cachedUpdate = readUpdateCheckCache(this.stateStore.dataDir);
    const updateInfo = cachedUpdate
      ? {
          ...cachedUpdate,
          currentVersion: pluginVersion,
          hasUpdate: compareVersions(cachedUpdate.latestVersion || pluginVersion, pluginVersion) > 0,
        }
      : null;

    return {
      config,
      pluginVersion,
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
      updateInfo,
      updateState: readUpdateState(this.stateStore.dataDir),
      agentTriage: { ...this.agentTriage },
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

  getUntriagedConversations(convs?: OrbitConversation[]): OrbitConversation[] {
    const all = convs ?? this.listConversations();
    const pendingIds = new Set(
      this.stateStore
        .loadQueue()
        .filter((op) => op.kind === 'update_annotation' && (op.title !== undefined || op.tags !== undefined))
        .map((op) => (op.kind === 'update_annotation' ? op.conversationId : '')),
    );
    return all.filter(
      (c) =>
        !c.archived &&
        c.needsTriage &&
        !pendingIds.has(c.id) &&
        c.id !== this.agentTriage.conversationId,
    );
  }

  generateLocalTriage(conversationIds?: string[]): TriageProposal[] {
    const config = this.stateStore.loadConfig();
    const convs = this.listConversations();
    const projects = this.listProjects(convs);
    const targets = conversationIds?.length
      ? convs.filter((c) => conversationIds.includes(c.id))
      : this.getUntriagedConversations(convs);
    return targets.map((c) => {
      const proposal = analyzeConversationLocally(c, projects, config);
      const excerpt = extractBoundedTranscriptSnippet(this.paths, c.id, c.summary, 200);
      return {
        ...proposal,
        transcriptPreview: excerpt,
      };
    });
  }

  buildAgentHandoffPrompt(
    conversationIds?: string[],
    extraInstruction?: string,
  ): { prompt: string; count: number; conversationIds: string[] } {
    const config = this.stateStore.loadConfig();
    const convs = this.listConversations();
    const untriaged = this.getUntriagedConversations(convs);
    const selectedSet = conversationIds?.length ? new Set(conversationIds) : null;
    const targets = selectedSet ? convs.filter((c) => selectedSet.has(c.id)) : untriaged;

    const presetDesc =
      config.namingPreset === 'zh_bracket'
        ? '【分类】简洁中文任务名（例如：【开发】、【需求】、【问答】、【创意】、【工具】、【排障】、【文档】、【生活】、【定时】）'
        : config.namingPreset === 'en_bracket'
          ? '[Category] Concise Title (e.g. [Dev], [Idea], [Tools], [Debug], [Docs])'
          : '简洁任务标题（不加括号前缀，仅使用标签分类）';

    const langHint = config.lang === 'en' ? 'English' : '简体中文';
    const extraLine = extraInstruction?.trim() ? `\n- 补充要求 / Extra note: ${extraInstruction.trim()}` : '';

    // When summarizing specific <= 10 selected items, inline their excerpts directly for instant 1-shot apply.
    if (selectedSet && targets.length > 0 && targets.length <= 10) {
      const blocks = targets.map((c, idx) => {
        const excerpt = extractBoundedTranscriptSnippet(this.paths, c.id, c.summary, 520);
        return `${idx + 1}. id=${c.id} | title="${c.title}"\n   excerpt: ${excerpt || '(empty)'}`;
      });
      const header =
        config.lang === 'en'
          ? [
              `Please summarize, tag, and normalize titles for these ${targets.length} Antigravity conversation(s), then immediately call the MCP tool \`orbit_apply_triage\` to save them:`,
              `- Language: ${langHint}`,
              `- Title format: ${presetDesc}`,
              '- Summary: 1 concise sentence (<= 45 words) covering task and outcome/status',
              `- Tags: 2 to 3 short specific tags; NEVER archive conversations (do not set archived=true)${extraLine}`,
            ]
          : [
              `请帮我用 Orbit 总结以下 ${targets.length} 条 Antigravity 对话，生成规范标题、1句话摘要（不超过45字，概括核心任务与结果/状态）和 2~3 个短标签（禁止自动归档任何对话，不要传 archived=true），并立即调用 MCP 工具 \`orbit_apply_triage\` 保存结果：`,
              `- 输出语言：${langHint}`,
              `- 标题规范：${presetDesc}${extraLine}`,
            ];
      return {
        prompt: [...header, '', ...blocks].join('\n'),
        count: targets.length,
        conversationIds: targets.map((t) => t.id),
      };
    }

    // Unlimited batch loop mode: instruct Antigravity to process ALL untriaged conversations in chunks via MCP
    const targetIdsHint =
      selectedSet && targets.length > 0
        ? `\n- 仅整理以下指定 conversationId（共 ${targets.length} 条）：${targets.map((t) => t.id).join(', ')}`
        : '';

    const prompt =
      config.lang === 'en'
        ? [
            `Please use Orbit MCP tools to summarize, tag, and normalize ALL ${targets.length} remaining untriaged Antigravity conversation(s) until none remain:`,
            '1. Repeatedly call `orbit_triage_untriaged` (with `limit: 20`).',
            `2. For each batch, generate a normalized title (${presetDesc}), 1 concise sentence summary (<= 45 words) in ${langHint}, and 2–3 short tags. NEVER archive any conversation (do not set \`archived: true\`).`,
            `3. Immediately call \`orbit_apply_triage\` for each batch and continue until 0 untriaged conversations remain.${extraLine}${targetIdsHint}`,
          ].join('\n')
        : [
            `请帮我用 Orbit MCP 工具自动总结并整理全部剩余未整理的 ${targets.length} 条 Antigravity 对话，直到全部处理完成：`,
            '1. 循环调用 MCP 工具 `orbit_triage_untriaged`（建议每次 `limit: 20`）获取未整理对话与摘要片段；',
            `2. 为每批对话生成：规范标题（${presetDesc}）、1句话摘要（${langHint}，不超过45字，概括核心任务与结果/状态）、2~3 个短标签（严禁自动归档任何对话，不要传 \`archived: true\`）；`,
            `3. 每批生成后立即调用 \`orbit_apply_triage\` 保存结果，然后继续拉取下一批，直至待整理数为 0。${extraLine}${targetIdsHint}`,
          ].join('\n');

    return {
      prompt,
      count: targets.length,
      conversationIds: targets.map((t) => t.id),
    };
  }

  async startAgentTriageSession(
    conversationIds?: string[],
    customPrompt?: string,
  ): Promise<{
    ok: boolean;
    alreadyClean?: boolean;
    error?: string;
    session: AgentTriageSessionState;
    snapshot?: OrbitSnapshot;
  }> {
    if (this.agentTriage.running) {
      return { ok: true, session: { ...this.agentTriage } };
    }

    const creds = await resolveVerifiedLsCredentials(process.env, this.paths.geminiDir);
    if (!creds) {
      return { ok: false, error: 'LS_UNAVAILABLE', session: { ...this.agentTriage } };
    }

    const untriaged = this.getUntriagedConversations();
    const targets = conversationIds?.length ? conversationIds : untriaged.map((c) => c.id);
    if (targets.length === 0) {
      return { ok: true, alreadyClean: true, session: { ...this.agentTriage } };
    }

    const handoff = this.buildAgentHandoffPrompt(conversationIds);
    const promptText = customPrompt?.trim() || handoff.prompt;
    try {
      const created = await createConversation(
        {
          title: '【工具】Orbit 自动整理对话',
          model: 'flash',
          tags: ['Orbit', '自动整理'],
          prompt: promptText,
        },
        creds,
      );
      this.agentTriageObservedRunning = false;
      this.agentTriage = {
        running: true,
        conversationId: created.id,
        initialUntriaged: handoff.count,
        remainingUntriaged: handoff.count,
        processedCount: 0,
        error: null,
        updatedAt: Date.now(),
      };
      return {
        ok: true,
        session: { ...this.agentTriage },
        snapshot: this.getSnapshot(),
      };
    } catch (err) {
      const msg = (err as Error).message || 'Failed to launch Antigravity summarization';
      this.agentTriage = {
        ...this.agentTriage,
        running: false,
        error: msg,
        updatedAt: Date.now(),
      };
      return { ok: false, error: msg, session: { ...this.agentTriage } };
    }
  }

  async getAgentTriageStatus(): Promise<{
    session: AgentTriageSessionState;
    snapshot: OrbitSnapshot;
  }> {
    if (this.agentTriage.running && this.agentTriage.conversationId) {
      const convId = this.agentTriage.conversationId;
      const untriagedNow = this.getUntriagedConversations().length;
      const processed = Math.max(0, this.agentTriage.initialUntriaged - untriagedNow);
      let runState = 'RUN_STATE_RUNNING';

      const creds = await resolveVerifiedLsCredentials(process.env, this.paths.geminiDir);
      if (creds) {
        try {
          const st = await getConversationState(convId, creds);
          runState = st.runState;
        } catch {
          // ignore transient status poll error
        }
      }

      if (runState === 'RUN_STATE_RUNNING') {
        this.agentTriageObservedRunning = true;
      }

      const elapsed = Date.now() - this.agentTriage.updatedAt;
      const doneByIdle =
        runState === 'RUN_STATE_IDLE' &&
        (this.agentTriageObservedRunning ? elapsed > 1200 : elapsed > 15_000);
      const doneByZero = untriagedNow === 0 && elapsed > 1200;

      if (doneByIdle || doneByZero) {
        this.agentTriage = {
          ...this.agentTriage,
          running: false,
          remainingUntriaged: untriagedNow,
          processedCount: processed,
          updatedAt: Date.now(),
        };
        if (creds) {
          try {
            await updateConversationLive(convId, { archived: true }, creds);
          } catch {
            // ignore archive cleanup error
          }
        }
      } else {
        this.agentTriage = {
          ...this.agentTriage,
          remainingUntriaged: untriagedNow,
          processedCount: processed,
        };
      }
    }

    return {
      session: { ...this.agentTriage },
      snapshot: this.getSnapshot(),
    };
  }

  async stopAgentTriageSession(): Promise<{ session: AgentTriageSessionState; snapshot: OrbitSnapshot }> {
    const convId = this.agentTriage.conversationId;
    this.agentTriage = {
      ...this.agentTriage,
      running: false,
      updatedAt: Date.now(),
    };
    if (convId) {
      const creds = await resolveVerifiedLsCredentials(process.env, this.paths.geminiDir);
      if (creds) {
        try {
          await updateConversationLive(convId, { archived: true }, creds);
        } catch {
          // ignore
        }
      }
    }
    return {
      session: { ...this.agentTriage },
      snapshot: this.getSnapshot(),
    };
  }

  async checkForUpdate(
    force = false,
    fetcher?: UpdateFetcher,
  ): Promise<{ updateInfo: PluginUpdateInfo; updateState: PluginUpdateState }> {
    const updateInfo = await checkForPluginUpdate({
      pluginDir: this.pluginDir,
      dataDir: this.stateStore.dataDir,
      force,
      fetcher,
    });
    return {
      updateInfo,
      updateState: readUpdateState(this.stateStore.dataDir),
    };
  }

  async startPluginUpdate(fetcher?: UpdateFetcher): Promise<{ ok: boolean; updateState: PluginUpdateState }> {
    const cur = readUpdateState(this.stateStore.dataDir);
    if (this.updateJobPromise || ['downloading', 'verifying', 'installing'].includes(cur.status)) {
      return { ok: true, updateState: cur };
    }
    const job = runPluginUpdateJob({
      pluginDir: this.pluginDir,
      dataDir: this.stateStore.dataDir,
      fetcher,
    }).finally(() => {
      this.updateJobPromise = null;
    });
    this.updateJobPromise = job;
    // Allow fast sync transitions (or instant validation errors) to settle before returning
    await Promise.race([job, new Promise((r) => setTimeout(r, 120))]);
    const latest = readUpdateState(this.stateStore.dataDir);
    return { ok: latest.status !== 'failed', updateState: latest };
  }

  getUpdateStatus(): {
    pluginVersion: string;
    updateInfo: PluginUpdateInfo | null;
    updateState: PluginUpdateState;
  } {
    const pluginVersion = getInstalledPluginVersion(this.pluginDir);
    const cached = readUpdateCheckCache(this.stateStore.dataDir);
    const updateInfo = cached
      ? {
          ...cached,
          currentVersion: pluginVersion,
          hasUpdate: compareVersions(cached.latestVersion || pluginVersion, pluginVersion) > 0,
        }
      : null;
    return {
      pluginVersion,
      updateInfo,
      updateState: readUpdateState(this.stateStore.dataDir),
    };
  }

  startTriageJob(opts: { conversationIds?: string[]; mode?: 'local' }): {
    ok: boolean;
    error?: string;
    job: TriageJobState | null;
  } {
    const mode = 'local' as const;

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
      engineLabel: 'local',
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
        const chunk = this.triageJob.queuedIds.splice(0, 8);
        this.triageJob.activeIds = chunk;
        this.triageJob.updatedAt = Date.now();

        try {
          const proposals = this.generateLocalTriage(chunk);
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
