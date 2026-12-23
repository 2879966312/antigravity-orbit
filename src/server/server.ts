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
}) {
  const paths = resolveGeminiPaths(opts?.geminiDir);
  const stateStore = new OrbitStateStore(opts?.dataDir);
  const orbit = new OrbitService(paths, stateStore);

  const server = new McpServer(
    { name: 'antigravity-orbit', version: '1.0.0' },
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
      description: 'List conversations missing tags, summaries, or clean titles alongside local triage suggestions.',
      inputSchema: {
        limit: z.number().int().min(1).max(100).optional(),
      },
      _meta: { ui: { resourceUri: APP_URI } },
    },
    async (args) => {
      const proposals = orbit.generateLocalTriage().slice(0, args?.limit ?? 30);
      return {
        content: [
          {
            type: 'text',
            text: proposals.length
              ? `Found ${proposals.length} untriaged conversation(s) ready for summarizing and tagging.`
              : 'All active conversations are already organized.',
          },
        ],
        structuredContent: {
          openTriage: true,
          proposals,
          snapshot: orbit.getSnapshot(),
        },
      };
    },
  );

  // App-only RPCs
  registerAppTool(
    server,
    'app_orbit_snapshot',
    {
      title: 'Get Orbit Snapshot',
      description: 'Returns projects, conversations, config, and restart queue.',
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
      description: 'Updates title, tags, pinned, or archived live via LS or queues if LS is unavailable.',
      inputSchema: {
        conversationId: z.string().min(1),
        title: z.string().optional(),
        tags: z.array(z.string()).optional(),
        pinned: z.boolean().optional(),
        archived: z.boolean().optional(),
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    async (args) => {
      const res = await orbit.updateConversationLiveOrQueue(args.conversationId, {
        title: args.title,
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
    'app_orbit_save_queue',
    {
      title: 'Save Restart Queue',
      description: 'Persists pending cross-project moves and project edits, optionally starting the exit watcher or restarting Antigravity immediately.',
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
