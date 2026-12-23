import { describe, expect, it } from 'vitest';
import {
  analyzeConversationLocally,
  DEFAULT_ORBIT_CONFIG,
  formatTitleWithPreset,
  rewriteTitleForTargetProject,
} from '../src/shared/naming.js';
import type { OrbitConversation, OrbitProject } from '../src/shared/types.js';

describe('universal naming & triage rules', () => {
  it('switches cleanly between zh_bracket, en_bracket, and none without duplicate prefixes', () => {
    expect(formatTitleWithPreset('【创意】AI 工作台方案', 'en_bracket')).toBe('[Idea] AI 工作台方案');
    expect(formatTitleWithPreset('[Dev] Auth Refactor', 'zh_bracket')).toBe('【开发】Auth Refactor');
    expect(formatTitleWithPreset('[Dev] Auth Refactor', 'none')).toBe('Auth Refactor');
    expect(formatTitleWithPreset('【开发】拼豆项目', 'zh_bracket')).toBe('【开发】拼豆项目');
  });

  it('rewrites prefix and strips evaluation suffixes when moving to a dev project', () => {
    const outZh = rewriteTitleForTargetProject(
      '【创意·投资】智能选股雷达方案评估',
      '开发项目',
      DEFAULT_ORBIT_CONFIG,
    );
    expect(outZh).toBe('【开发·投资】智能选股雷达');

    const outEn = rewriteTitleForTargetProject(
      '[Idea] Local Proxy Evaluation',
      'Active Dev',
      { ...DEFAULT_ORBIT_CONFIG, namingPreset: 'en_bracket' },
    );
    expect(outEn).toBe('[Dev] Local Proxy');
  });

  it('generates offline summary, tags, and project suggestion for untriaged chats', () => {
    const projects: OrbitProject[] = [
      { id: 'outside-of-project', name: 'Outside of Project', folderUris: [], fixed: true, conversationCount: 1 },
      { id: 'p-idea', name: 'Idea Lab', folderUris: [], conversationCount: 0 },
      { id: 'p-dev', name: 'Dev Workspace', folderUris: [], conversationCount: 0 },
    ];
    const conv: OrbitConversation = {
      id: '11111111-1111-1111-1111-111111111111',
      title: 'Fix oauth callback timeout in fastify',
      summary: 'Debugged callback timeout and added retry timeout handling',
      projectId: 'outside-of-project',
      tags: [],
      pinned: false,
      archived: false,
      lastModifiedTime: '2026-12-23T00:00:00Z',
      stepCount: 8,
      source: 'antigravity',
      needsTriage: true,
    };
    const prop = analyzeConversationLocally(conv, projects, {
      ...DEFAULT_ORBIT_CONFIG,
      lang: 'en',
      namingPreset: 'en_bracket',
    });
    expect(prop.suggestedTitle).toBe('[Dev] Fix oauth callback timeout in fastify');
    expect(prop.suggestedTags).toContain('Bugfix');
    expect(prop.suggestedProjectId).toBe('p-dev');
    expect(prop.suggestArchive).toBe(false);
  });
});
