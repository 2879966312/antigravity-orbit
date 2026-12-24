import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { detectSystemProxyUrl } from '../src/server/aiSummarizer.js';
import { resolveGeminiPaths } from '../src/server/paths.js';
import { OrbitStateStore } from '../src/server/state.js';
import { OrbitService } from '../src/server/store.js';
import { extractBoundedTranscriptSnippet } from '../src/server/transcriptReader.js';

const tempDirs: string[] = [];

afterEach(() => {
  for (const d of tempDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('memory-bounded transcript reader', () => {
  it('extracts head user request and tail model outcome from multi-megabyte transcripts safely', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-tr-'));
    tempDirs.push(root);
    const paths = resolveGeminiPaths(root);
    const cid = '12345678-1234-1234-1234-123456789012';
    const logsDir = path.join(paths.antigravityDir, 'brain', cid, '.system_generated', 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    const trPath = path.join(logsDir, 'transcript.jsonl');

    const head = JSON.stringify({
      type: 'USER_INPUT',
      content: '<USER_REQUEST>\nFix OAuth timeout in Fastify server\n</USER_REQUEST>',
    });
    const fillerLine = JSON.stringify({
      type: 'GENERIC',
      content: 'x'.repeat(2048),
    });
    const tail = JSON.stringify({
      type: 'PLANNER_RESPONSE',
      content: 'Fixed OAuth callback timeout by increasing keepAliveTimeout and adding retry.',
    });

    const lines = [head, ...Array(60).fill(fillerLine), tail].join('\n');
    fs.writeFileSync(trPath, lines, 'utf8');

    const snippet = extractBoundedTranscriptSnippet(paths, cid, '', 500);
    expect(snippet).toContain('Fix OAuth timeout in Fastify server');
    expect(snippet).toContain('Fixed OAuth callback timeout');
    expect(snippet.length).toBeLessThanOrEqual(500);
  });

  it('detects proxy URL from env and executes background local triage job cleanly', async () => {
    const prev = process.env.HTTPS_PROXY;
    process.env.HTTPS_PROXY = '127.0.0.1:6864';
    try {
      expect(detectSystemProxyUrl()).toBe('http://127.0.0.1:6864');
    } finally {
      if (prev === undefined) delete process.env.HTTPS_PROXY;
      else process.env.HTTPS_PROXY = prev;
    }

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-job-'));
    tempDirs.push(root);
    const paths = resolveGeminiPaths(root);
    const store = new OrbitStateStore(path.join(root, 'data'));
    const svc = new OrbitService(paths, store);
    const start = svc.startTriageJob({ conversationIds: ['c1'], mode: 'local' });
    expect(start.ok).toBe(true);
    expect(start.job?.total).toBe(1);

    await new Promise((r) => setTimeout(r, 80));
    const st = svc.getTriageJobStatus(0);
    expect(st.job?.running).toBe(false);
    expect(st.job?.completed).toBe(1);
  });
});
