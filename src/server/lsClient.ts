export interface LsCredentials {
  baseUrl: string;
  csrfToken: string;
}

export function resolveLsCredentials(env: NodeJS.ProcessEnv = process.env): LsCredentials | null {
  const rawAddr = (env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrfToken = (env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (!rawAddr || !csrfToken) return null;

  const authority = rawAddr.replace(/^http:\/\//i, '').replace(/\/+$/, '');
  if (!/^(?:localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})$/i.test(authority)) {
    return null;
  }
  return { baseUrl: `http://${authority}`, csrfToken };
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
  await callConversationService(
    'UpdateConversation',
    { conversationId, annotations },
    creds,
  );
  return true;
}
