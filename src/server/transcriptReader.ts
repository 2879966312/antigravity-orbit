import fs from 'node:fs';
import path from 'node:path';
import type { GeminiPaths } from './paths.js';

const HEAD_BYTES = 24 * 1024;
const TAIL_BYTES = 16 * 1024;

function cleanUserText(raw: string): string {
  let text = String(raw || '');
  const m = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(text);
  if (m) text = m[1];
  text = text.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '');
  text = text.replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '');
  return text.replace(/\s+/g, ' ').trim();
}

function extractLinesFromTranscriptChunk(chunk: string): Array<{ type: string; text: string }> {
  const out: Array<{ type: string; text: string }> = [];
  for (const line of chunk.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) continue;
    try {
      const obj = JSON.parse(trimmed) as { type?: string; content?: unknown };
      if (obj.type !== 'USER_INPUT' && obj.type !== 'PLANNER_RESPONSE') continue;
      if (typeof obj.content !== 'string' || !obj.content.trim()) continue;
      const text = obj.type === 'USER_INPUT'
        ? cleanUserText(obj.content)
        : obj.content.replace(/\s+/g, ' ').trim();
      if (text) out.push({ type: obj.type, text: text.slice(0, 420) });
    } catch {
      // skip truncated boundary line
    }
  }
  return out;
}

/**
 * Memory-bounded conversation excerpt extractor: reads at most 40 KB (head + tail)
 * from `transcript.jsonl` regardless of how large (10MB-100MB+) the full log is.
 */
export function extractBoundedTranscriptSnippet(
  paths: Pick<GeminiPaths, 'antigravityDir'>,
  conversationId: string,
  fallbackSummary = '',
  maxChars = 1000,
): string {
  const brainDir = path.join(paths.antigravityDir, 'brain', conversationId);
  const transcriptPath = path.join(brainDir, '.system_generated', 'logs', 'transcript.jsonl');

  const collected: string[] = [];

  if (fs.existsSync(transcriptPath)) {
    let fd: number | null = null;
    try {
      const st = fs.statSync(transcriptPath);
      fd = fs.openSync(transcriptPath, 'r');

      const headLen = Math.min(st.size, HEAD_BYTES);
      const headBuf = Buffer.allocUnsafe(headLen);
      fs.readSync(fd, headBuf, 0, headLen, 0);
      const headEntries = extractLinesFromTranscriptChunk(headBuf.toString('utf8'));
      const firstUsers = headEntries.filter((e) => e.type === 'USER_INPUT').slice(0, 2);
      for (const u of firstUsers) {
        collected.push(`User: ${u.text}`);
      }

      if (st.size > HEAD_BYTES) {
        const tailLen = Math.min(st.size - HEAD_BYTES, TAIL_BYTES);
        const tailPos = Math.max(HEAD_BYTES, st.size - tailLen);
        const tailBuf = Buffer.allocUnsafe(tailLen);
        fs.readSync(fd, tailBuf, 0, tailLen, tailPos);
        const tailEntries = extractLinesFromTranscriptChunk(tailBuf.toString('utf8'));
        const lastUser = [...tailEntries].reverse().find((e) => e.type === 'USER_INPUT');
        const lastModel = [...tailEntries].reverse().find((e) => e.type === 'PLANNER_RESPONSE');
        if (lastUser && !firstUsers.some((u) => u.text === lastUser.text)) {
          collected.push(`Latest User: ${lastUser.text}`);
        }
        if (lastModel) {
          collected.push(`Outcome: ${lastModel.text}`);
        }
      } else {
        const lastModel = [...headEntries].reverse().find((e) => e.type === 'PLANNER_RESPONSE');
        if (lastModel) collected.push(`Outcome: ${lastModel.text}`);
      }
    } catch {
      // ignore unreadable file
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }
    }
  }

  if (collected.length === 0 && fallbackSummary.trim()) {
    collected.push(`Summary: ${fallbackSummary.trim()}`);
  }

  const joined = collected.join(' | ');
  return joined.length > maxChars ? `${joined.slice(0, maxChars - 3)}...` : joined;
}
