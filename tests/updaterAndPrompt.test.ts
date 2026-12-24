import { DatabaseSync } from 'node:sqlite';
import { execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveGeminiPaths } from '../src/server/paths.js';
import { encodeWireFields } from '../src/server/protoPatch.js';
import { createOrbitServer } from '../src/server/server.js';
import { OrbitStateStore } from '../src/server/state.js';
import { OrbitService } from '../src/server/store.js';
import {
  applyStagedPluginUpdate,
  checkForPluginUpdate,
  compareVersions,
  runPluginUpdateJob,
} from '../src/server/updater.js';

const tempDirs: string[] = [];

afterEach(() => {
  for (const d of tempDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('plugin updater & Antigravity prompt handoff', () => {
  it('compares semantic versions accurately', () => {
    expect(compareVersions('v1.0.4', '1.0.3')).toBe(1);
    expect(compareVersions('1.0.3', 'v1.0.3')).toBe(0);
    expect(compareVersions('1.0.2', '1.0.10')).toBe(-1);
    expect(compareVersions('1.1.0', '1.1.0-beta.1')).toBe(1);
  });

  it('checks GitHub releases, caches result, verifies sha256 zip, and applies with backup', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-upd-'));
    tempDirs.push(root);
    const pluginDir = path.join(root, 'plugin');
    const dataDir = path.join(root, 'data');
    const srcBundleDir = path.join(root, 'new-release');
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(path.join(srcBundleDir, 'skills', 'orbit-triage'), { recursive: true });

    fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify({ name: 'antigravity-orbit', version: '1.0.3' }));
    fs.writeFileSync(path.join(pluginDir, 'server.mjs'), 'console.log("old");');

    fs.writeFileSync(path.join(srcBundleDir, 'plugin.json'), JSON.stringify({ name: 'antigravity-orbit', version: '1.0.4' }));
    fs.writeFileSync(path.join(srcBundleDir, 'server.mjs'), 'console.log("new-1.0.4");');
    fs.writeFileSync(path.join(srcBundleDir, 'skills', 'orbit-triage', 'SKILL.md'), '# Updated Skill');

    const zipPath = path.join(root, 'antigravity-orbit-bundle.zip');
    if (process.platform === 'win32') {
      execSync(`tar.exe -a -cf "${zipPath}" -C "${srcBundleDir}" .`);
    } else {
      execSync(`zip -r "${zipPath}" .`, { cwd: srcBundleDir });
    }
    const zipBytes = fs.readFileSync(zipPath);
    const sha = crypto.createHash('sha256').update(zipBytes).digest('hex');

    let apiCalls = 0;
    const mockFetcher = async (url: string) => {
      if (url.includes('releases/latest')) {
        apiCalls += 1;
        return {
          status: 200,
          body: Buffer.from(
            JSON.stringify({
              tag_name: 'v1.0.4',
              html_url: 'https://github.com/2879966312/antigravity-orbit/releases/tag/v1.0.4',
              body: 'Added Antigravity skill & one-click updater',
              published_at: '2026-12-24T08:00:00Z',
              assets: [
                {
                  name: 'antigravity-orbit-bundle.zip',
                  browser_download_url: 'https://example.test/antigravity-orbit-bundle.zip',
                  size: zipBytes.length,
                  digest: `sha256:${sha}`,
                },
              ],
            }),
          ),
        };
      }
      return { status: 200, body: zipBytes };
    };

    const info1 = await checkForPluginUpdate({ pluginDir, dataDir, fetcher: mockFetcher });
    expect(info1.hasUpdate).toBe(true);
    expect(info1.latestVersion).toBe('1.0.4');
    expect(apiCalls).toBe(1);

    // Second check without force should use cache
    const info2 = await checkForPluginUpdate({ pluginDir, dataDir, fetcher: mockFetcher });
    expect(info2.hasUpdate).toBe(true);
    expect(apiCalls).toBe(1);

    const state = await runPluginUpdateJob({
      pluginDir,
      dataDir,
      fetcher: mockFetcher,
      applyInline: true,
    });
    expect(state.status).toBe('completed');
    expect(state.needsRestart).toBe(true);
    expect(fs.readFileSync(path.join(pluginDir, 'server.mjs'), 'utf8')).toContain('new-1.0.4');
    expect(fs.existsSync(path.join(pluginDir, 'skills', 'orbit-triage', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, 'updates', 'backup-1.0.3', 'server.mjs'))).toBe(true);
  });

  it('rejects invalid staged bundle without corrupting installed plugin', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-rb-'));
    tempDirs.push(root);
    const pluginDir = path.join(root, 'plugin');
    const stagedDir = path.join(root, 'staged');
    const backupDir = path.join(root, 'backup');
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.mkdirSync(stagedDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'plugin.json'), '{"version":"1.0.3"}');
    fs.writeFileSync(path.join(pluginDir, 'server.mjs'), 'old-ok');

    expect(() => applyStagedPluginUpdate({ stagedDir, pluginDir, backupDir })).toThrow(
      /missing plugin\.json or server\.mjs/i,
    );
    expect(fs.readFileSync(path.join(pluginDir, 'server.mjs'), 'utf8')).toBe('old-ok');
  });

  it('builds structured Antigravity handoff prompt with unlimited batch loop and skips queued items', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-prompt-'));
    tempDirs.push(root);
    const paths = resolveGeminiPaths(root);
    const store = new OrbitStateStore(path.join(root, 'data'));
    const svc = new OrbitService(paths, store, root);

    const outAll = svc.buildAgentHandoffPrompt(undefined, '优先归纳成【工具】');
    expect(outAll.prompt).toContain('orbit_triage_untriaged');
    expect(outAll.prompt).toContain('orbit_apply_triage');
    expect(outAll.prompt).toContain('优先归纳成【工具】');

    const outOne = svc.buildAgentHandoffPrompt(['conv-1'], '优先归纳成【工具】');
    expect(outOne.count).toBe(0);
    expect(outOne.prompt).toContain('orbit_apply_triage');
    expect(outAll.prompt).toContain('严禁自动归档');
  });

  it('filters out child subagent conversations and never auto-archives via orbit_apply_triage', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-child-'));
    tempDirs.push(root);
    const paths = resolveGeminiPaths(root);
    fs.mkdirSync(paths.antigravityDir, { recursive: true });

    const parentId = '11111111-1111-1111-1111-111111111111';
    const childId = '22222222-2222-2222-2222-222222222222';
    const db = new DatabaseSync(paths.summariesDb);
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT,
        preview TEXT,
        step_count INTEGER,
        last_modified_time TEXT,
        workspace_uris TEXT,
        project_id TEXT,
        raw_summary BLOB
      );
    `);

    const parentProto = encodeWireFields([
      {
        field: 17,
        wireType: 2,
        lenBytes: encodeWireFields([{ field: 6, wireType: 2, lenBytes: Buffer.from(parentId, 'utf8') }]),
      },
    ]);
    const childProto = encodeWireFields([
      {
        field: 17,
        wireType: 2,
        lenBytes: encodeWireFields([
          { field: 5, wireType: 2, lenBytes: Buffer.from(parentId, 'utf8') },
          { field: 6, wireType: 2, lenBytes: Buffer.from(parentId, 'utf8') },
        ]),
      },
    ]);

    const stmt = db.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    stmt.run(parentId, 'Parent Chat', 'Parent summary', 10, '2026-12-24T10:00:00Z', '', 'outside-of-project', parentProto);
    stmt.run(childId, '', '', 20, '2026-12-24T10:01:00Z', '', 'outside-of-project', childProto);
    db.close();

    const store = new OrbitStateStore(path.join(root, 'data'));
    const svc = new OrbitService(paths, store, root);
    const convs = svc.listConversations();
    expect(convs.map((c) => c.id)).toEqual([parentId]);

    // Verify orbit_apply_triage strips archived:true
    const { server } = createOrbitServer({ geminiDir: root, dataDir: path.join(root, 'data'), pluginDir: root });
    const tools = (server as unknown as { _registeredTools: Record<string, { handler: (args: unknown) => Promise<unknown> }> })._registeredTools;
    await tools.orbit_apply_triage.handler({
      items: [{ conversationId: parentId, title: '【开发】测试', tags: ['Dev'], archived: true }],
    });
    const queued = store.loadQueue();
    expect(queued[0].kind).toBe('update_annotation');
    if (queued[0].kind === 'update_annotation') {
      expect(queued[0].archived).toBeUndefined();
    }
  });
});
