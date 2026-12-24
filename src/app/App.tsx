import { useEffect, useMemo, useRef, useState } from 'react';
import {
  App as McpApp,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import {
  formatTitleWithPreset,
  rewriteTitleForTargetProject,
} from '../shared/naming.js';
import type {
  AiApiProtocol,
  AiEngineId,
  NamingPreset,
  OrbitConversation,
  OrbitProject,
  OrbitSnapshot,
  PendingOp,
  TriageProposal,
} from '../shared/types.js';
import { STRINGS } from './i18n.js';

type NavFilter = 'all' | 'pinned' | 'unassigned' | 'archived' | string;

const mcpApp = new McpApp({ name: 'Orbit', version: '1.0.2' }, {});
const PAGE_SIZE = 60;

const Ic = {
  orbit: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="12" cy="12" r="3" />
      <ellipse cx="12" cy="12" rx="10" ry="4" transform="rotate(-25 12 12)" />
    </svg>
  ),
  spark: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275Z" />
    </svg>
  ),
  pin: (filled: boolean) => (
    <svg width="14" height="14" viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2">
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
    </svg>
  ),
  arch: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <rect width="20" height="5" x="2" y="3" rx="1" />
      <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" />
      <path d="M10 12h4" />
    </svg>
  ),
  edit: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  ),
  tag: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z" />
      <circle cx="7.5" cy="7.5" r=".5" fill="currentColor" />
    </svg>
  ),
  folder: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
    </svg>
  ),
  plus: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M5 12h14" />
      <path d="M12 5v14" />
    </svg>
  ),
  list: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <line x1="8" y1="6" x2="21" y2="6" />
      <line x1="8" y1="12" x2="21" y2="12" />
      <line x1="8" y1="18" x2="21" y2="18" />
      <line x1="3" y1="6" x2="3.01" y2="6" />
      <line x1="3" y1="12" x2="3.01" y2="12" />
      <line x1="3" y1="18" x2="3.01" y2="18" />
    </svg>
  ),
  board: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <rect width="6" height="14" x="3" y="4" rx="1" />
      <rect width="6" height="10" x="9.5" y="4" rx="1" />
      <rect width="6" height="16" x="16" y="4" rx="1" />
    </svg>
  ),
  spin: (
    <svg className="orbit-spin" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#2563eb" strokeWidth="2.4">
      <path d="M21 12a9 9 0 1 1-6.219-8.56" />
    </svg>
  ),
  clock: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#9ca3af" strokeWidth="2">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  ),
  check: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#16a34a" strokeWidth="2.5">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  ),
  alert: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#dc2626" strokeWidth="2.2">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v5" />
      <path d="M12 16h.01" />
    </svg>
  ),
};

type TriageItemState = 'queued' | 'running' | 'done' | 'error';

