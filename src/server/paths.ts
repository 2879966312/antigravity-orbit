import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface GeminiPaths {
  geminiDir: string;
  antigravityDir: string;
  cliDir: string;
  projectsDir: string;
  annotationsDir: string;
  conversationsDir: string;
  summariesDb: string;
  cliSummariesDb: string;
  hubProto: string;
}

export function resolveGeminiPaths(customGeminiDir?: string): GeminiPaths {
  const geminiDir = customGeminiDir
    ? path.resolve(customGeminiDir)
    : path.join(os.homedir(), '.gemini');
  const antigravityDir = path.join(geminiDir, 'antigravity');
  const cliDir = path.join(geminiDir, 'antigravity-cli');
  return {
    geminiDir,
    antigravityDir,
    cliDir,
    projectsDir: path.join(geminiDir, 'config', 'projects'),
    annotationsDir: path.join(antigravityDir, 'annotations'),
    conversationsDir: path.join(antigravityDir, 'conversations'),
    summariesDb: path.join(antigravityDir, 'conversation_summaries.db'),
    cliSummariesDb: path.join(cliDir, 'conversation_summaries.db'),
    hubProto: path.join(antigravityDir, 'agyhub_summaries_proto.pb'),
  };
}

export function createRotatedBackup(filePath: string, keep = 3): string | null {
  if (!fs.existsSync(filePath)) return null;
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const bakPath = `${filePath}.bak-${stamp}`;
  fs.copyFileSync(filePath, bakPath);

  const dir = path.dirname(filePath);
  const prefix = `${path.basename(filePath)}.bak-`;
  const siblings = fs
    .readdirSync(dir)
    .filter((name) => name.startsWith(prefix))
    .map((name) => ({
      name,
      full: path.join(dir, name),
      mtime: fs.statSync(path.join(dir, name)).mtimeMs,
    }))
    .sort((a, b) => b.mtime - a.mtime);

  for (const old of siblings.slice(keep)) {
    try {
      fs.unlinkSync(old.full);
    } catch {
      // ignore cleanup failure
    }
  }
  return bakPath;
}

export function atomicWriteFile(filePath: string, content: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, filePath);
}
