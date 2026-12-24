import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import { resolveGeminiPaths } from './paths.js';
import { OrbitStateStore } from './state.js';
import { OrbitService } from './store.js';
import { getInstalledPluginVersion } from './updater.js';

export const APP_URI = 'ui://orbit/app.html';

declare const __EMBEDDED_APP_HTML_GZ__: string | undefined;
let cachedHtml: string | null = null;

function readAppHtml(explicitPath?: string): string {
  if (explicitPath && fs.existsSync(explicitPath)) {
    return fs.readFileSync(explicitPath, 'utf8');
  }
  const envPath = process.env.ORBIT_APP_HTML;
  if (envPath && fs.existsSync(envPath)) {
    return fs.readFileSync(envPath, 'utf8');
  }
  if (typeof __EMBEDDED_APP_HTML_GZ__ === 'string' && __EMBEDDED_APP_HTML_GZ__.length > 0) {
    if (cachedHtml === null) {
      cachedHtml = zlib.gunzipSync(Buffer.from(__EMBEDDED_APP_HTML_GZ__, 'base64')).toString('utf8');
    }
    return cachedHtml;
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(here, 'ui', 'index.html'),
    path.resolve(here, '..', '..', 'dist', 'ui', 'index.html'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return fs.readFileSync(c, 'utf8');
  }
  throw new Error('Orbit UI HTML bundle not found.');
}

const PendingOpSchema = z.discriminatedUnion('kind', [
  z.object({
    id: z.string(),
    kind: z.literal('create_project'),
    tempProjectId: z.string(),
    name: z.string().min(1),
    folderPath: z.string().optional(),
    createdAt: z.string(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal('rename_project'),
    projectId: z.string().min(1),
    oldName: z.string(),
    newName: z.string().min(1),
    createdAt: z.string(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal('move_conversation'),
    conversationId: z.string().min(1),
    conversationTitle: z.string(),
    fromProjectId: z.string(),
    targetProjectId: z.string().min(1),
    newTitle: z.string().optional(),
    newTags: z.array(z.string()).optional(),
    createdAt: z.string(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal('update_annotation'),
    conversationId: z.string().min(1),
    title: z.string().optional(),
    summary: z.string().optional(),
    tags: z.array(z.string()).optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
    createdAt: z.string(),
  }),
]);

export function createOrbitServer(opts?: {
  geminiDir?: string;
  dataDir?: string;
  appHtmlPath?: string;
  pluginDir?: string;
}) {
  const paths = resolveGeminiPaths(opts?.geminiDir);
  const stateStore = new OrbitStateStore(opts?.dataDir);
  const orbit = new OrbitService(paths, stateStore, opts?.pluginDir);
  const pluginVersion = getInstalledPluginVersion(orbit.pluginDir);

  const server = new McpServer(
    { name: 'antigravity-orbit', version: pluginVersion },
    { capabilities: { resources: {}, tools: {} } },
  );

  registerAppResource(
    server,
    'Orbit Workspace UI',
    APP_URI,
    {
      mimeType: RESOURCE_MIME_TYPE,
      description: 'Fluent-styled conversation organizer and project workbench for Antigravity.',
      _meta: { ui: { prefersBorder: false } },
    },
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: readAppHtml(opts?.appHtmlPath),
        },
      ],
    }),
  );

  registerAppTool(
    server,
    'open_orbit',
    {
      title: 'Orbit',
      description:
        'Open the Orbit conversation workspace to summarize, tag, rename, pin, archive, and drag-and-drop conversations across projects.',
      inputSchema: {
        view: z.enum(['list', 'board']).optional(),
        query: z.string().optional(),
        openTriage: z.boolean().optional(),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Orbit' },
            { type: 'global', title: 'Orbit' },
          ],
        },
      },
    },
    async (args) => {
      const snapshot = orbit.getSnapshot();
      const activeCount = snapshot.conversations.filter((c) => !c.archived).length;
      const triageCount = snapshot.conversations.filter((c) => c.needsTriage).length;
      return {
        content: [
          {
            type: 'text',
            text: `Orbit opened: ${activeCount} active conversations across ${snapshot.projects.length} projects (${triageCount} untriaged, ${snapshot.pendingOps.length} pending restart ops).`,
          },
        ],
        structuredContent: {
          initialView: args?.view ?? 'list',
          initialQuery: args?.query ?? '',
          openTriage: Boolean(args?.openTriage),
          snapshot,
        },
      };
    },
  );

  registerAppTool(
    server,
    'orbit_triage_untriaged',
    {
      title: 'Inspect Untriaged Conversations',
      description: 'List conversations missing tags, summaries, or clean titles alongside bounded transcript excerpts.',
      inputSchema: {
        limit: z.number().int().min(1).max(30).optional(),
      },
      _meta: { ui: { resourceUri: APP_URI } },
    },
    async (args) => {
      const cfg = stateStore.loadConfig();
      const allUntriaged = orbit.generateLocalTriage();
      const proposals = allUntriaged.slice(0, args?.limit ?? 20);
      return {
        content: [
          {
            type: 'text',
            text: proposals.length
              ? `Current Orbit settings: namingPreset=${cfg.namingPreset}, lang=${cfg.lang}.\nFound ${proposals.length} untriaged conversation(s) (${allUntriaged.length} total remaining):\n${proposals
                  .map((p) => `- ${p.conversationId}: "${p.originalTitle}" | excerpt: ${p.transcriptPreview || ''}`)
                  .join('\n')}`
              : 'All active conversations are already organized.',
          },
        ],
        structuredContent: {
          openTriage: true,
          config: cfg,
          totalRemaining: allUntriaged.length,
          proposals,
        },
      };
    },
  );

  registerAppTool(
    server,
    'orbit_apply_triage',
    {
      title: 'Apply AI Triage Results',
      description:
        'Persist AI-generated titles, 1-line summaries, and tags for one or more conversations (never archives user conversations).',
      inputSchema: {
        items: z.array(
          z.object({
            conversationId: z.string().min(1),
            title: z.string().optional(),
            summary: z.string().optional(),
            tags: z.array(z.string()).optional(),
            archived: z.boolean().optional(),
          }),
        ),
      },
      _meta: { ui: { resourceUri: APP_URI } },
    },
    async (args) => {
      // Never allow automated AI triage to silently archive user conversations
      const sanitized = args.items.map(({ conversationId, title, summary, tags }) => ({
        conversationId,
        ...(title !== undefined ? { title } : {}),
        ...(summary !== undefined ? { summary } : {}),
        ...(tags !== undefined ? { tags } : {}),
      }));
      const res = await orbit.batchUpdateConversations(sanitized);
      return {
        content: [
          {
            type: 'text',
            text: `Applied ${sanitized.length} AI triage item(s) (live=${res.liveCount}, queued=${res.queuedCount}).`,
          },
        ],
        structuredContent: { snapshot: res.snapshot },
      };
    },
  );

  registerAppTool(
    server,
    'orbit_get_settings',
    {
      title: 'Get Orbit Settings',
      description: 'Read current Orbit language, title naming preset, and cross-project prefix rewrite settings.',
      inputSchema: {},
      _meta: { ui: { resourceUri: APP_URI } },
    },
    async () => {
      const cfg = stateStore.loadConfig();
      return {
        content: [
          {
            type: 'text',
            text: `Orbit settings: lang=${cfg.lang}, namingPreset=${cfg.namingPreset}, autoRewriteOnMove=${cfg.autoRewriteOnMove}.`,
          },
        ],
        structuredContent: { config: cfg },
      };
    },
  );

  registerAppTool(
    server,
    'orbit_update_settings',
    {
      title: 'Update Orbit Settings',
      description:
        'Update Orbit language (zh/en), title naming preset (zh_bracket=【分类】标题, en_bracket=[Category] Title, none=Tags only), or cross-project auto prefix rewrite directly from chat.',
      inputSchema: {
        lang: z.enum(['zh', 'en']).optional(),
        namingPreset: z.enum(['zh_bracket', 'en_bracket', 'none']).optional(),
        autoRewriteOnMove: z.boolean().optional(),
      },
      _meta: { ui: { resourceUri: APP_URI } },
    },
    async (args) => {
      const snapshot = orbit.updateConfig(args);
      return {
        content: [
          {
            type: 'text',
            text: `Updated Orbit settings: lang=${snapshot.config.lang}, namingPreset=${snapshot.config.namingPreset}, autoRewriteOnMove=${snapshot.config.autoRewriteOnMove}.`,
          },
        ],
        structuredContent: { snapshot, config: snapshot.config },
      };
    },
  );

  // App-only RPCs
  registerAppTool(
    server,
    'app_orbit_snapshot',
    {
      title: 'Get Orbit Snapshot',
      description: 'Returns projects, conversations, config, AI status, and restart queue.',
      inputSchema: {},
      _meta: { ui: { visibility: ['app'] } },
    },
    async () => {
      const snapshot = orbit.getSnapshot();
      return {
        content: [{ type: 'text', text: 'OK' }],
        structuredContent: { snapshot },
      };
    },
  );

  registerAppTool(
    server,
    'app_orbit_update_conv',
    {
      title: 'Update Conversation Annotations',
      description: 'Updates title, summary, tags, pinned, or archived live via LS or queues if LS is unavailable.',
      inputSchema: {
        conversationId: z.string().min(1),
        title: z.string().optional(),
        summary: z.string().optional(),
        tags: z.array(z.string()).optional(),
        pinned: z.boolean().optional(),
        archived: z.boolean().optional(),
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    async (args) => {
      const res = await orbit.updateConversationLiveOrQueue(args.conversationId, {
        title: args.title,
        summary: args.summary,
        tags: args.tags,
        pinned: args.pinned,
        archived: args.archived,
      });
      return {
        content: [{ type: 'text', text: res.mode }],
        structuredContent: { ...res },
      };
    },
  );

  registerAppTool(
    server,
    'app_orbit_batch_update',
    {
      title: 'Batch Update Conversations',
      description: 'Applies multiple conversation updates and optional queued project moves in a single round-trip.',
      inputSchema: {
        updates: z.array(
          z.object({
            conversationId: z.string().min(1),
            title: z.string().optional(),
            summary: z.string().optional(),
            tags: z.array(z.string()).optional(),
            pinned: z.boolean().optional(),
            archived: z.boolean().optional(),
          }),
        ),
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    async (args) => {
      const res = await orbit.batchUpdateConversations(args.updates);
      return {
        content: [{ type: 'text', text: `live=${res.liveCount}, queued=${res.queuedCount}` }],
        structuredContent: { ...res },
      };
    },
  );

  registerAppTool(
    server,
    'app_orbit_save_queue',
    {
      title: 'Save Restart Queue',
      description:
        'Persists pending cross-project moves and project edits, optionally starting the exit watcher or restarting Antigravity immediately.',
      inputSchema: {
        ops: z.array(PendingOpSchema),
        startWatcher: z.boolean().optional(),
        relaunchNow: z.boolean().optional(),
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    async (args) => {
      const snapshot = orbit.savePendingOps(
        args.ops,
        Boolean(args.startWatcher),
        Boolean(args.relaunchNow),
      );
      return {
        content: [
          {
            type: 'text',
            text: args.relaunchNow
              ? `Saved ${args.ops.length} op(s) and initiated Antigravity restart.`
              : `Saved ${args.ops.length} queued operation(s).`,
          },
        ],
        structuredContent: { snapshot },
      };
    },
  );

  registerAppTool(
    server,
    'app_orbit_local_triage',
    {
      title: 'Generate Local Triage Proposals',
      description: 'Analyzes untriaged conversations locally with zero external API keys.',
      inputSchema: {
        conversationIds: z.array(z.string()).optional(),
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    async (args) => {
      const proposals = orbit.generateLocalTriage(args?.conversationIds);
      return {
        content: [{ type: 'text', text: `Generated ${proposals.length} proposal(s).` }],
        structuredContent: { proposals },
      };
    },
  );

  registerAppTool(
    server,
    'app_orbit_start_agent_triage',
    {
      title: 'Start Antigravity Background Triage Conversation',
      description: 'Launches an Antigravity conversation via ConversationService to summarize all untriaged conversations automatically.',
      inputSchema: {
        conversationIds: z.array(z.string()).optional(),
        customPrompt: z.string().optional(),
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    async (args) => {
      const res = await orbit.startAgentTriageSession(args?.conversationIds, args?.customPrompt);
      return {
        content: [{ type: 'text', text: res.ok ? 'Started' : res.error || 'Error' }],
        structuredContent: { ...res },
      };
    },
  );

  registerAppTool(
    server,
    'app_orbit_agent_triage_status',
    {
      title: 'Get Antigravity Triage Session Status',
      description: 'Polls live progress of the Antigravity summarization conversation and returns refreshed snapshot.',
      inputSchema: {},
      _meta: { ui: { visibility: ['app'] } },
    },
    async () => {
      const res = await orbit.getAgentTriageStatus();
      return {
        content: [{ type: 'text', text: res.session.running ? 'running' : 'idle' }],
        structuredContent: { ...res },
      };
    },
  );

  registerAppTool(
    server,
    'app_orbit_stop_agent_triage',
    {
      title: 'Stop Antigravity Triage Session Tracking',
      description: 'Stops tracking the background Antigravity summarization session and archives it.',
      inputSchema: {},
      _meta: { ui: { visibility: ['app'] } },
    },
    async () => {
      const res = await orbit.stopAgentTriageSession();
      return {
        content: [{ type: 'text', text: 'Stopped' }],
        structuredContent: { ...res },
      };
    },
  );

  registerAppTool(
    server,
    'app_orbit_agent_handoff',
    {
      title: 'Build Agent Summarization Prompt',
      description: 'Extracts bounded transcript snippets so the active Antigravity agent can summarize and apply back.',
      inputSchema: {
        conversationIds: z.array(z.string()).optional(),
        extraInstruction: z.string().optional(),
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    async (args) => {
      const res = orbit.buildAgentHandoffPrompt(args?.conversationIds, args?.extraInstruction);
      return {
        content: [{ type: 'text', text: `Prepared ${res.count} transcript excerpt(s).` }],
        structuredContent: { ...res },
      };
    },
  );

  registerAppTool(
    server,
    'app_orbit_triage_start',
    {
      title: 'Start Background Local Triage',
      description: 'Starts or appends to the server-side non-blocking local rule tagging job.',
      inputSchema: {
        conversationIds: z.array(z.string()).optional(),
        mode: z.enum(['local']).optional(),
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    async (args) => {
      const res = orbit.startTriageJob({
        conversationIds: args?.conversationIds,
        mode: 'local',
      });
      return {
        content: [{ type: 'text', text: res.ok ? 'Started' : res.error || 'Error' }],
        structuredContent: { ...res },
      };
    },
  );

  registerAppTool(
    server,
    'app_orbit_triage_status',
    {
      title: 'Get Background Triage Job Status',
      description: 'Fast non-blocking poll returning active/queued/completed IDs and fresh snapshot on changes.',
      inputSchema: {
        sinceUpdatedAt: z.number().optional(),
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    async (args) => {
      const res = orbit.getTriageJobStatus(args?.sinceUpdatedAt ?? 0);
      return {
        content: [{ type: 'text', text: res.changed ? 'updated' : 'ok' }],
        structuredContent: { ...res },
      };
    },
  );

  registerAppTool(
    server,
    'app_orbit_triage_stop',
    {
      title: 'Stop Background Triage Job',
      description: 'Cancels remaining queued triage items cleanly.',
      inputSchema: {},
      _meta: { ui: { visibility: ['app'] } },
    },
    async () => {
      const res = orbit.stopTriageJob();
      return {
        content: [{ type: 'text', text: 'Stopped' }],
        structuredContent: { ...res },
      };
    },
  );

  registerAppTool(
    server,
    'app_orbit_check_update',
    {
      title: 'Check Plugin Update',
      description: 'Checks GitHub Releases for a newer version of antigravity-orbit.',
      inputSchema: {
        force: z.boolean().optional(),
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    async (args) => {
      const res = await orbit.checkForUpdate(Boolean(args?.force));
      return {
        content: [
          {
            type: 'text',
            text: res.updateInfo.hasUpdate
              ? `Update available: v${res.updateInfo.latestVersion}`
              : `Up to date (v${res.updateInfo.currentVersion})`,
          },
        ],
        structuredContent: { ...res },
      };
    },
  );

  registerAppTool(
    server,
    'app_orbit_start_update',
    {
      title: 'Start One-Click Plugin Update',
      description: 'Downloads, verifies SHA-256, backs up, and installs the latest antigravity-orbit bundle.',
      inputSchema: {},
      _meta: { ui: { visibility: ['app'] } },
    },
    async () => {
      const res = await orbit.startPluginUpdate();
      return {
        content: [{ type: 'text', text: res.updateState.message || res.updateState.error || res.updateState.status }],
        structuredContent: { ...res },
      };
    },
  );

  registerAppTool(
    server,
    'app_orbit_update_status',
    {
      title: 'Get Plugin Update Status',
      description: 'Polls the active one-click update progress and completion status.',
      inputSchema: {},
      _meta: { ui: { visibility: ['app'] } },
    },
    async () => {
      const res = orbit.getUpdateStatus();
      return {
        content: [{ type: 'text', text: res.updateState.status }],
        structuredContent: { ...res },
      };
    },
  );

  registerAppTool(
    server,
    'app_orbit_relaunch',
    {
      title: 'Restart Antigravity',
      description: 'Gracefully closes and relaunches Antigravity so newly installed plugin updates take effect.',
      inputSchema: {},
      _meta: { ui: { visibility: ['app'] } },
    },
    async () => {
      const initiated = orbit.spawnApplyAndRestart();
      return {
        content: [{ type: 'text', text: initiated ? 'Relaunch initiated.' : 'Relaunch unavailable.' }],
        structuredContent: { initiated },
      };
    },
  );

  registerAppTool(
    server,
    'app_orbit_update_config',
    {
      title: 'Update Orbit Config',
      description: 'Saves user naming preset, language, and project transition rules.',
      inputSchema: {
        lang: z.enum(['zh', 'en']).optional(),
        namingPreset: z.enum(['zh_bracket', 'en_bracket', 'none']).optional(),
        autoRewriteOnMove: z.boolean().optional(),
        transitionRules: z
          .array(
            z.object({
              id: z.string(),
              targetProjectMatch: z.string(),
              prefixZh: z.string(),
              prefixEn: z.string(),
              stripSuffixes: z.array(z.string()).optional(),
            }),
          )
          .optional(),
        defaultTagPalette: z.array(z.string()).optional(),
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    async (args) => {
      const snapshot = orbit.updateConfig(args);
      return {
        content: [{ type: 'text', text: 'Config saved.' }],
        structuredContent: { snapshot },
      };
    },
  );

  registerAppTool(
    server,
    'app_orbit_undo',
    {
      title: 'Undo Last Applied Batch',
      description: 'Restores the last offline migration batch from undo history.',
      inputSchema: {},
      _meta: { ui: { visibility: ['app'] } },
    },
    async () => {
      const res = orbit.undoLastBatch();
      return {
        content: [{ type: 'text', text: res.undone ? 'Undone.' : 'Nothing to undo.' }],
        structuredContent: { ...res },
      };
    },
  );

  registerAppTool(
    server,
    'app_orbit_create_launcher',
    {
      title: 'Create Smart Launcher Script',
      description: 'Creates a desktop launcher that drains pending Orbit queue before starting Antigravity.',
      inputSchema: {},
      _meta: { ui: { visibility: ['app'] } },
    },
    async () => {
      const launcherPath = orbit.generateSmartLauncherScript();
      return {
        content: [{ type: 'text', text: launcherPath }],
        structuredContent: { launcherPath },
      };
    },
  );

  return { server, orbit, paths, stateStore };
}
