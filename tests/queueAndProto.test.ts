import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveGeminiPaths } from '../src/server/paths.js';
import { readPbtxtFile } from '../src/server/pbtxt.js';
import { encodeWireFields, decodeWireFields } from '../src/server/protoPatch.js';
import { OrbitStateStore } from '../src/server/state.js';
import { applyQueueOffline, undoLastBatchOffline } from '../src/server/offlineWorker.js';
import type { PendingOp } from '../src/shared/types.js';

const tempDirs: string[] = [];

afterEach(() => {
  for (const d of tempDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

function buildSampleSummaryProto(projectId: string): Buffer {
  const meta = encodeWireFields([
    { field: 18, wireType: 2, lenBytes: Buffer.from(projectId, 'utf8') },
  ]);
  return encodeWireFields([
    { field: 1, wireType: 2, lenBytes: Buffer.from('Sample chat title', 'utf8') },
    { field: 17, wireType: 2, lenBytes: meta },
  ]);
}

describe('offline queue engine & protobuf patching', () => {
  it('creates projects, migrates conversations atomically with backups, and supports undo', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-test-'));
    tempDirs.push(tmpRoot);
    const paths = resolveGeminiPaths(tmpRoot);
    fs.mkdirSync(paths.projectsDir, { recursive: true });
    fs.mkdirSync(paths.annotationsDir, { recursive: true });
    fs.mkdirSync(paths.conversationsDir, { recursive: true });

    const convId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const sumDb = new DatabaseSync(paths.summariesDb);
    sumDb.exec(`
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
    sumDb
      .prepare(
        'INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        convId,
        'Old Title',
        'Preview',
        4,
        '2026-12-23T00:00:00Z',
        '',
        'outside-of-project',
        buildSampleSummaryProto('outside-of-project'),
      );
    sumDb.close();

    const trajDb = new DatabaseSync(path.join(paths.conversationsDir, `${convId}.db`));
    trajDb.exec('CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB);');
    trajDb
      .prepare('INSERT INTO trajectory_metadata_blob VALUES (?, ?)')
      .run(
        'main',
        encodeWireFields([
          { field: 18, wireType: 2, lenBytes: Buffer.from('outside-of-project', 'utf8') },
        ]),
      );
    trajDb.close();

    const hubEntry = encodeWireFields([
      { field: 1, wireType: 2, lenBytes: Buffer.from(convId, 'utf8') },
      { field: 2, wireType: 2, lenBytes: buildSampleSummaryProto('outside-of-project') },
    ]);
    fs.writeFileSync(paths.hubProto, encodeWireFields([{ field: 1, wireType: 2, lenBytes: hubEntry }]));

    const stateStore = new OrbitStateStore(path.join(tmpRoot, 'orbit-data'));
    const ops: PendingOp[] = [
      {
        id: 'op-1',
        kind: 'create_project',
        tempProjectId: 'temp-proj-1',
        name: 'Active Dev',
        createdAt: new Date().toISOString(),
      },
      {
        id: 'op-2',
        kind: 'move_conversation',
        conversationId: convId,
        conversationTitle: 'Old Title',
        fromProjectId: 'outside-of-project',
        targetProjectId: 'temp-proj-1',
        newTitle: '[Dev] Clean Title',
        newTags: ['Dev', 'OAuth'],
        createdAt: new Date().toISOString(),
      },
      {
        id: 'op-3',
        kind: 'update_annotation',
        conversationId: convId,
        pinned: true,
        createdAt: new Date().toISOString(),
      },
    ];
    stateStore.saveQueue(ops);

    const res = applyQueueOffline(paths, stateStore);
    expect(res.appliedCount).toBe(3);
    expect(stateStore.loadQueue()).toHaveLength(0);

    // Verify new project JSON exists
    const projFiles = fs.readdirSync(paths.projectsDir).filter((f) => f.endsWith('.json'));
    expect(projFiles).toHaveLength(1);
    const createdProj = JSON.parse(
      fs.readFileSync(path.join(paths.projectsDir, projFiles[0]), 'utf8'),
    ) as { id: string; name: string };
    expect(createdProj.name).toBe('Active Dev');

    // Verify summaries DB + raw_summary protobuf
    const ro = new DatabaseSync(paths.summariesDb, { readOnly: true });
    const row = ro
      .prepare('SELECT project_id, raw_summary FROM conversation_summaries WHERE conversation_id = ?')
      .get(convId) as { project_id: string; raw_summary: Uint8Array };
    ro.close();
    expect(row.project_id).toBe(createdProj.id);
    const top = decodeWireFields(Buffer.from(row.raw_summary));
    const f17 = top.find((f) => f.field === 17)!;
    const f18 = decodeWireFields(f17.lenBytes!).find((f) => f.field === 18)!;
    expect(f18.lenBytes!.toString('utf8')).toBe(createdProj.id);

    // Verify pbtxt annotations
    const ann = readPbtxtFile(path.join(paths.annotationsDir, `${convId}.pbtxt`));
    expect(ann.title).toBe('[Dev] Clean Title');
    expect(ann.tags).toEqual(['Dev', 'OAuth']);
    expect(ann.pinned).toBe(true);

    // Verify backup created
    expect(
      fs.readdirSync(paths.antigravityDir).some((n) => n.startsWith('conversation_summaries.db.bak-')),
    ).toBe(true);

    // Verify undo restores original project_id & title
    const undone = undoLastBatchOffline(paths, stateStore);
    expect(undone).not.toBeNull();
    const roAfter = new DatabaseSync(paths.summariesDb, { readOnly: true });
    const rowAfter = roAfter
      .prepare('SELECT project_id FROM conversation_summaries WHERE conversation_id = ?')
      .get(convId) as { project_id: string };
    roAfter.close();
    expect(rowAfter.project_id).toBe('outside-of-project');
  });
});
