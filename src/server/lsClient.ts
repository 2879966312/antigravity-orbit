import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface LsCredentials {
  baseUrl: string;
  csrfToken: string;
}

let cachedDaemonCreds: { creds: LsCredentials; checkedAt: number } | null = null;

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function discoverDaemonCredentials(geminiDir?: string): LsCredentials[] {
  const root = geminiDir ? path.resolve(geminiDir) : path.join(os.homedir(), '.gemini');
  const daemonDir = path.join(root, 'antigravity', 'daemon');
  if (!fs.existsSync(daemonDir)) return [];

  try {
    const files = fs
      .readdirSync(daemonDir)
      .filter((name) => name.startsWith('hub_') && name.endsWith('.json'))
      .map((name) => {
        const full = path.join(daemonDir, name);
        return { full, mtime: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 8);

    const out: LsCredentials[] = [];
    for (const f of files) {
      try {
        const parsed = JSON.parse(fs.readFileSync(f.full, 'utf8')) as {
          pid?: number;
          httpPort?: number;
          csrfToken?: string;
        };
        if (!parsed.pid || !parsed.httpPort || !parsed.csrfToken) continue;
        if (!isPidAlive(parsed.pid)) continue;
        out.push({
          baseUrl: `http://127.0.0.1:${parsed.httpPort}`,
          csrfToken: parsed.csrfToken,
        });
      } catch {
        // ignore invalid daemon file
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function resolveLsCredentials(
  env: NodeJS.ProcessEnv = process.env,
  geminiDir?: string,
): LsCredentials | null {
  const rawAddr = (env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrfToken = (env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (rawAddr && csrfToken) {
    const authority = rawAddr.replace(/^http:\/\//i, '').replace(/\/+$/, '');
    if (/^(?:localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})$/i.test(authority)) {
      return { baseUrl: `http://${authority}`, csrfToken };
    }
  }

  // Fallback: auto-discover running Language Server from ~/.gemini/antigravity/daemon/hub_*.json
  const now = Date.now();
  if (cachedDaemonCreds && now - cachedDaemonCreds.checkedAt < 15_000) {
    return cachedDaemonCreds.creds;
  }
  const candidates = discoverDaemonCredentials(geminiDir);
  if (candidates.length > 0) {
    cachedDaemonCreds = { creds: candidates[0], checkedAt: now };
    return candidates[0];
  }
  cachedDaemonCreds = null;
  return null;
}

export async function resolveVerifiedLsCredentials(
  env: NodeJS.ProcessEnv = process.env,
  geminiDir?: string,
): Promise<LsCredentials | null> {
  const direct = resolveLsCredentials(env, geminiDir);
  if (direct) {
    try {
      await callConversationService('ListConversations', { pageSize: 1 }, direct);
      return direct;
    } catch {
      cachedDaemonCreds = null;
    }
  }

  for (const cand of discoverDaemonCredentials(geminiDir)) {
    try {
      await callConversationService('ListConversations', { pageSize: 1 }, cand);
      cachedDaemonCreds = { creds: cand, checkedAt: Date.now() };
      return cand;
    } catch {
      // try next live hub
    }
  }
  return null;
}

export async function callConversationService<T = unknown>(
  method: string,
  body: Record<string, unknown>,
  creds: LsCredentials | null = resolveLsCredentials(),
): Promise<T> {
  if (!creds) {
    throw new Error('Language Server credentials unavailable in current MCP environment.');
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(`${creds.baseUrl}/product.v1.ConversationService/${method}`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': creds.csrfToken,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`ConversationService.${method} HTTP ${res.status}: ${txt.slice(0, 200)}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function updateConversationLive(
  conversationId: string,
  annotations: {
    title?: string;
    tags?: string[];
    pinned?: boolean;
    archived?: boolean;
  },
  creds: LsCredentials | null = resolveLsCredentials(),
): Promise<boolean> {
  if (!creds) return false;
  await callConversationService('UpdateConversation', { conversationId, annotations }, creds);
  return true;
}

export async function createConversation(
  opts: {
    title?: string;
    model?: string;
    tags?: string[];
    prompt: string;
  },
  creds: LsCredentials | null = resolveLsCredentials(),
): Promise<{ id: string }> {
  if (!creds) {
    throw new Error('Language Server credentials unavailable.');
  }
  const body: Record<string, unknown> = {
    model: opts.model || 'flash',
    prompt: [{ text: opts.prompt }],
  };
  if (opts.title) body.title = opts.title;
  if (opts.tags?.length) body.tags = opts.tags;
  const res = await callConversationService<{ id?: string; conversation?: { id?: string } }>(
    'CreateConversation',
    body,
    creds,
  );
  const id = res.id || res.conversation?.id;
  if (!id) {
    throw new Error('CreateConversation returned no conversation ID.');
  }
  return { id };
}

export async function getConversationState(
  conversationId: string,
  creds: LsCredentials | null = resolveLsCredentials(),
): Promise<{ runState: string }> {
  if (!creds) {
    throw new Error('Language Server credentials unavailable.');
  }
  const res = await callConversationService<{
    state?: { runState?: string };
    conversation?: { state?: { runState?: string } };
  }>('GetConversation', { conversationId }, creds);
  return {
    runState: res.state?.runState || res.conversation?.state?.runState || 'RUN_STATE_IDLE',
  };
}
