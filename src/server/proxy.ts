import { spawnSync } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';

let cachedProxy: { val: string | null; at: number } | null = null;

export function normalizeProxyUrl(raw: string): string | null {
  let s = raw.trim();
  if (!s) return null;
  if (s.includes('=')) {
    const parts = s.split(';').map((p) => p.trim());
    const httpsEntry = parts.find((p) => p.toLowerCase().startsWith('https='));
    const httpEntry = parts.find((p) => p.toLowerCase().startsWith('http='));
    const picked = httpsEntry || httpEntry || parts[0] || '';
    s = picked.includes('=') ? picked.slice(picked.indexOf('=') + 1).trim() : picked;
  }
  if (!s) return null;
  if (!/^[a-z]+:\/\//i.test(s)) s = `http://${s}`;
  return s;
}

export function detectSystemProxyUrl(): string | null {
  const envProxy =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.ALL_PROXY ||
    process.env.all_proxy;
  if (envProxy?.trim()) return normalizeProxyUrl(envProxy);

  const now = Date.now();
  if (cachedProxy && now - cachedProxy.at < 30_000) return cachedProxy.val;

  let detected: string | null = null;
  if (process.platform === 'win32') {
    try {
      const regKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
      const enRes = spawnSync('reg.exe', ['query', regKey, '/v', 'ProxyEnable'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 1500,
      });
      const enabled = /ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(enRes.stdout || '');
      if (enabled) {
        const srvRes = spawnSync('reg.exe', ['query', regKey, '/v', 'ProxyServer'], {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 1500,
        });
        const match = /ProxyServer\s+REG_SZ\s+(.+)/i.exec(srvRes.stdout || '');
        if (match?.[1]) detected = normalizeProxyUrl(match[1]);
      }
    } catch {
      // ignore registry query error
    }
  }

  cachedProxy = { val: detected, at: now };
  return detected;
}

export function fetchBufferWithProxy(
  urlStr: string,
  opts: { headers?: Record<string, string>; timeoutMs?: number; maxBytes?: number; maxRedirects?: number } = {},
): Promise<{ status: number; body: Buffer }> {
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const maxBytes = opts.maxBytes ?? 20 * 1024 * 1024;
  const maxRedirects = opts.maxRedirects ?? 5;

  const requestOnce = (currentUrl: string, redirectsLeft: number): Promise<{ status: number; body: Buffer }> =>
    new Promise((resolve, reject) => {
      const target = new URL(currentUrl);
      const reqHeaders: Record<string, string> = {
        'User-Agent': 'antigravity-orbit',
        ...(opts.headers || {}),
      };

      const proxyUrl = detectSystemProxyUrl();
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`));
        }
      }, timeoutMs);

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };

      const handleResponse = (resp: http.IncomingMessage) => {
        const status = resp.statusCode || 0;
        const loc = resp.headers.location;
        if (status >= 300 && status < 400 && loc && redirectsLeft > 0) {
          resp.resume();
          const nextUrl = new URL(loc, currentUrl).toString();
          finish(() => {
            requestOnce(nextUrl, redirectsLeft - 1).then(resolve, reject);
          });
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        resp.on('data', (chunk: Buffer | string) => {
          const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
          total += buf.length;
          if (total > maxBytes) {
            resp.destroy();
            finish(() => reject(new Error(`Response exceeded ${maxBytes} bytes limit`)));
            return;
          }
          chunks.push(buf);
        });
        resp.on('end', () => finish(() => resolve({ status, body: Buffer.concat(chunks) })));
        resp.on('error', (err) => finish(() => reject(err)));
      };

      if (!proxyUrl || target.protocol !== 'https:') {
        const mod = target.protocol === 'https:' ? https : http;
        const req = mod.request(currentUrl, { method: 'GET', headers: reqHeaders }, handleResponse);
        req.on('error', (err) => finish(() => reject(err)));
        req.end();
        return;
      }

      const proxy = new URL(proxyUrl);
      const proxyPort = Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80);
      const targetPort = Number(target.port) || 443;
      const connectReq = http.request({
        host: proxy.hostname,
        port: proxyPort,
        method: 'CONNECT',
        path: `${target.hostname}:${targetPort}`,
      });
      connectReq.on('error', (err) => finish(() => reject(err)));
      connectReq.on('connect', (res, socket) => {
        if (res.statusCode !== 200) {
          socket.destroy();
          finish(() => reject(new Error(`Proxy CONNECT failed with HTTP ${res.statusCode}`)));
          return;
        }
        const tlsSock = tls.connect({ socket, servername: target.hostname });
        const req = https.request(
          currentUrl,
          {
            method: 'GET',
            headers: reqHeaders,
            agent: false,
            createConnection: () => tlsSock,
          },
          handleResponse,
        );
        req.on('error', (err) => finish(() => reject(err)));
        req.end();
      });
      connectReq.end();
    });

  return requestOnce(urlStr, maxRedirects);
}
