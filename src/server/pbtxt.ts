import fs from 'node:fs';
import { atomicWriteFile } from './paths.js';

export interface ParsedPbtxtAnnotations {
  title: string;
  tags: string[];
  pinned: boolean;
  archived: boolean;
}

function unescapePbtxtString(raw: string): string {
  return raw
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t');
}

function escapePbtxtString(val: string): string {
  return val
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t');
}

function extractStringFields(content: string, key: string): string[] {
  const results: string[] = [];
  const re = new RegExp(`(?:^|\\s)${key}\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    results.push(unescapePbtxtString(m[1]));
  }
  return results;
}

export function parsePbtxt(content: string): ParsedPbtxtAnnotations {
  const titles = extractStringFields(content, 'title');
  const tags = extractStringFields(content, 'tags');
  const pinned = /(?:^|\s)pinned\s*:\s*true(?:\s|$)/.test(content);
  const archived = /(?:^|\s)archived\s*:\s*true(?:\s|$)/.test(content);
  return {
    title: titles[0] || '',
    tags,
    pinned,
    archived,
  };
}

function stripTopField(content: string, key: string, kind: 'string' | 'bool'): string {
  if (kind === 'string') {
    const re = new RegExp(`(?:^|\\s)${key}\\s*:\\s*"(?:[^"\\\\]|\\\\.)*"`, 'g');
    return content.replace(re, '');
  }
  const re = new RegExp(`(?:^|\\s)${key}\\s*:\\s*(?:true|false)`, 'g');
  return content.replace(re, '');
}

export function updatePbtxtContent(
  existing: string,
  patch: Partial<ParsedPbtxtAnnotations>,
): string {
  let base = existing || '';
  const parts: string[] = [];

  if (patch.title !== undefined) {
    base = stripTopField(base, 'title', 'string');
    if (patch.title) {
      parts.push(`title:"${escapePbtxtString(patch.title)}"`);
    }
  }
  if (patch.tags !== undefined) {
    base = stripTopField(base, 'tags', 'string');
    for (const tag of patch.tags) {
      if (tag.trim()) {
        parts.push(`tags:"${escapePbtxtString(tag.trim())}"`);
      }
    }
  }
  if (patch.pinned !== undefined) {
    base = stripTopField(base, 'pinned', 'bool');
    if (patch.pinned) parts.push('pinned:true');
  }
  if (patch.archived !== undefined) {
    base = stripTopField(base, 'archived', 'bool');
    if (patch.archived) parts.push('archived:true');
  }

  const remainder = base.replace(/\s+/g, ' ').trim();
  const combined = [...parts, remainder].filter(Boolean).join(' ').trim();
  return combined ? `${combined}\n` : '';
}

export function readPbtxtFile(filePath: string): ParsedPbtxtAnnotations {
  if (!fs.existsSync(filePath)) {
    return { title: '', tags: [], pinned: false, archived: false };
  }
  return parsePbtxt(fs.readFileSync(filePath, 'utf8'));
}

export function writePbtxtPatch(filePath: string, patch: Partial<ParsedPbtxtAnnotations>): void {
  const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  const next = updatePbtxtContent(existing, patch);
  atomicWriteFile(filePath, next);
}