export default function App() {
  const [snapshot, setSnapshot] = useState<OrbitSnapshot | null>(null);
  const [view, setView] = useState<'list' | 'board'>('list');
  const [nav, setNav] = useState<NavFilter>('all');
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const [draftOps, setDraftOps] = useState<PendingOp[]>([]);
  const [editingConvId, setEditingConvId] = useState<string | null>(null);
  const [editingConvValue, setEditingConvValue] = useState('');
  const [editingProjId, setEditingProjId] = useState<string | null>(null);
  const [editingProjValue, setEditingProjValue] = useState('');
  const [creatingProj, setCreatingProj] = useState(false);
  const [newProjName, setNewProjName] = useState('');
  const [tagPickerConvId, setTagPickerConvId] = useState<string | null>(null);
  const [customTagInput, setCustomTagInput] = useState('');
  const [triageStates, setTriageStates] = useState<Record<string, TriageItemState>>({});
  const [triageErrors, setTriageErrors] = useState<Record<string, string>>({});
  const [triageStats, setTriageStats] = useState<{ running: boolean; done: number; total: number }>({
    running: false,
    done: 0,
    total: 0,
  });
  const [aiError, setAiError] = useState<string | null>(null);
  const [showLocalPromptBanner, setShowLocalPromptBanner] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [showRestartConfirm, setShowRestartConfirm] = useState(false);
  const [dragConvId, setDragConvId] = useState<string | null>(null);
  const [dropProjId, setDropProjId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [canMessageHost, setCanMessageHost] = useState(false);

  // Settings form state
  const [aiEngineForm, setAiEngineForm] = useState<AiEngineId>('auto');
  const [aiProtoForm, setAiProtoForm] = useState<AiApiProtocol>('openai');
  const [aiUrlForm, setAiUrlForm] = useState('https://api.openai.com/v1');
  const [aiKeyForm, setAiKeyForm] = useState('');
  const [aiModelForm, setAiModelForm] = useState('gpt-4o-mini');
  const [aiTestMsg, setAiTestMsg] = useState<string | null>(null);

  const hydratedRef = useRef(false);
  const pendingTriageQueueRef = useRef<string[]>([]);
  const triageWorkerActiveRef = useRef(false);
  const cancelTriageRef = useRef(false);

  const showFlash = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3800);
  };

  const applyToolResult = (
    sc: Record<string, unknown> | undefined,
    opts?: { syncDraftOps?: boolean },
  ) => {
    if (!sc) return;
    if (sc.snapshot) {
      const firstHydration = !hydratedRef.current;
      hydratedRef.current = true;
      const snap = sc.snapshot as OrbitSnapshot;
      setSnapshot(snap);
      if (firstHydration || opts?.syncDraftOps) {
        setDraftOps(snap.pendingOps || []);
      }
      setAiEngineForm(snap.config.aiEngine);
      setAiProtoForm(snap.config.aiApi.protocol);
      setAiUrlForm(snap.config.aiApi.baseUrl);
      setAiKeyForm(snap.config.aiApi.apiKey);
      setAiModelForm(snap.config.aiApi.model);
    }
    if (sc.initialView === 'list' || sc.initialView === 'board') setView(sc.initialView);
    if (typeof sc.initialQuery === 'string' && sc.initialQuery) setQuery(sc.initialQuery);
  };

  useEffect(() => {
    mcpApp.ontoolresult = (result) => {
      applyToolResult(result.structuredContent as Record<string, unknown> | undefined);
    };
    mcpApp.onhostcontextchanged = (ctx) => {
      if (ctx.theme) applyDocumentTheme(ctx.theme);
      if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    };

    mcpApp.connect().then(async () => {
      const ctx = mcpApp.getHostContext();
      if (ctx?.theme) applyDocumentTheme(ctx.theme);
      if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
      const caps = mcpApp.getHostCapabilities() as Record<string, unknown> | undefined;
      setCanMessageHost(Boolean(caps?.message));
      // Avoid redundant double snapshot fetch if ontoolresult already arrived
      if (!hydratedRef.current) {
        try {
          const res = await mcpApp.callServerTool({ name: 'app_orbit_snapshot', arguments: {} });
          applyToolResult(res.structuredContent as Record<string, unknown> | undefined);
        } catch {
          // wait for ontoolresult
        }
      }
    });
  }, []);

  const lang = snapshot?.config.lang ?? 'zh';
  const s = STRINGS[lang];

  const effectiveProjects = useMemo<OrbitProject[]>(() => {
    if (!snapshot) return [];
    const list = snapshot.projects.map((p) => {
      const renameOp = draftOps.find(
        (op): op is Extract<PendingOp, { kind: 'rename_project' }> =>
          op.kind === 'rename_project' && op.projectId === p.id,
      );
      return renameOp ? { ...p, name: renameOp.newName } : { ...p };
    });
    for (const op of draftOps) {
      if (op.kind === 'create_project') {
        list.push({
          id: op.tempProjectId,
          name: op.name,
          folderUris: op.folderPath ? [op.folderPath] : [],
          conversationCount: 0,
        });
      }
    }
    return list;
  }, [snapshot, draftOps]);

  const effectiveConvs = useMemo<OrbitConversation[]>(() => {
    if (!snapshot) return [];
    return snapshot.conversations.map((c) => {
      const annOp = draftOps.find(
        (op): op is Extract<PendingOp, { kind: 'update_annotation' }> =>
          op.kind === 'update_annotation' && op.conversationId === c.id,
      );
      const moveOp = draftOps.find(
        (op): op is Extract<PendingOp, { kind: 'move_conversation' }> =>
          op.kind === 'move_conversation' && op.conversationId === c.id,
      );
      return {
        ...c,
        title: moveOp?.newTitle ?? annOp?.title ?? c.title,
        summary: annOp?.summary ?? c.summary,
        tags: moveOp?.newTags ?? annOp?.tags ?? c.tags,
        pinned: annOp?.pinned ?? c.pinned,
        archived: annOp?.archived ?? c.archived,
        projectId: moveOp?.targetProjectId ?? c.projectId,
      };
    });
  }, [snapshot, draftOps]);

  const projectNameOf = (id: string) =>
    effectiveProjects.find((p) => p.id === id)?.name || id;

  const filteredConvs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return effectiveConvs
      .filter((c) => {
        if (view === 'list') {
          if (nav === 'archived') {
            if (!c.archived) return false;
          } else {
            if (c.archived) return false;
            if (nav === 'pinned' && !c.pinned) return false;
            if (nav === 'unassigned' && c.projectId !== 'outside-of-project') return false;
            if (!['all', 'pinned', 'unassigned', 'archived'].includes(nav) && c.projectId !== nav) {
              return false;
            }
          }
        } else if (c.archived) {
          return false;
        }
        if (tagFilter && !c.tags.includes(tagFilter)) return false;
        if (q) {
          const hay = `${c.title} ${c.summary} ${c.tags.join(' ')} ${projectNameOf(c.projectId)}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.lastModifiedTime.localeCompare(a.lastModifiedTime));
  }, [effectiveConvs, view, nav, tagFilter, query, effectiveProjects]);

  const tagCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of effectiveConvs) {
      if (c.archived) continue;
      for (const tg of c.tags) {
        map.set(tg, (map.get(tg) || 0) + 1);
      }
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [effectiveConvs]);

  const untriagedCount = useMemo(
    () => effectiveConvs.filter((c) => !c.archived && c.needsTriage).length,
    [effectiveConvs],
  );

  const mutateConv = async (
    conv: OrbitConversation,
    patch: { title?: string; summary?: string; tags?: string[]; pinned?: boolean; archived?: boolean },
  ) => {
    const res = await mcpApp.callServerTool({
      name: 'app_orbit_update_conv',
      arguments: { conversationId: conv.id, ...patch },
    });
    const sc = res.structuredContent as { mode?: string; snapshot?: OrbitSnapshot } | undefined;
    applyToolResult(sc as Record<string, unknown>, { syncDraftOps: sc?.mode !== 'live' });
    showFlash(sc?.mode === 'live' ? `✓ ${patch.title || conv.title}` : `Queued: ${conv.title}`);
  };

  const buildStagedMove = (ops: PendingOp[], conv: OrbitConversation, targetProjectId: string): PendingOp[] => {
    if (!snapshot) return ops;
    const origConv = snapshot.conversations.find((x) => x.id === conv.id);
    const origProj = origConv?.projectId || conv.projectId;
    const nextOps = ops.filter(
      (o) => !(o.kind === 'move_conversation' && o.conversationId === conv.id),
    );
    if (targetProjectId !== origProj) {
      const targetName = projectNameOf(targetProjectId);
      const nextTitle = rewriteTitleForTargetProject(conv.title, targetName, snapshot.config);
      nextOps.push({
        id: `move-${Date.now()}-${conv.id.slice(0, 6)}`,
        kind: 'move_conversation',
        conversationId: conv.id,
        conversationTitle: conv.title,
        fromProjectId: origProj,
        targetProjectId,
        newTitle: nextTitle !== conv.title ? nextTitle : undefined,
        createdAt: new Date().toISOString(),
      });
    }
    return nextOps;
  };

  const stageProjectMove = (conv: OrbitConversation, targetProjectId: string) => {
    setDraftOps((prev) => buildStagedMove(prev, conv, targetProjectId));
  };

  const stageCreateProject = (name: string) => {
    const clean = name.trim();
    setCreatingProj(false);
    setNewProjName('');
    if (!clean) return;
    setDraftOps((prev) => [
      ...prev,
      {
        id: `newproj-${Date.now()}`,
        kind: 'create_project',
        tempProjectId: `temp-proj-${Date.now()}`,
        name: clean,
        createdAt: new Date().toISOString(),
      },
    ]);
  };

  const stageRenameProject = (proj: OrbitProject, nextName: string) => {
    const clean = nextName.trim();
    setEditingProjId(null);
    if (!clean || clean === proj.name) return;
    if (proj.id.startsWith('temp-proj-')) {
      setDraftOps((prev) =>
        prev.map((op) =>
          op.kind === 'create_project' && op.tempProjectId === proj.id ? { ...op, name: clean } : op,
        ),
      );
      return;
    }
    setDraftOps((prev) => [
      ...prev.filter((op) => !(op.kind === 'rename_project' && op.projectId === proj.id)),
      {
        id: `renproj-${Date.now()}`,
        kind: 'rename_project',
        projectId: proj.id,
        oldName: proj.name,
        newName: clean,
        createdAt: new Date().toISOString(),
      },
    ]);
  };

  const stopInlineTriage = () => {
    cancelTriageRef.current = true;
    const queuedSet = new Set(pendingTriageQueueRef.current);
    pendingTriageQueueRef.current = [];
    setTriageStates((prev) => {
      const next = { ...prev };
      for (const id of queuedSet) {
        if (next[id] === 'queued') delete next[id];
      }
      return next;
    });
  };

  const handoffToAgent = async (ids?: string[]) => {
    if (!canMessageHost) {
      setAiError('请在任意对话窗口的侧边栏（+ Orbit）打开，才能直接唤醒当前对话模型；或前往「规范与设置」填写 API Key / 使用本地 Codex CLI。');
      return;
    }
    const prep = await mcpApp.callServerTool({
      name: 'app_orbit_agent_handoff',
      arguments: ids ? { conversationIds: ids } : {},
    });
    const sc = prep.structuredContent as { prompt?: string; count?: number } | undefined;
    if (!sc?.prompt) return;
    await mcpApp.sendMessage({
      role: 'user',
      content: [{ type: 'text', text: sc.prompt }],
    });
    showFlash(`已将 ${sc.count} 条对话摘要片段发给当前 Antigravity 模型总结并回写`);
  };

  // Non-blocking inline batch processing with per-row icons & automatic tag persistence
  const startInlineTriage = async (ids?: string[], forceLocal = false) => {
    if (!snapshot) return;
    const targetIds = ids?.length
      ? ids
      : effectiveConvs.filter((c) => !c.archived && c.needsTriage).map((c) => c.id);

    if (targetIds.length === 0) {
      showFlash(s.allClean);
      return;
    }

    if (!forceLocal && snapshot.config.aiEngine === 'agent') {
      await handoffToAgent(targetIds);
      return;
    }

    if (!forceLocal && snapshot.aiStatus.preferredEngine === 'local') {
      setShowLocalPromptBanner(true);
      return;
    }

    setShowLocalPromptBanner(false);
    setAiError(null);
    cancelTriageRef.current = false;

    const existingSet = new Set(pendingTriageQueueRef.current);
    const newlyQueued = targetIds.filter((id) => !existingSet.has(id));
    pendingTriageQueueRef.current.push(...newlyQueued);

    if (newlyQueued.length > 0) {
      setTriageStates((prev) => {
        const next = { ...prev };
        for (const id of newlyQueued) next[id] = 'queued';
        return next;
      });
      setTriageErrors((prev) => {
        const next = { ...prev };
        for (const id of newlyQueued) delete next[id];
        return next;
      });
      setTriageStats((prev) => ({
        running: true,
        done: prev.running ? prev.done : 0,
        total: (prev.running ? prev.total : 0) + newlyQueued.length,
      }));
    }

    if (triageWorkerActiveRef.current) return;
    triageWorkerActiveRef.current = true;

    try {
      while (pendingTriageQueueRef.current.length > 0 && !cancelTriageRef.current) {
        const chunk = pendingTriageQueueRef.current.splice(0, 3);
        setTriageStates((prev) => {
          const next = { ...prev };
          for (const id of chunk) next[id] = 'running';
          return next;
        });

        try {
          let returnedProposals: TriageProposal[] = [];
          let nextSnap: OrbitSnapshot | undefined;
          let engineLabel = 'local';

          if (forceLocal) {
            const localRes = await mcpApp.callServerTool({
              name: 'app_orbit_local_triage',
              arguments: { conversationIds: chunk },
            });
            const localSc = localRes.structuredContent as { proposals?: TriageProposal[] } | undefined;
            returnedProposals = localSc?.proposals || [];
            if (returnedProposals.length > 0) {
              const batchRes = await mcpApp.callServerTool({
                name: 'app_orbit_batch_update',
                arguments: {
                  updates: returnedProposals.map((p) => ({
                    conversationId: p.conversationId,
                    title: p.suggestedTitle,
                    summary: p.suggestedSummary,
                    tags: p.suggestedTags,
                  })),
                },
              });
              const batchSc = batchRes.structuredContent as { snapshot?: OrbitSnapshot } | undefined;
              nextSnap = batchSc?.snapshot;
            }
          } else {
            const aiRes = await mcpApp.callServerTool({
              name: 'app_orbit_ai_triage',
              arguments: { conversationIds: chunk, autoApply: true },
            });
            const aiSc = aiRes.structuredContent as {
              ok?: boolean;
              error?: string;
              engineUsed?: string;
              proposals?: TriageProposal[];
              snapshot?: OrbitSnapshot;
            } | undefined;
            if (!aiSc?.ok) {
              throw new Error(aiSc?.error || 'AI summarization failed.');
            }
            returnedProposals = aiSc.proposals || [];
            nextSnap = aiSc.snapshot;
            engineLabel = aiSc.engineUsed || 'ai';
          }

          if (nextSnap) {
            applyToolResult({ snapshot: nextSnap });
          }

          // Stage suggested cross-project moves cleanly without touching annotation live updates
          if (returnedProposals.length > 0) {
            setDraftOps((prev) => {
              let ops = [...prev];
              for (const p of returnedProposals) {
                if (!p.suggestedProjectId) continue;
                const conv = snapshot.conversations.find((x) => x.id === p.conversationId);
                if (conv && p.suggestedProjectId !== conv.projectId) {
                  ops = buildStagedMove(
                    ops,
                    { ...conv, title: p.suggestedTitle, summary: p.suggestedSummary, tags: p.suggestedTags },
                    p.suggestedProjectId,
                  );
                }
              }
              return ops;
            });
          }

          setTriageStates((prev) => {
            const next = { ...prev };
            for (const id of chunk) next[id] = 'done';
            return next;
          });
          setTriageStats((prev) => ({
            ...prev,
            done: prev.done + chunk.length,
          }));
          if (pendingTriageQueueRef.current.length === 0) {
            showFlash(`✨ ${engineLabel} 已完成总结并自动打标`);
          }
        } catch (err) {
          const msg = (err as Error).message || 'AI request failed';
          setAiError(msg);
          setTriageStates((prev) => {
            const next = { ...prev };
            for (const id of chunk) next[id] = 'error';
            for (const qid of pendingTriageQueueRef.current) {
              if (next[qid] === 'queued') delete next[qid];
            }
            return next;
          });
          setTriageErrors((prev) => {
            const next = { ...prev };
            for (const id of chunk) next[id] = msg;
            return next;
          });
          pendingTriageQueueRef.current = [];
          break;
        }
      }
    } finally {
      triageWorkerActiveRef.current = false;
      setTriageStats((prev) => ({ ...prev, running: false }));
    }
  };

  const confirmRestartQueue = async () => {
    const res = await mcpApp.callServerTool({
      name: 'app_orbit_save_queue',
      arguments: { ops: draftOps, startWatcher: true },
    });
    applyToolResult(res.structuredContent as Record<string, unknown> | undefined, { syncDraftOps: true });
    showFlash(s.watcherReady);
  };

  const applyAndRestartNow = async () => {
    setShowRestartConfirm(false);
    showFlash(s.restartingToast);
    await mcpApp.callServerTool({
      name: 'app_orbit_save_queue',
      arguments: { ops: draftOps, relaunchNow: true },
    });
  };

  const clearQueue = async () => {
    const res = await mcpApp.callServerTool({
      name: 'app_orbit_save_queue',
      arguments: { ops: [], startWatcher: false },
    });
    applyToolResult(res.structuredContent as Record<string, unknown> | undefined, { syncDraftOps: true });
  };

  const updateConfig = async (patch: Partial<OrbitSnapshot['config']>) => {
    const res = await mcpApp.callServerTool({
      name: 'app_orbit_update_config',
      arguments: patch,
    });
    applyToolResult(res.structuredContent as Record<string, unknown> | undefined);
  };

  const normalizeAllExisting = async () => {
    if (!snapshot) return;
    const preset: NamingPreset = snapshot.config.namingPreset;
    const updates = effectiveConvs
      .filter((c) => !c.archived)
      .map((c) => ({ conversationId: c.id, title: formatTitleWithPreset(c.title, preset), orig: c.title }))
      .filter((u) => u.title !== u.orig)
      .map(({ conversationId, title }) => ({ conversationId, title }));
    if (updates.length > 0) {
      const res = await mcpApp.callServerTool({
        name: 'app_orbit_batch_update',
        arguments: { updates },
      });
      applyToolResult(res.structuredContent as Record<string, unknown> | undefined);
    }
    setShowRules(false);
    showFlash(`Normalized ${updates.length} title(s)`);
  };

  if (!snapshot) {
    return (
      <div className="orbit-shell">
        <div className="pt-card" style={{ padding: 24, textAlign: 'center', opacity: 0.7 }}>
          Loading Orbit workspace…
        </div>
      </div>
    );
  }

  const activeConvs = effectiveConvs.filter((c) => !c.archived);
  const windowedConvs = filteredConvs.slice(0, visibleLimit);
  const aiStatus = snapshot.aiStatus;
  const aiEngineBadge =
    aiStatus.preferredEngine === 'api'
      ? `API (${aiStatus.envDetectedLabel || snapshot.config.aiApi.model})`
      : aiStatus.preferredEngine === 'codex'
        ? 'Codex CLI'
        : aiStatus.preferredEngine === 'claude'
          ? 'Claude CLI'
          : 'Local Rules';

  return (
    <div className="orbit-shell">
      {/* Header */}
      <header className="pt-card" style={{ padding: '10px 14px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          {Ic.orbit}
          <strong style={{ fontSize: 14 }}>{s.brand}</strong>
          <span className="pt-pill">
            <span className={`pt-dot ${snapshot.lsConnected ? 'green' : ''}`} />
            <span>{snapshot.lsConnected ? s.liveReady : s.queueOnly}</span>
          </span>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          {triageStats.running ? (
            <div className="pt-pill" style={{ padding: '4px 10px', gap: 8, color: 'inherit' }}>
              {Ic.spin}
              <span>{s.triageRunningLabel} {triageStats.done}/{triageStats.total}</span>
              <button
                className="pt-btn pt-btn-secondary"
                style={{ padding: '2px 8px', fontSize: 11 }}
                onClick={stopInlineTriage}
              >
                {s.stopTriage}
              </button>
            </div>
          ) : (
            <button className="pt-btn pt-btn-primary" onClick={() => startInlineTriage()}>
              {Ic.spark}
              <span>{s.triageBtn}</span>
              {untriagedCount > 0 && (
                <span style={{ padding: '0 6px', borderRadius: 99, background: 'rgba(255,255,255,0.22)', fontSize: 11 }}>
                  {untriagedCount}
                </span>
              )}
            </button>
          )}

          <input
            className="pt-input"
            style={{ width: 180 }}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setVisibleLimit(PAGE_SIZE);
            }}
            placeholder={s.search}
          />

          <div style={{ display: 'inline-flex', borderRadius: 8, overflow: 'hidden', border: '1px solid var(--color-border-primary, rgba(127,127,127,0.22))' }}>
            <button
              className="pt-btn"
              style={{
                borderRadius: 0,
                background: view === 'list' ? 'var(--color-background-tertiary, rgba(127,127,127,0.16))' : 'transparent',
                color: 'inherit',
              }}
              onClick={() => setView('list')}
            >
              {Ic.list} {s.list}
            </button>
            <button
              className="pt-btn"
              style={{
                borderRadius: 0,
                background: view === 'board' ? 'var(--color-background-tertiary, rgba(127,127,127,0.16))' : 'transparent',
                color: 'inherit',
              }}
              onClick={() => setView('board')}
            >
              {Ic.board} {s.board}
            </button>
          </div>

          <button className="pt-btn pt-btn-secondary" onClick={() => setShowRules(true)}>
            {s.rules}
          </button>

          <button
            className="pt-btn pt-btn-secondary"
            onClick={() => updateConfig({ lang: lang === 'zh' ? 'en' : 'zh' })}
          >
            {lang === 'zh' ? 'EN' : '中文'}
          </button>
        </div>
      </header>

      {/* Main Workspace */}
      <div className="workspace-grid">
        {view === 'list' && (
          <aside className="pt-card sidebar">
            <div>
              <button className={`nav-btn ${nav === 'all' ? 'active' : ''}`} onClick={() => setNav('all')}>
                <span>{s.allActive}</span>
                <span>{activeConvs.length}</span>
              </button>
              <button className={`nav-btn ${nav === 'pinned' ? 'active' : ''}`} onClick={() => setNav('pinned')}>
                <span>{s.pinned}</span>
                <span>{activeConvs.filter((c) => c.pinned).length}</span>
              </button>
              <button className={`nav-btn ${nav === 'unassigned' ? 'active' : ''}`} onClick={() => setNav('unassigned')}>
                <span>{s.unassigned}</span>
                <span>{activeConvs.filter((c) => c.projectId === 'outside-of-project').length}</span>
              </button>
              <button className={`nav-btn ${nav === 'archived' ? 'active' : ''}`} onClick={() => setNav('archived')}>
                <span>{s.archived}</span>
                <span>{effectiveConvs.filter((c) => c.archived).length}</span>
              </button>
            </div>

            <div style={{ borderTop: '1px solid var(--color-border-secondary, rgba(127,127,127,0.16))', paddingTop: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 8px 4px', fontSize: 11, fontWeight: 600, opacity: 0.7 }}>
                <span>{s.projects}</span>
                <button className="icon-btn" title={s.newProj} onClick={() => setCreatingProj(true)}>
                  {Ic.plus}
                </button>
              </div>
              {effectiveProjects
                .filter((p) => !p.fixed)
                .map((p) => {
                  const cnt = activeConvs.filter((c) => c.projectId === p.id).length;
                  if (editingProjId === p.id) {
                    return (
                      <div key={p.id} style={{ padding: '2px 4px' }}>
                        <input
                          autoFocus
                          className="pt-input"
                          style={{ width: '100%' }}
                          value={editingProjValue}
                          onChange={(e) => setEditingProjValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') stageRenameProject(p, editingProjValue);
                            if (e.key === 'Escape') setEditingProjId(null);
                          }}
                          onBlur={() => stageRenameProject(p, editingProjValue)}
                        />
                      </div>
                    );
                  }
                  return (
                    <div
                      key={p.id}
                      className={`nav-btn ${nav === p.id ? 'active' : ''}`}
                      onClick={() => setNav(p.id)}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        {Ic.folder}
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {p.name}
                        </span>
                      </span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <button
                          className="icon-btn row-actions"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingProjId(p.id);
                            setEditingProjValue(p.name);
                          }}
                        >
                          {Ic.edit}
                        </button>
                        <span style={{ fontSize: 11, opacity: 0.75 }}>{cnt}</span>
                      </span>
                    </div>
                  );
                })}
              {creatingProj && (
                <div style={{ padding: '4px' }}>
                  <input
                    autoFocus
                    className="pt-input"
                    style={{ width: '100%' }}
                    placeholder={s.newProj}
                    value={newProjName}
                    onChange={(e) => setNewProjName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') stageCreateProject(newProjName);
                      if (e.key === 'Escape') setCreatingProj(false);
                    }}
                    onBlur={() => stageCreateProject(newProjName)}
                  />
                </div>
              )}
            </div>

            {tagCounts.length > 0 && (
              <div style={{ borderTop: '1px solid var(--color-border-secondary, rgba(127,127,127,0.16))', paddingTop: 8 }}>
                <div style={{ padding: '0 8px 6px', fontSize: 11, fontWeight: 600, opacity: 0.7 }}>{s.tags}</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, padding: '0 4px' }}>
                  {tagCounts.slice(0, 12).map(([tg, cnt]) => (
                    <button
                      key={tg}
                      className="pt-pill"
                      style={{
                        cursor: 'pointer',
                        background: tagFilter === tg ? 'var(--color-ring-primary, #2563eb)' : undefined,
                        color: tagFilter === tg ? '#fff' : undefined,
                      }}
                      onClick={() => setTagFilter((cur) => (cur === tg ? null : tg))}
                    >
                      {tg} {cnt}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </aside>
        )}

        <main className="main-pane">
          {showLocalPromptBanner && (
            <div className="pt-card" style={{ padding: '10px 12px', marginBottom: 10, display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 12, opacity: 0.88 }}>ℹ️ {s.noAiHint}</span>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button className="pt-btn pt-btn-primary" onClick={() => startInlineTriage(undefined, true)}>
                  {s.localQuickBtn}
                </button>
                {canMessageHost && (
                  <button className="pt-btn pt-btn-secondary" onClick={() => { setShowLocalPromptBanner(false); handoffToAgent(); }}>
                    {s.engineAgent}
                  </button>
                )}
                <button className="pt-btn pt-btn-secondary" onClick={() => { setShowLocalPromptBanner(false); setShowRules(true); }}>
                  {s.openSettingsBtn}
                </button>
                <button className="pt-btn pt-btn-secondary" onClick={() => setShowLocalPromptBanner(false)}>
                  {s.close}
                </button>
              </div>
            </div>
          )}

          {aiError && (
            <div className="pt-card" style={{ padding: '8px 12px', marginBottom: 10, borderColor: '#dc2626', color: '#dc2626', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12 }}>
              <span>⚠️ {aiError}</span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="pt-btn pt-btn-secondary" onClick={() => setShowRules(true)}>{s.openSettingsBtn}</button>
                <button className="pt-btn pt-btn-secondary" onClick={() => setAiError(null)}>{s.close}</button>
              </div>
            </div>
          )}

          {view === 'list' ? (
            <div className="pt-card" style={{ overflow: 'hidden' }}>
              {windowedConvs.length === 0 ? (
                <div style={{ padding: 48, textAlign: 'center', opacity: 0.65 }}>{s.empty}</div>
              ) : (
                <>
                  {windowedConvs.map((c) => {
                    const origProj = snapshot.conversations.find((x) => x.id === c.id)?.projectId;
                    const moved = Boolean(origProj && origProj !== c.projectId);
                    const rowState = triageStates[c.id];
                    const rowErr = triageErrors[c.id];
                    return (
                      <div key={c.id}>
                        <div className="item-row">
                          <button
                            className="icon-btn"
                            style={{ color: c.pinned ? 'var(--color-ring-primary, #2563eb)' : undefined }}
                            onClick={() => mutateConv(c, { pinned: !c.pinned })}
                          >
                            {Ic.pin(c.pinned)}
                          </button>

                          <div style={{ flex: 1, minWidth: 0 }}>
                            {editingConvId === c.id ? (
                              <input
                                autoFocus
                                className="pt-input"
                                style={{ width: '100%' }}
                                value={editingConvValue}
                                onChange={(e) => setEditingConvValue(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    const val = editingConvValue.trim();
                                    setEditingConvId(null);
                                    if (val && val !== c.title) mutateConv(c, { title: val });
                                  }
                                  if (e.key === 'Escape') setEditingConvId(null);
                                }}
                                onBlur={() => {
                                  const val = editingConvValue.trim();
                                  setEditingConvId(null);
                                  if (val && val !== c.title) mutateConv(c, { title: val });
                                }}
                              />
                            ) : (
                              <>
                                <div
                                  onDoubleClick={() => {
                                    setEditingConvId(c.id);
                                    setEditingConvValue(c.title);
                                  }}
                                  style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 500, cursor: 'text', minWidth: 0 }}
                                >
                                  {rowState === 'running' ? (
                                    <span className="row-status-badge" title={s.runningRowLabel}>{Ic.spin}</span>
                                  ) : rowState === 'queued' ? (
                                    <span className="row-status-badge" title={s.queuedLabel}>{Ic.clock}</span>
                                  ) : rowState === 'done' ? (
                                    <span className="row-status-badge" title={s.doneLabel}>{Ic.check}</span>
                                  ) : rowState === 'error' ? (
                                    <button
                                      className="icon-btn"
                                      style={{ padding: 0 }}
                                      title={`${rowErr || 'Error'} · ${s.retryLabel}`}
                                      onClick={() => startInlineTriage([c.id])}
                                    >
                                      {Ic.alert}
                                    </button>
                                  ) : (
                                    c.needsTriage && <span className="pt-dot" />
                                  )}
                                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {c.title}
                                  </span>
                                </div>
                                <div style={{ fontSize: 11, opacity: 0.68, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {c.summary || s.noSummary}
                                </div>
                              </>
                            )}
                          </div>

                          <div style={{ display: 'flex', gap: 4, flexShrink: 0, alignItems: 'center' }}>
                            {rowState === 'running' ? (
                              <span className="pt-pill" style={{ color: '#2563eb', borderColor: 'rgba(37,99,235,0.35)' }}>
                                {Ic.spin} {s.runningRowLabel}
                              </span>
                            ) : rowState === 'queued' ? (
                              <span className="pt-pill">
                                {Ic.clock} {s.queuedLabel}
                              </span>
                            ) : c.tags.length > 0 ? (
                              c.tags.slice(0, 2).map((tg) => (
                                <span key={tg} className="pt-pill">{tg}</span>
                              ))
                            ) : (
                              <button
                                className="pt-pill"
                                style={{ cursor: 'pointer', color: 'var(--color-ring-primary, #2563eb)' }}
                                onClick={() => startInlineTriage([c.id])}
                              >
                                {Ic.spark} {s.quickTriage}
                              </button>
                            )}
                          </div>

                          <select
                            className="pt-input"
                            style={{
                              maxWidth: 144,
                              borderStyle: moved ? 'dashed' : undefined,
                              borderColor: moved ? '#f59e0b' : undefined,
                            }}
                            value={c.projectId}
                            onChange={(e) => stageProjectMove(c, e.target.value)}
                          >
                            {effectiveProjects.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>

                          <span style={{ fontSize: 11, opacity: 0.65, width: 42, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                            {c.lastModifiedTime.slice(5, 10)}
                          </span>

                          <div className="row-actions">
                            <button className="icon-btn" title={s.quickTriage} onClick={() => startInlineTriage([c.id])}>
                              {Ic.spark}
                            </button>
                            <button
                              className="icon-btn"
                              title="Rename"
                              onClick={() => {
                                setEditingConvId(c.id);
                                setEditingConvValue(c.title);
                              }}
                            >
                              {Ic.edit}
                            </button>
                            <button
                              className="icon-btn"
                              title="Tags"
                              onClick={() => setTagPickerConvId((cur) => (cur === c.id ? null : c.id))}
                            >
                              {Ic.tag}
                            </button>
                            <button
                              className="icon-btn"
                              title="Archive"
                              onClick={() => mutateConv(c, { archived: !c.archived })}
                            >
                              {Ic.arch}
                            </button>
                          </div>
                        </div>

                        {tagPickerConvId === c.id && (
                          <div className="pt-well" style={{ margin: '0 12px 8px', padding: '8px 10px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                            {snapshot.config.defaultTagPalette.map((tg) => {
                              const active = c.tags.includes(tg);
                              return (
                                <button
                                  key={tg}
                                  className="pt-pill"
                                  style={{
                                    cursor: 'pointer',
                                    background: active ? 'var(--color-ring-primary, #2563eb)' : undefined,
                                    color: active ? '#fff' : undefined,
                                  }}
                                  onClick={() => {
                                    const next = active ? c.tags.filter((x) => x !== tg) : [...c.tags, tg];
                                    mutateConv(c, { tags: next });
                                  }}
                                >
                                  {tg}
                                </button>
                              );
                            })}
                            <input
                              className="pt-input"
                              style={{ width: 110 }}
                              placeholder="+ Tag"
                              value={customTagInput}
                              onChange={(e) => setCustomTagInput(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && customTagInput.trim()) {
                                  const next = Array.from(new Set([...c.tags, customTagInput.trim()]));
                                  setCustomTagInput('');
                                  mutateConv(c, { tags: next });
                                }
                              }}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {filteredConvs.length > visibleLimit && (
                    <div style={{ padding: 12, textAlign: 'center' }}>
                      <button
                        className="pt-btn pt-btn-secondary"
                        onClick={() => setVisibleLimit((v) => v + PAGE_SIZE)}
                      >
                        {s.loadMore} ({filteredConvs.length - visibleLimit})
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          ) : (
            <div className="board-wrap">
              {effectiveProjects.map((p) => {
                const colItems = filteredConvs.filter((c) => c.projectId === p.id).slice(0, visibleLimit);
                return (
                  <div
                    key={p.id}
                    className={`pt-card kb-col ${dropProjId === p.id ? 'drop-hover' : ''}`}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDropProjId(p.id);
                    }}
                    onDragLeave={() => setDropProjId(null)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDropProjId(null);
                      const cid = dragConvId || e.dataTransfer.getData('text/plain');
                      const conv = effectiveConvs.find((x) => x.id === cid);
                      if (conv) stageProjectMove(conv, p.id);
                      setDragConvId(null);
                    }}
                  >
                    <div style={{ padding: '10px 12px', borderBottom: '1px solid var(--color-border-secondary, rgba(127,127,127,0.16))', display: 'flex', alignItems: 'center', gap: 6 }}>
                      {Ic.folder}
                      {editingProjId === p.id ? (
                        <input
                          autoFocus
                          className="pt-input"
                          style={{ flex: 1 }}
                          value={editingProjValue}
                          onChange={(e) => setEditingProjValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') stageRenameProject(p, editingProjValue);
                            if (e.key === 'Escape') setEditingProjId(null);
                          }}
                          onBlur={() => stageRenameProject(p, editingProjValue)}
                        />
                      ) : (
                        <strong style={{ fontSize: 12, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {p.name}
                        </strong>
                      )}
                      <span style={{ fontSize: 11, opacity: 0.7 }}>{colItems.length}</span>
                      {!p.fixed && (
                        <button
                          className="icon-btn"
                          onClick={() => {
                            setEditingProjId(p.id);
                            setEditingProjValue(p.name);
                          }}
                        >
                          {Ic.edit}
                        </button>
                      )}
                    </div>

                    <div style={{ padding: 8, display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 460, overflowY: 'auto', minHeight: 96 }}>
                      {colItems.map((c) => {
                        const origProj = snapshot.conversations.find((x) => x.id === c.id)?.projectId;
                        const moved = Boolean(origProj && origProj !== c.projectId);
                        const cardState = triageStates[c.id];
                        return (
                          <div
                            key={c.id}
                            draggable
                            className={`pt-well kb-card ${moved ? 'pending' : ''}`}
                            onDragStart={(e) => {
                              setDragConvId(c.id);
                              e.dataTransfer.setData('text/plain', c.id);
                            }}
                            onDragEnd={() => setDragConvId(null)}
                          >
                            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
                              <button
                                className="icon-btn"
                                style={{ padding: 2, color: c.pinned ? 'var(--color-ring-primary, #2563eb)' : undefined }}
                                onClick={() => mutateConv(c, { pinned: !c.pinned })}
                              >
                                {Ic.pin(c.pinned)}
                              </button>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontSize: 12, fontWeight: 500, lineHeight: 1.35, display: 'flex', alignItems: 'center', gap: 5 }}>
                                  {cardState === 'running' ? Ic.spin : cardState === 'queued' ? Ic.clock : cardState === 'done' ? Ic.check : cardState === 'error' ? Ic.alert : null}
                                  <span>{c.title}</span>
                                </div>
                                {c.summary && (
                                  <div style={{ fontSize: 11, opacity: 0.68, marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {c.summary}
                                  </div>
                                )}
                              </div>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 6, fontSize: 11, opacity: 0.72 }}>
                              <span>
                                {cardState === 'running'
                                  ? s.runningRowLabel
                                  : c.tags.slice(0, 2).join(' · ') || c.lastModifiedTime.slice(5, 10)}
                              </span>
                              <div className="row-actions">
                                <button className="icon-btn" onClick={() => startInlineTriage([c.id])}>{Ic.spark}</button>
                                <button className="icon-btn" onClick={() => mutateConv(c, { archived: true })}>{Ic.arch}</button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}

              {creatingProj ? (
                <div className="pt-card" style={{ width: 220, padding: 12, flexShrink: 0 }}>
                  <input
                    autoFocus
                    className="pt-input"
                    style={{ width: '100%' }}
                    placeholder={s.newProj}
                    value={newProjName}
                    onChange={(e) => setNewProjName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') stageCreateProject(newProjName);
                      if (e.key === 'Escape') setCreatingProj(false);
                    }}
                    onBlur={() => stageCreateProject(newProjName)}
                  />
                </div>
              ) : (
                <button
                  className="pt-card"
                  style={{ width: 180, height: 90, flexShrink: 0, borderStyle: 'dashed', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, color: 'inherit', opacity: 0.75 }}
                  onClick={() => setCreatingProj(true)}
                >
                  {Ic.plus} {s.newProj}
                </button>
              )}
            </div>
          )}
        </main>
      </div>

      {/* Bottom Restart Queue Bar */}
      <footer className="pt-card" style={{ padding: '10px 14px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span className={`pt-dot ${draftOps.length === 0 ? 'green' : ''}`} />
          <strong>{draftOps.length} {s.pendingRestart}</strong>
          {snapshot.watcherActive && <span className="pt-pill">{s.watcherReady}</span>}
          {toast && <span className="pt-pill" style={{ color: 'inherit' }}>{toast}</span>}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {draftOps.length > 0 && (
            <button className="pt-btn pt-btn-secondary" onClick={clearQueue}>
              {s.clearQueue}
            </button>
          )}
          <button
            className="pt-btn pt-btn-secondary"
            disabled={draftOps.length === 0}
            onClick={confirmRestartQueue}
          >
            {s.confirmQueue}
          </button>
          <button
            className="pt-btn pt-btn-primary"
            disabled={draftOps.length === 0}
            onClick={() => setShowRestartConfirm(true)}
          >
            {s.applyRestart}
          </button>
        </div>
      </footer>

      {/* Apply & Restart Confirm Modal */}
      {showRestartConfirm && (
        <div className="modal-backdrop">
          <div className="modal-box" style={{ maxWidth: 460 }}>
            <strong style={{ fontSize: 14 }}>{s.restartModalTitle}</strong>
            <div style={{ fontSize: 12, opacity: 0.8, lineHeight: 1.6 }}>{s.restartModalDesc}</div>
            <div className="pt-well" style={{ padding: 10, fontSize: 12, borderColor: '#f59e0b' }}>
              ⚠️ {s.restartWarn}
            </div>
            <div style={{ maxHeight: 140, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
              {draftOps.map((op) => (
                <div key={op.id} className="pt-pill" style={{ justifyContent: 'space-between' }}>
                  <span>
                    {op.kind === 'create_project'
                      ? `+ Project: ${op.name}`
                      : op.kind === 'rename_project'
                        ? `Rename: ${op.oldName} → ${op.newName}`
                        : op.kind === 'move_conversation'
                          ? `Move: ${op.conversationTitle} → ${projectNameOf(op.targetProjectId)}`
                          : `Update: ${op.title || op.conversationId.slice(0, 8)}`}
                  </span>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="pt-btn pt-btn-secondary" onClick={() => setShowRestartConfirm(false)}>
                {s.close}
              </button>
              <button className="pt-btn pt-btn-primary" onClick={applyAndRestartNow}>
                {s.confirmRestartNow}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rules & Settings Modal */}
      {showRules && (
        <div className="modal-backdrop">
          <div className="modal-box" style={{ maxWidth: 540 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 14 }}>{s.rulesTitle}</strong>
              <button className="pt-btn pt-btn-secondary" onClick={() => setShowRules(false)}>
                {s.done}
              </button>
            </div>

            <div style={{ fontSize: 12, fontWeight: 600 }}>{s.presetLabel}</div>
            {(['zh_bracket', 'en_bracket', 'none'] as NamingPreset[]).map((preset) => (
              <label key={preset} className="pt-well" style={{ padding: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="radio"
                    checked={snapshot.config.namingPreset === preset}
                    onChange={() => updateConfig({ namingPreset: preset })}
                  />
                  <span>
                    {preset === 'zh_bracket'
                      ? '【分类】标题'
                      : preset === 'en_bracket'
                        ? '[Category] Title'
                        : 'No Prefix · Tags Only'}
                  </span>
                </span>
              </label>
            ))}

            <label className="pt-well" style={{ padding: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}>
              <span style={{ fontSize: 12 }}>{s.autoPrefixLabel}</span>
              <input
                type="checkbox"
                checked={snapshot.config.autoRewriteOnMove}
                onChange={(e) => updateConfig({ autoRewriteOnMove: e.target.checked })}
              />
            </label>

            {/* AI Engine Settings */}
            <div style={{ borderTop: '1px solid var(--color-border-secondary, rgba(127,127,127,0.18))', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 600 }}>{s.aiSectionLabel}</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <select
                  className="pt-input"
                  value={aiEngineForm}
                  onChange={(e) => setAiEngineForm(e.target.value as AiEngineId)}
                >
                  <option value="auto">Auto ({aiEngineBadge})</option>
                  <option value="api">Direct API (OpenAI / DeepSeek / Gemini / Anthropic)</option>
                  <option value="codex" disabled={!aiStatus.hasCodexCli}>
                    Codex CLI {aiStatus.hasCodexCli ? '(Ready)' : '(Not Found)'}
                  </option>
                  <option value="claude" disabled={!aiStatus.hasClaudeCli}>
                    Claude CLI {aiStatus.hasClaudeCli ? '(Ready)' : '(Not Found)'}
                  </option>
                  <option value="agent">Active Antigravity Agent</option>
                  <option value="local">Offline Rules Only</option>
                </select>
                <button
                  className="pt-btn pt-btn-secondary"
                  onClick={async () => {
                    await updateConfig({
                      aiEngine: aiEngineForm,
                      aiApi: { protocol: aiProtoForm, baseUrl: aiUrlForm, apiKey: aiKeyForm, model: aiModelForm },
                    });
                    setAiTestMsg('Testing…');
                    const res = await mcpApp.callServerTool({ name: 'app_orbit_test_ai', arguments: {} });
                    const sc = res.structuredContent as { ok?: boolean; message?: string } | undefined;
                    setAiTestMsg(sc?.message || 'Done');
                  }}
                >
                  {s.testAiBtn}
                </button>
              </div>

              {(aiEngineForm === 'api' || aiEngineForm === 'auto') && (
                <div className="pt-well" style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <select
                      className="pt-input"
                      value={aiProtoForm}
                      onChange={(e) => setAiProtoForm(e.target.value as AiApiProtocol)}
                    >
                      <option value="openai">OpenAI / DeepSeek / Ollama</option>
                      <option value="gemini">Google Gemini</option>
                      <option value="anthropic">Anthropic Claude</option>
                    </select>
                    <input
                      className="pt-input"
                      style={{ flex: 1, minWidth: 140 }}
                      placeholder="Base URL"
                      value={aiUrlForm}
                      onChange={(e) => setAiUrlForm(e.target.value)}
                    />
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <input
                      className="pt-input"
                      style={{ flex: 1, minWidth: 120 }}
                      placeholder="Model (e.g. gpt-4o-mini / deepseek-chat)"
                      value={aiModelForm}
                      onChange={(e) => setAiModelForm(e.target.value)}
                    />
                    <input
                      type="password"
                      className="pt-input"
                      style={{ flex: 1, minWidth: 140 }}
                      placeholder="API Key (optional if using CLI)"
                      value={aiKeyForm}
                      onChange={(e) => setAiKeyForm(e.target.value)}
                    />
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <button
                  className="pt-btn pt-btn-primary"
                  onClick={async () => {
                    await updateConfig({
                      aiEngine: aiEngineForm,
                      aiApi: { protocol: aiProtoForm, baseUrl: aiUrlForm, apiKey: aiKeyForm, model: aiModelForm },
                    });
                    showFlash('AI settings saved.');
                  }}
                >
                  {s.saveAiBtn}
                </button>
                {aiTestMsg && <span style={{ fontSize: 11, opacity: 0.8 }}>{aiTestMsg}</span>}
              </div>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 6, borderTop: '1px solid var(--color-border-secondary, rgba(127,127,127,0.18))' }}>
              <button className="pt-btn pt-btn-secondary" onClick={normalizeAllExisting}>
                {s.normalizeAll}
              </button>
              <button
                className="pt-btn pt-btn-secondary"
                onClick={async () => {
                  const res = await mcpApp.callServerTool({ name: 'app_orbit_create_launcher', arguments: {} });
                  const sc = res.structuredContent as { launcherPath?: string } | undefined;
                  showFlash(`Launcher created: ${sc?.launcherPath || 'Desktop'}`);
                }}
              >
                {s.launcherBtn}
              </button>
              {snapshot.undoAvailable && (
                <button
                  className="pt-btn pt-btn-secondary"
                  onClick={async () => {
                    const res = await mcpApp.callServerTool({ name: 'app_orbit_undo', arguments: {} });
                    applyToolResult(res.structuredContent as Record<string, unknown> | undefined);
                    showFlash('Undone last offline batch.');
                  }}
                >
                  {s.undoBatchBtn}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
