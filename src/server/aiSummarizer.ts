import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeConversationLocally, formatTitleWithPreset } from '../shared/naming.js';
import type {
  AiCapabilityStatus,
  AiEngineId,
  OrbitConfig,
  OrbitConversation,
  OrbitProject,
  TriageProposal,
} from '../shared/types.js';
import type { GeminiPaths } from './paths.js';
import { extractBoundedTranscriptSnippet } from './transcriptReader.js';

interface DetectedCli {
  codexPath?: string;
  claudePath?: string;
}

let cachedCli: { val: DetectedCli; at: number } | null = null;

function findExecutable(names: string[], extraPaths: string[]): string | undefined {
  for (const p of extraPaths) {
    if (p && fs.existsSync(p)) return p;
  }
  const finder = process.platform === 'win32' ? 'where.exe' : 'which';
  for (const name of names) {
    try {
      const res = spawnSync(finder, [name], { encoding: 'utf8', windowsHide: true, timeout: 2000 });
      if (res.status === 0 && res.stdout) {
        const first = res.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
        if (first && fs.existsSync(first)) return first;
      }
    } catch {
      // ignore
    }
  }
  return undefined;
}

export function detectLocalClis(): DetectedCli {
  const now = Date.now();
  if (cachedCli && now - cachedCli.at < 60_000) return cachedCli.val;

  const localApp = process.env.LOCALAPPDATA || '';
  const codexExtra = process.platform === 'win32'
    ? [path.join(localApp, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe')]
    : ['/usr/local/bin/codex', '/opt/homebrew/bin/codex'];
  const claudeExtra = process.platform === 'win32'
    ? [path.join(process.env.USERPROFILE || '', '.local', 'bin', 'claude.exe')]
    : ['/usr/local/bin/claude', '/opt/homebrew/bin/claude'];

  const val: DetectedCli = {
    codexPath: findExecutable(['codex'], codexExtra),
    claudePath: findExecutable(['claude'], claudeExtra),
  };
  cachedCli = { val, at: now };
  return val;
}

export function resolveEffectiveApiConfig(config: OrbitConfig): {
  protocol: 'openai' | 'gemini' | 'anthropic';
  baseUrl: string;
  apiKey: string;
  model: string;
  sourceLabel?: string;
} | null {
  if (config.aiApi.apiKey.trim()) {
    return {
      protocol: config.aiApi.protocol,
      baseUrl: config.aiApi.baseUrl.trim(),
      apiKey: config.aiApi.apiKey.trim(),
      model: config.aiApi.model.trim(),
      sourceLabel: `Orbit (${config.aiApi.model.trim()})`,
    };
  }
  if (process.env.OPENAI_API_KEY) {
    return {
      protocol: 'openai',
      baseUrl: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
      apiKey: process.env.OPENAI_API_KEY,
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
      sourceLabel: 'ENV OPENAI_API_KEY',
    };
  }
  if (process.env.DEEPSEEK_API_KEY) {
    return {
      protocol: 'openai',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: process.env.DEEPSEEK_API_KEY,
      model: 'deepseek-chat',
      sourceLabel: 'ENV DEEPSEEK_API_KEY',
    };
  }
  if (process.env.GEMINI_API_KEY) {
    return {
      protocol: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: process.env.GEMINI_API_KEY,
      model: 'gemini-2.5-flash',
      sourceLabel: 'ENV GEMINI_API_KEY',
    };
  }
  if (process.env.ANTHROPIC_API_KEY) {
    return {
      protocol: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: process.env.ANTHROPIC_API_KEY,
      model: 'claude-3-5-haiku-latest',
      sourceLabel: 'ENV ANTHROPIC_API_KEY',
    };
  }
  return null;
}

export function getAiCapabilityStatus(config: OrbitConfig): AiCapabilityStatus {
  const clis = detectLocalClis();
  const api = resolveEffectiveApiConfig(config);

  let preferredEngine: AiEngineId = config.aiEngine;
  if (preferredEngine === 'auto') {
    if (api) preferredEngine = 'api';
    else if (clis.codexPath) preferredEngine = 'codex';
    else if (clis.claudePath) preferredEngine = 'claude';
    else preferredEngine = 'local';
  }

  return {
    preferredEngine,
    hasApiConfig: Boolean(api),
    hasCodexCli: Boolean(clis.codexPath),
    codexPath: clis.codexPath,
    hasClaudeCli: Boolean(clis.claudePath),
    claudePath: clis.claudePath,
    envDetectedLabel: api?.sourceLabel,
  };
}

function buildSummarizationPrompt(
  items: Array<{ conv: OrbitConversation; excerpt: string }>,
  projects: OrbitProject[],
  config: OrbitConfig,
): string {
  const langLabel = config.lang === 'en' ? 'English' : 'Simplified Chinese (简体中文)';
  const prefixRule =
    config.namingPreset === 'none'
      ? 'Do NOT include any bracket prefix; keep titles clean.'
      : config.namingPreset === 'en_bracket'
        ? 'Use English bracket prefix format `[Category] Concise Title` (e.g. [Dev], [Idea], [Bugfix], [Tools], [Finance], [Life], [Cron]).'
        : 'Use Chinese bracket prefix format `【分类】清晰中文任务名` (e.g. 【开发】【创意】【创意·投资】【投资】【工具】【生活】【定时】).';

  const projectLines = projects
    .map((p) => `- ${p.id}: ${p.name}`)
    .join('\n');

  const convBlocks = items
    .map(
      ({ conv, excerpt }, idx) =>
        `[${idx + 1}] id=${conv.id}\ncurrentTitle=${conv.title}\ncurrentProject=${conv.projectId}\nexcerpt=${excerpt || '(empty)'}`,
    )
    .join('\n\n');

  return `You are organizing a user's AI coding/research conversations.
Read each conversation's excerpt below and return ONLY a valid JSON array (no markdown fences, no commentary).

Language for titles, summaries, and tags: ${langLabel}.
Title format rule: ${prefixRule}
Summary rule: Write 1 concise sentence (<= 45 chars/words) summarizing the core task AND conclusion/status.
Tags rule: 2 to 3 short, specific tags per conversation.
Project rule: Pick the best projectId from the list below (keep currentProject if none fits better).
Archive rule: Set archive=true ONLY for completed one-off tool installs, quick lookups, or test chats; keep false for active dev/ideas/plans.

Available projects:
${projectLines}

Output JSON schema:
[{"id":"<uuid>","title":"<new title>","summary":"<1-sentence summary>","tags":["tag1","tag2"],"projectId":"<projectId>","archive":false}]

Conversations to summarize:
${convBlocks}`;
}

function extractJsonArrayFromText(raw: string): Array<Record<string, unknown>> {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  const start = cleaned.indexOf('[');
  const end = cleaned.lastIndexOf(']');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('Model did not return a JSON array.');
  }
  const parsed = JSON.parse(cleaned.slice(start, end + 1));
  if (!Array.isArray(parsed)) throw new Error('Parsed JSON is not an array.');
  return parsed as Array<Record<string, unknown>>;
}

async function callDirectApi(
  api: NonNullable<ReturnType<typeof resolveEffectiveApiConfig>>,
  prompt: string,
): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 45_000);
  try {
    const base = api.baseUrl.replace(/\/+$/, '');
    if (api.protocol === 'gemini') {
      const url = `${base}/models/${encodeURIComponent(api.model)}:generateContent?key=${encodeURIComponent(api.apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.2 },
        }),
      });
      if (!res.ok) throw new Error(`Gemini HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
    }

    if (api.protocol === 'anthropic') {
      const url = base.endsWith('/messages') ? base : `${base}/messages`;
      const res = await fetch(url, {
        method: 'POST',
        signal: ctrl.signal,
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': api.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: api.model,
          max_tokens: 1500,
          temperature: 0.2,
          messages: [{ role: 'user', content: prompt }],
        }),
      });
      if (!res.ok) throw new Error(`Anthropic HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const data = (await res.json()) as { content?: Array<{ text?: string }> };
      return data.content?.map((c) => c.text || '').join('') || '';
    }

    // OpenAI-compatible
    const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
    const res = await fetch(url, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${api.apiKey}`,
      },
      body: JSON.stringify({
        model: api.model,
        temperature: 0.2,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!res.ok) throw new Error(`OpenAI API HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return data.choices?.[0]?.message?.content || '';
  } finally {
    clearTimeout(timer);
  }
}

function runCodexCliPrompt(codexPath: string, prompt: string, timeoutMs = 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const outFile = path.join(os.tmpdir(), `orbit-codex-${process.pid}-${Date.now()}.txt`);
    const args = [
      'exec',
      '--ephemeral',
      '--skip-git-repo-check',
      '--sandbox',
      'read-only',
      '-c',
      'model_reasoning_effort="low"',
      '-o',
      outFile,
      '-',
    ];
    const cleanEnv = { ...process.env };
    delete cleanEnv.ELECTRON_RUN_AS_NODE;

    const child = spawn(codexPath, args, {
      cwd: os.tmpdir(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: cleanEnv,
    });

    let stderr = '';
    let stdout = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        // ignore
      }
      reject(new Error(`Codex CLI timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);

    child.stdout.on('data', (d) => {
      if (stdout.length < 16_384) stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      if (stderr.length < 16_384) stderr += d.toString('utf8');
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (fs.existsSync(outFile)) {
          const text = fs.readFileSync(outFile, 'utf8');
          try {
            fs.unlinkSync(outFile);
          } catch {
            // ignore
          }
          if (text.trim()) {
            resolve(text);
            return;
          }
        }
      } catch {
        // fallback to stdout
      }
      if (code === 0 && stdout.trim()) {
        resolve(stdout);
      } else {
        reject(new Error(`Codex CLI exit ${code}: ${stderr.slice(0, 240) || stdout.slice(0, 240)}`));
      }
    });

    child.stdin.write(prompt);
    child.stdin.end();
  });
}

