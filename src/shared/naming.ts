import type {
  NamingPreset,
  OrbitConfig,
  OrbitConversation,
  OrbitProject,
  ProjectTransitionRule,
  TriageProposal,
  UiLang,
} from './types.js';

export const DEFAULT_TRANSITION_RULES: ProjectTransitionRule[] = [
  {
    id: 'rule-dev',
    targetProjectMatch: 'dev|build|active|开发|项目',
    prefixZh: '开发',
    prefixEn: 'Dev',
    stripSuffixes: ['方案评估', '可行性分析', '调研', '评估', 'Feasibility', 'Evaluation', 'Research'],
  },
  {
    id: 'rule-idea',
    targetProjectMatch: 'idea|incubat|lab|创意|孵化',
    prefixZh: '创意',
    prefixEn: 'Idea',
    stripSuffixes: [],
  },
];

export const DEFAULT_ORBIT_CONFIG: OrbitConfig = {
  lang: 'zh',
  namingPreset: 'zh_bracket',
  autoRewriteOnMove: true,
  transitionRules: DEFAULT_TRANSITION_RULES,
  defaultTagPalette: ['Dev', 'Idea', 'Bugfix', 'Docs', 'Automation', 'Setup', 'Research', 'Personal'],
  aiEngine: 'auto',
  aiApi: {
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
  },
};

const PREFIX_RE = /^(?:【([^】]+)】|\[([^\]]+)\])\s*(.*)$/;

const CAT_ZH_TO_EN: Record<string, string> = {
  开发: 'Dev',
  创意: 'Idea',
  '创意·投资': 'Idea·Finance',
  投资: 'Finance',
  定时: 'Cron',
  生活: 'Life',
  工具: 'Tools',
  整理: 'General',
  排障: 'Debug',
  文档: 'Docs',
};

const CAT_EN_TO_ZH: Record<string, string> = {
  Dev: '开发',
  Build: '开发',
  Idea: '创意',
  'Idea·Finance': '创意·投资',
  Finance: '投资',
  Cron: '定时',
  Automation: '定时',
  Life: '生活',
  Personal: '生活',
  Tools: '工具',
  Setup: '工具',
  General: '整理',
  Debug: '排障',
  Bugfix: '排障',
  Docs: '文档',
};

export function extractPrefixAndBody(title: string): { category: string | null; body: string } {
  const clean = String(title || '').trim();
  const match = PREFIX_RE.exec(clean);
  if (!match) return { category: null, body: clean };
  return {
    category: (match[1] || match[2] || '').trim() || null,
    body: (match[3] || '').trim(),
  };
}

export function formatTitleWithPreset(title: string, preset: NamingPreset): string {
  const { category, body } = extractPrefixAndBody(title);
  if (!category) return body || title;
  if (preset === 'none') return body || title;
  if (preset === 'en_bracket') {
    const enCat = CAT_ZH_TO_EN[category] || category;
    return `[${enCat}] ${body}`.trim();
  }
  const zhCat = CAT_EN_TO_ZH[category] || category;
  return `【${zhCat}】${body}`.trim();
}

export function rewriteTitleForTargetProject(
  title: string,
  targetProjectName: string,
  config: Pick<OrbitConfig, 'namingPreset' | 'autoRewriteOnMove' | 'transitionRules'>,
): string {
  if (!config.autoRewriteOnMove) return title;
  const { category, body } = extractPrefixAndBody(title);
  const pname = targetProjectName.trim();
  if (!pname) return title;

  for (const rule of config.transitionRules) {
    let re: RegExp;
    try {
      re = new RegExp(rule.targetProjectMatch, 'i');
    } catch {
      continue;
    }
    if (!re.test(pname)) continue;

    let nextBody = body;
    for (const suffix of rule.stripSuffixes || []) {
      if (suffix && nextBody.endsWith(suffix) && nextBody.length > suffix.length + 2) {
        nextBody = nextBody.slice(0, -suffix.length).trim();
      }
    }

    // Preserve sub-domain tag if present, e.g. 创意·投资 -> 开发·投资
    const subParts = category ? category.split('·').slice(1) : [];
    if (config.namingPreset === 'none') return nextBody;
    if (config.namingPreset === 'en_bracket') {
      const base = rule.prefixEn || 'Dev';
      const cat = subParts.length ? `${base}·${subParts.map((s) => CAT_ZH_TO_EN[s] || s).join('·')}` : base;
      return `[${cat}] ${nextBody}`.trim();
    }
    const base = rule.prefixZh || '开发';
    const cat = subParts.length ? `${base}·${subParts.map((s) => CAT_EN_TO_ZH[s] || s).join('·')}` : base;
    return `【${cat}】${nextBody}`.trim();
  }
  return title;
}

export function isConversationUntriaged(conv: Pick<OrbitConversation, 'title' | 'summary' | 'tags' | 'archived'>): boolean {
  if (conv.archived) return false;
  const { category } = extractPrefixAndBody(conv.title);
  const looksGenericOrUuid = /^[0-9a-f]{8}-[0-9a-f-]{12,}$/i.test(conv.title.trim()) || !conv.title.trim();
  const hasNoTags = conv.tags.length === 0;
  const hasNoSummary = !conv.summary.trim();
  return looksGenericOrUuid || hasNoTags || (hasNoSummary && !category);
}

