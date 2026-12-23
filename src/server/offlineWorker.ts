import { execSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import type { PendingOp, UndoBatch } from '../shared/types.js';
import { atomicWriteFile, createRotatedBackup, resolveGeminiPaths, type GeminiPaths } from './paths.js';
import { readPbtxtFile, writePbtxtPatch } from './pbtxt.js';
import {
  patchConversationSummaryProto,
  patchTrajectoryDbFiles,
  updateHubSummariesProto,
} from './protoPatch.js';
import { OrbitStateStore } from './state.js';

interface ProjectJson {
  id?: string;
  name?: string;
  projectResources?: {
    resources?: Array<{ folderUri?: string }>;
  };
  permissionGrants?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  isWorkspaceOnly?: boolean;
}

function loadProjectMap(paths: GeminiPaths): Map<string, { filePath: string; data: ProjectJson; folderUris: string[] }> {
  const map = new Map<string, { filePath: string; data: ProjectJson; folderUris: string[] }>();
  if (!fs.existsSync(paths.projectsDir)) return map;
  for (const name of fs.readdirSync(paths.projectsDir)) {
    if (!name.endsWith('.json')) continue;
    const fp = path.join(paths.projectsDir, name);
    try {
      const data = JSON.parse(fs.readFileSync(fp, 'utf8')) as ProjectJson;
      const pid = data.id || path.basename(name, '.json');
      const resources = data.projectResources?.resources || [];
      const uris = resources.map((r) => r.folderUri).filter((u): u is string => Boolean(u));
      map.set(pid, { filePath: fp, data, folderUris: uris });
    } catch {
      // skip malformed project json
    }
  }
  return map;
}

export function applyQueueOffline(
  paths: GeminiPaths,
  stateStore: OrbitStateStore,
  explicitOps?: PendingOp[],
): { appliedCount: number; batch: UndoBatch | null } {
  const ops = explicitOps ?? stateStore.loadQueue();
  if (ops.length === 0) return { appliedCount: 0, batch: null };

  const tempIdMap = new Map<string, string>();
  const undoOps: UndoBatch['ops'] = [];
  const projectMap = loadProjectMap(paths);

  // 1. Create / rename projects first
  fs.mkdirSync(paths.projectsDir, { recursive: true });
  for (const op of ops) {
    if (op.kind === 'create_project') {
      const realId = crypto.randomUUID();
      tempIdMap.set(op.tempProjectId, realId);
      const uris = op.folderPath ? [pathToFileURL(path.resolve(op.folderPath)).href] : [];
      const payload: ProjectJson = {
        id: realId,
        name: op.name.trim(),
        projectResources: uris.length ? { resources: uris.map((folderUri) => ({ folderUri })) } : {},
        permissionGrants: { v2Migrated: true },
        settings: {},
        isWorkspaceOnly: false,
      };
      const filePath = path.join(paths.projectsDir, `${realId}.json`);
      atomicWriteFile(filePath, JSON.stringify(payload, null, 2));
      projectMap.set(realId, { filePath, data: payload, folderUris: uris });
    } else if (op.kind === 'rename_project') {
      const entry = projectMap.get(op.projectId);
      if (entry) {
        const oldName = entry.data.name || op.oldName;
        entry.data.name = op.newName.trim();
        atomicWriteFile(entry.filePath, JSON.stringify(entry.data, null, 2));
        undoOps.push({ kind: 'rename_project', projectId: op.projectId, oldName });
      }
    }
  }

  // 2. Collect conversation moves and annotation patches
  const moves: Array<{
    conversationId: string;
    fromProjectId: string;
    targetProjectId: string;
    workspaceUrisVal: string;
    primaryUri: string;
  }> = [];

  for (const op of ops) {
    if (op.kind === 'move_conversation') {
      const resolvedTarget = tempIdMap.get(op.targetProjectId) || op.targetProjectId;
      const targetProj = projectMap.get(resolvedTarget);
      const uris = targetProj?.folderUris || [];
      moves.push({
        conversationId: op.conversationId,
        fromProjectId: op.fromProjectId,
        targetProjectId: resolvedTarget,
        workspaceUrisVal: uris.length ? JSON.stringify(uris) : '',
        primaryUri: uris[0] || '',
      });
      undoOps.push({
        kind: 'move_conversation',
        conversationId: op.conversationId,
        fromProjectId: op.fromProjectId,
        oldTitle: op.conversationTitle,
      });

      if (op.newTitle || op.newTags) {
        const annPath = path.join(paths.annotationsDir, `${op.conversationId}.pbtxt`);
        const prevAnn = readPbtxtFile(annPath);
        undoOps.push({
          kind: 'update_annotation',
          conversationId: op.conversationId,
          oldTitle: prevAnn.title,
          oldTags: prevAnn.tags,
        });
        writePbtxtPatch(annPath, {
          ...(op.newTitle !== undefined ? { title: op.newTitle } : {}),
          ...(op.newTags !== undefined ? { tags: op.newTags } : {}),
        });
      }
    } else if (op.kind === 'update_annotation') {
      const annPath = path.join(paths.annotationsDir, `${op.conversationId}.pbtxt`);
      const prevAnn = readPbtxtFile(annPath);
      undoOps.push({
        kind: 'update_annotation',
        conversationId: op.conversationId,
        oldTitle: prevAnn.title,
        oldTags: prevAnn.tags,
        oldPinned: prevAnn.pinned,
        oldArchived: prevAnn.archived,
      });
      writePbtxtPatch(annPath, {
        ...(op.title !== undefined ? { title: op.title } : {}),
        ...(op.tags !== undefined ? { tags: op.tags } : {}),
        ...(op.pinned !== undefined ? { pinned: op.pinned } : {}),
        ...(op.archived !== undefined ? { archived: op.archived } : {}),
      });
    }
  }

  // 3. Patch GUI + CLI SQLite summary DBs, trajectory DBs, and hub proto atomically
  if (moves.length > 0) {
    for (const dbPath of [paths.summariesDb, paths.cliSummariesDb]) {
      if (!fs.existsSync(dbPath)) continue;
      createRotatedBackup(dbPath, 3);

      const rw = new DatabaseSync(dbPath);
      try {
        rw.exec('PRAGMA busy_timeout = 5000;');
        let hasRawSummary = true;
        try {
          rw.prepare('SELECT raw_summary FROM conversation_summaries LIMIT 1').get();
        } catch {
          hasRawSummary = false;
        }

        rw.exec('BEGIN IMMEDIATE;');
        for (const m of moves) {
          if (hasRawSummary) {
            const row = rw
              .prepare('SELECT raw_summary FROM conversation_summaries WHERE conversation_id = ?')
              .get(m.conversationId) as { raw_summary?: Uint8Array | null } | undefined;
            if (!row) continue;
            let patchedRaw: Buffer | null = null;
            if (row.raw_summary && row.raw_summary.length > 0) {
              try {
                patchedRaw = patchConversationSummaryProto(row.raw_summary, {
                  projectId: m.targetProjectId,
                  workspaceUri: m.primaryUri,
                });
              } catch {
                patchedRaw = null;
              }
            }
            if (patchedRaw) {
              rw.prepare(
                'UPDATE conversation_summaries SET project_id = ?, workspace_uris = ?, raw_summary = ? WHERE conversation_id = ?',
              ).run(m.targetProjectId, m.workspaceUrisVal, patchedRaw, m.conversationId);
            } else {
              rw.prepare(
                'UPDATE conversation_summaries SET project_id = ?, workspace_uris = ? WHERE conversation_id = ?',
              ).run(m.targetProjectId, m.workspaceUrisVal, m.conversationId);
            }
          } else {
            rw.prepare(
              'UPDATE conversation_summaries SET project_id = ?, workspace_uris = ? WHERE conversation_id = ?',
            ).run(m.targetProjectId, m.workspaceUrisVal, m.conversationId);
          }
        }
        rw.exec('COMMIT;');
        try {
          rw.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        } catch {
          // ignore
        }
      } catch (err) {
        try {
          rw.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      } finally {
        rw.close();
      }
    }

    patchTrajectoryDbFiles(
      paths,
      moves.map((m) => ({
        conversationId: m.conversationId,
        projectId: m.targetProjectId,
        workspaceUri: m.primaryUri,
      })),
    );

    const hubMap = new Map(
      moves.map((m) => [
        m.conversationId,
        { projectId: m.targetProjectId, workspaceUri: m.primaryUri },
      ]),
    );
    updateHubSummariesProto(paths.hubProto, hubMap);
  }

  // Also sync title updates to conversation_summaries.title when offline
  const titleUpdates = ops.filter(
    (o): o is Extract<PendingOp, { kind: 'update_annotation' }> =>
      o.kind === 'update_annotation' && o.title !== undefined,
  );
  if (titleUpdates.length > 0 && fs.existsSync(paths.summariesDb)) {
    const rw = new DatabaseSync(paths.summariesDb);
    try {
      rw.exec('PRAGMA busy_timeout = 5000;');
      rw.exec('BEGIN IMMEDIATE;');
      const stmt = rw.prepare('UPDATE conversation_summaries SET title = ? WHERE conversation_id = ?');
      for (const u of titleUpdates) {
        stmt.run(u.title!, u.conversationId);
      }
      rw.exec('COMMIT;');
    } catch {
      try {
        rw.exec('ROLLBACK;');
      } catch {
        // ignore
      }
    } finally {
      rw.close();
    }
  }

  const batch: UndoBatch = {
    batchId: `orbit-${Date.now()}`,
    timestamp: new Date().toISOString(),
    appliedCount: ops.length,
    ops: undoOps,
  };
  stateStore.appendUndoBatch(batch);
  if (!explicitOps) stateStore.clearQueue();
  return { appliedCount: ops.length, batch };
}

export function undoLastBatchOffline(paths: GeminiPaths, stateStore: OrbitStateStore): UndoBatch | null {
  const last = stateStore.popLastUndoBatch();
  if (!last) return null;

  const reverseOps: PendingOp[] = [];
  for (const item of last.ops) {
    const now = new Date().toISOString();
    if (item.kind === 'rename_project' && item.projectId && item.oldName) {
      reverseOps.push({
        id: `undo-${Date.now()}-${Math.random()}`,
        kind: 'rename_project',
        projectId: item.projectId,
        oldName: '',
        newName: item.oldName,
        createdAt: now,
      });
    } else if (item.kind === 'move_conversation' && item.conversationId && item.fromProjectId) {
      reverseOps.push({
        id: `undo-${Date.now()}-${Math.random()}`,
        kind: 'move_conversation',
        conversationId: item.conversationId,
        conversationTitle: item.oldTitle || '',
        fromProjectId: '',
        targetProjectId: item.fromProjectId,
        createdAt: now,
      });
    } else if (item.kind === 'update_annotation' && item.conversationId) {
      reverseOps.push({
        id: `undo-${Date.now()}-${Math.random()}`,
        kind: 'update_annotation',
        conversationId: item.conversationId,
        title: item.oldTitle,
        tags: item.oldTags,
        pinned: item.oldPinned,
        archived: item.oldArchived,
        createdAt: now,
      });
    }
  }

  if (reverseOps.length > 0) {
    applyQueueOffline(paths, stateStore, reverseOps);
    // Do not keep the synthetic undo batch on top of the undo stack
    stateStore.popLastUndoBatch();
  }
  return last;
}

function isAntigravityRunning(): boolean {
  try {
    if (process.platform === 'win32') {
      const out = execSync('tasklist /FO CSV /NH', { encoding: 'utf8', windowsHide: true });
      return /antigravity|language_server/i.test(out);
    }
    const out = execSync('pgrep -fi "antigravity|language_server" || true', { encoding: 'utf8' });
    return out.trim().length > 0;
  } catch {
    return false;
  }
}

function scrubGuiEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = { ...env };
  delete clean.ELECTRON_RUN_AS_NODE;
  delete clean.NODE_OPTIONS;
  delete clean.ANTIGRAVITY_LS_ADDRESS;
  delete clean.ANTIGRAVITY_CSRF_TOKEN;
  delete clean.ANTIGRAVITY_CONVERSATION_ID;
  delete clean.ANTIGRAVITY_AGENTAPI_EXE;
  return clean;
}

async function gracefulStopAntigravity(maxGraceMs = 6000): Promise<void> {
  try {
    if (process.platform === 'win32') {
      try {
        execSync('taskkill /IM Antigravity.exe', { stdio: 'ignore', windowsHide: true });
      } catch {
        // ignore if already closing
      }
      const deadline = Date.now() + maxGraceMs;
      while (Date.now() < deadline && isAntigravityRunning()) {
        await sleepMs(400);
      }
      if (isAntigravityRunning()) {
        try {
          execSync('taskkill /F /IM Antigravity.exe /T', { stdio: 'ignore', windowsHide: true });
        } catch {
          // ignore
        }
        try {
          execSync('taskkill /F /IM language_server_windows_x64.exe', { stdio: 'ignore', windowsHide: true });
        } catch {
          // ignore
        }
        try {
          execSync('powershell -NoProfile -Command "Get-Process | Where-Object { $_.ProcessName -match \'^(antigravity|language_server)\' } | Stop-Process -Force -ErrorAction SilentlyContinue"', { stdio: 'ignore', windowsHide: true });
        } catch {
          // ignore
        }
      }
    } else if (process.platform === 'darwin') {
      try {
        execSync('osascript -e \'tell application "Antigravity" to quit\'', { stdio: 'ignore' });
      } catch {
        // ignore
      }
      const deadline = Date.now() + maxGraceMs;
      while (Date.now() < deadline && isAntigravityRunning()) {
        await sleepMs(400);
      }
      if (isAntigravityRunning()) {
        try {
          execSync('pkill -KILL -fi "Antigravity|language_server"', { stdio: 'ignore' });
        } catch {
          // ignore
        }
      }
    } else {
      try {
        execSync('pkill -TERM -fi "antigravity"', { stdio: 'ignore' });
      } catch {
        // ignore
      }
      const deadline = Date.now() + maxGraceMs;
      while (Date.now() < deadline && isAntigravityRunning()) {
        await sleepMs(400);
      }
      if (isAntigravityRunning()) {
        try {
          execSync('pkill -KILL -fi "antigravity|language_server"', { stdio: 'ignore' });
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // best-effort
  }
}

function relaunchAntigravityApp(relaunchExe?: string): void {
  const cleanEnv = scrubGuiEnv(process.env);
  if (process.platform === 'darwin') {
    const target = relaunchExe || '/Applications/Antigravity.app';
    if (fs.existsSync(target)) {
      const child = spawn('open', [target], { detached: true, stdio: 'ignore', env: cleanEnv });
      child.unref();
    }
    return;
  }
  if (relaunchExe && fs.existsSync(relaunchExe)) {
    const child = spawn(relaunchExe, [], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      env: cleanEnv,
    });
    child.unref();
  }
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function runCli(): Promise<void> {
  const args = process.argv.slice(2);
  const getArg = (flag: string) => {
    const pref = `${flag}=`;
    const found = args.find((a) => a.startsWith(pref));
    return found ? found.slice(pref.length) : undefined;
  };
  const dataDir = getArg('--data-dir');
  const geminiDir = getArg('--gemini-dir');
  const relaunchExe = getArg('--relaunch');
  const watchMode = args.includes('--watch');
  const closeFirst = args.includes('--close-first');
  const applyNow = args.includes('--apply-now');

  const paths = resolveGeminiPaths(geminiDir);
  const stateStore = new OrbitStateStore(dataDir);

  if (closeFirst) {
    stateStore.setWatcherPid(process.pid);
    try {
      await sleepMs(700);
      await gracefulStopAntigravity(6500);
      await sleepMs(1200);
      applyQueueOffline(paths, stateStore);
      relaunchAntigravityApp(relaunchExe);
    } finally {
      stateStore.setWatcherPid(null);
    }
    return;
  }

  if (watchMode) {
    stateStore.setWatcherPid(process.pid);
    try {
      const maxWaitMs = 24 * 60 * 60 * 1000;
      const started = Date.now();
      while (Date.now() - started < maxWaitMs) {
        if (!isAntigravityRunning()) {
          await sleepMs(1200);
          if (!isAntigravityRunning()) {
            applyQueueOffline(paths, stateStore);
            if (relaunchExe) relaunchAntigravityApp(relaunchExe);
            break;
          }
        }
        await sleepMs(1500);
      }
    } finally {
      stateStore.setWatcherPid(null);
    }
    return;
  }

  if (applyNow) {
    const res = applyQueueOffline(paths, stateStore);
    console.log(JSON.stringify(res));
  }
}

// Only execute CLI when invoked directly as main script
const isDirectRun =
  process.argv[1] && path.basename(process.argv[1]).startsWith('offline-worker');
if (isDirectRun) {
  runCli().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
