import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveGeminiPaths } from '../src/server/paths.js';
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
});