interface KeywordRule {
  re: RegExp;
  catZh: string;
  catEn: string;
  tagZh: string;
  tagEn: string;
  projectMatch?: RegExp;
  suggestArchive?: boolean;
}

const LOCAL_KEYWORD_RULES: KeywordRule[] = [
  {
    re: /\/idea-validator|可行性|评估|调研|想法|是否值得|feasibility|validate|brainstorm|idea/i,
    catZh: '创意',
    catEn: 'Idea',
    tagZh: '想法评估',
    tagEn: 'Idea',
    projectMatch: /idea|incubat|lab|创意|孵化/i,
  },
  {
    re: /\bfix\b|bug|error|timeout|crash|exception|报错|修复|排查|卡顿/i,
    catZh: '开发',
    catEn: 'Dev',
    tagZh: 'Bugfix',
    tagEn: 'Bugfix',
    projectMatch: /dev|build|active|开发|项目/i,
  },
  {
    re: /\b(install|setup|config|mcp|plugin|brew|npm|pip|docker|git clone)\b|安装|配置|汉化|插件/i,
    catZh: '工具',
    catEn: 'Tools',
    tagZh: 'Setup',
    tagEn: 'Setup',
    suggestArchive: true,
  },
  {
    re: /\b(cron|schedule|daily|digest|monitor)\b|每日|定时|推送|日报|监控/i,
    catZh: '定时',
    catEn: 'Cron',
    tagZh: '自动化',
    tagEn: 'Automation',
  },
  {
    re: /\b(stock|trade|trading|quant|portfolio|backtest)\b|股票|A股|量化|通达信|挂单|持仓/i,
    catZh: '投资',
    catEn: 'Finance',
    tagZh: '投资',
    tagEn: 'Finance',
  },
  {
    re: /\b(react|typescript|python|api|oauth|database|sqlite|app|mvp|refactor|build)\b|开发|代码|小程序|工作台/i,
    catZh: '开发',
    catEn: 'Dev',
    tagZh: '开发',
    tagEn: 'Dev',
    projectMatch: /dev|build|active|开发|项目/i,
  },
  {
    re: /\b(plan|career|study|home|travel|bill)\b|规划|学习|装修|账单|顾问/i,
    catZh: '生活',
    catEn: 'Life',
    tagZh: '个人规划',
    tagEn: 'Personal',
  },
];

export function cleanSummarySnippet(raw: string): string {
  let s = String(raw || '').replace(/\s+/g, ' ').trim();
  s = s.replace(/^\/[a-z0-9_-]+\s*/i, '');
  s = s.replace(/^#+\s*/, '');
  if (s.length > 110) s = `${s.slice(0, 107).trim()}...`;
  return s;
}

export function analyzeConversationLocally(
  conv: OrbitConversation,
  projects: OrbitProject[],
  config: OrbitConfig,
): TriageProposal {
  const lang: UiLang = config.lang;
  const combined = `${conv.title} ${conv.summary}`.trim();
  const matched = LOCAL_KEYWORD_RULES.filter((r) => r.re.test(combined));
  const primary = matched[0];

  const { category: existingCat, body } = extractPrefixAndBody(conv.title);
  const cleanBody =
    body && !/^[0-9a-f]{8}-[0-9a-f-]{12,}$/i.test(body)
      ? body
      : cleanSummarySnippet(conv.summary).slice(0, 28) || 'Untitled Session';

  let cat = existingCat;
  if (!cat) {
    if (primary) {
      cat = lang === 'en' ? primary.catEn : primary.catZh;
      // Add finance sub-tag if both idea + finance match
      if (
        (primary.catEn === 'Idea' || primary.catZh === '创意') &&
        matched.some((m) => m.catEn === 'Finance')
      ) {
        cat = lang === 'en' ? 'Idea·Finance' : '创意·投资';
      }
    } else {
      cat = lang === 'en' ? 'General' : '整理';
    }
  }

  const rawTitle = config.namingPreset === 'none' ? cleanBody : `【${cat}】${cleanBody}`;
  const suggestedTitle = formatTitleWithPreset(rawTitle, config.namingPreset);

  const tagSet = new Set<string>(conv.tags);
  if (matched.length > 0) {
    for (const m of matched.slice(0, 3)) {
      tagSet.add(lang === 'en' ? m.tagEn : m.tagZh);
    }
  } else {
    tagSet.add(lang === 'en' ? 'General' : '待归类');
  }

  let suggestedProjectId: string | undefined;
  if (conv.projectId === 'outside-of-project') {
    for (const m of matched) {
      if (!m.projectMatch) continue;
      const target = projects.find((p) => !p.fixed && m.projectMatch!.test(p.name));
      if (target) {
        suggestedProjectId = target.id;
        break;
      }
    }
  }

  const suggestedSummary =
    cleanSummarySnippet(conv.summary) ||
    (lang === 'en'
      ? `Discussion focused on ${cleanBody}.`
      : `围绕「${cleanBody}」的对话记录。`);

  return {
    conversationId: conv.id,
    originalTitle: conv.title,
    suggestedTitle,
    suggestedSummary,
    suggestedTags: Array.from(tagSet).slice(0, 3),
    suggestedProjectId,
    suggestArchive: Boolean(primary?.suggestArchive && !conv.pinned),
    sourceEngine: 'local',
  };
}