function runClaudeCliPrompt(claudePath: string, prompt: string, timeoutMs = 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const cleanEnv = { ...process.env };
    delete cleanEnv.ELECTRON_RUN_AS_NODE;
    const child = spawn(claudePath, ['-p', '--output-format', 'text'], {
      cwd: os.tmpdir(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: cleanEnv,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        // ignore
      }
      reject(new Error(`Claude CLI timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);

    child.stdout.on('data', (d) => {
      if (stdout.length < 32_768) stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      if (stderr.length < 16_384) stderr += d.toString('utf8');
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0 && stdout.trim()) resolve(stdout);
      else reject(new Error(`Claude CLI exit ${code}: ${stderr.slice(0, 240)}`));
    });
    child.stdin.write(prompt);
    child.stdin.end();
  });
}

export async function summarizeConversationsWithAi(params: {
  paths: Pick<GeminiPaths, 'antigravityDir'>;
  conversations: OrbitConversation[];
  projects: OrbitProject[];
  config: OrbitConfig;
  engineOverride?: AiEngineId;
}): Promise<{ engineUsed: 'api' | 'codex' | 'claude'; proposals: TriageProposal[] }> {
  const { paths, conversations, projects, config, engineOverride } = params;
  // Strictly cap batch size to 6 conversations per call to protect memory & latency
  const batch = conversations.slice(0, 6);
  if (batch.length === 0) {
    return { engineUsed: 'api', proposals: [] };
  }

  const items = batch.map((conv) => ({
    conv,
    excerpt: extractBoundedTranscriptSnippet(paths, conv.id, conv.summary, 850),
  }));
  const prompt = buildSummarizationPrompt(items, projects, config);

  const status = getAiCapabilityStatus(config);
  const chosen =
    engineOverride && engineOverride !== 'auto' ? engineOverride : status.preferredEngine;

  let rawText = '';
  let engineUsed: 'api' | 'codex' | 'claude';

  if (chosen === 'api') {
    const api = resolveEffectiveApiConfig(config);
    if (!api) throw new Error('No Direct API key configured in Orbit Settings or environment.');
    rawText = await callDirectApi(api, prompt);
    engineUsed = 'api';
  } else if (chosen === 'codex') {
    if (!status.codexPath) throw new Error('Codex CLI was not found on this machine.');
    rawText = await runCodexCliPrompt(status.codexPath, prompt);
    engineUsed = 'codex';
  } else if (chosen === 'claude') {
    if (!status.claudePath) throw new Error('Claude CLI was not found on this machine.');
    rawText = await runClaudeCliPrompt(status.claudePath, prompt);
    engineUsed = 'claude';
  } else {
    throw new Error('No AI engine available. Configure an API key in Orbit Settings or install Codex/Claude CLI.');
  }

  const parsed = extractJsonArrayFromText(rawText);
  const validProjectIds = new Set(projects.map((p) => p.id));
  const byId = new Map(parsed.map((item) => [String(item.id || ''), item]));

  const proposals: TriageProposal[] = items.map(({ conv, excerpt }) => {
    const row = byId.get(conv.id);
    const localFallback = analyzeConversationLocally(conv, projects, config);
    const rawTitle = typeof row?.title === 'string' && row.title.trim() ? row.title.trim() : localFallback.suggestedTitle;
    const suggestedTitle = formatTitleWithPreset(rawTitle, config.namingPreset);
    const suggestedSummary =
      typeof row?.summary === 'string' && row.summary.trim()
        ? row.summary.trim()
        : (excerpt.slice(0, 90) || localFallback.suggestedSummary);
    const aiTags = Array.isArray(row?.tags)
      ? row!.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 3)
      : [];
    const suggestedTags = aiTags.length > 0
      ? aiTags
      : (localFallback.suggestedTags.length > 0 ? localFallback.suggestedTags : [config.lang === 'en' ? 'General' : '整理']);
    const candidateProj = typeof row?.projectId === 'string' ? row.projectId : undefined;
    const suggestedProjectId =
      candidateProj && validProjectIds.has(candidateProj) && candidateProj !== conv.projectId
        ? candidateProj
        : localFallback.suggestedProjectId;

    return {
      conversationId: conv.id,
      originalTitle: conv.title,
      suggestedTitle,
      suggestedSummary,
      suggestedTags,
      suggestedProjectId,
      suggestArchive: Boolean(row?.archive && !conv.pinned),
      sourceEngine: engineUsed,
      transcriptPreview: excerpt.slice(0, 160),
    };
  });

  return { engineUsed, proposals };
}

export async function testAiEngineConnection(config: OrbitConfig): Promise<{ ok: boolean; message: string }> {
  const status = getAiCapabilityStatus(config);
  const target = config.aiEngine === 'auto' ? status.preferredEngine : config.aiEngine;
  try {
    if (target === 'api') {
      const api = resolveEffectiveApiConfig(config);
      if (!api) return { ok: false, message: 'Missing API key or endpoint configuration.' };
      const out = await callDirectApi(api, 'Reply with exactly: OK');
      return { ok: true, message: `Direct API (${api.model}) connected: ${out.trim().slice(0, 40)}` };
    }
    if (target === 'codex') {
      if (!status.codexPath) return { ok: false, message: 'Codex CLI not found.' };
      const out = await runCodexCliPrompt(status.codexPath, 'Reply with exactly: OK', 30_000);
      return { ok: true, message: `Codex CLI connected: ${out.trim().slice(0, 40)}` };
    }
    if (target === 'claude') {
      if (!status.claudePath) return { ok: false, message: 'Claude CLI not found.' };
      const out = await runClaudeCliPrompt(status.claudePath, 'Reply with exactly: OK', 30_000);
      return { ok: true, message: `Claude CLI connected: ${out.trim().slice(0, 40)}` };
    }
    return { ok: false, message: 'No AI engine selected or detected.' };
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}
