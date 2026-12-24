export type NamingPreset = 'zh_bracket' | 'en_bracket' | 'none';
export type UiLang = 'zh' | 'en';
export type AiEngineId = 'auto' | 'api' | 'codex' | 'claude' | 'agent' | 'local';
export type AiApiProtocol = 'openai' | 'gemini' | 'anthropic';

export interface AiApiConfig {
  protocol: AiApiProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface AiCapabilityStatus {
  preferredEngine: AiEngineId;
  hasApiConfig: boolean;
  hasCodexCli: boolean;
  codexPath?: string;
  hasClaudeCli: boolean;
  claudePath?: string;
  envDetectedLabel?: string;
}

export interface ProjectTransitionRule {
  id: string;
  targetProjectMatch: string;
  prefixZh: string;
  prefixEn: string;
  stripSuffixes?: string[];
}

export interface OrbitConfig {
  lang: UiLang;
  namingPreset: NamingPreset;
  autoRewriteOnMove: boolean;
  transitionRules: ProjectTransitionRule[];
  defaultTagPalette: string[];
  aiEngine: AiEngineId;
  aiApi: AiApiConfig;
}

export interface OrbitProject {
  id: string;
  name: string;
  folderUris: string[];
  fixed?: boolean;
  conversationCount: number;
}

export interface OrbitConversation {
  id: string;
  title: string;
  summary: string;
  projectId: string;
  tags: string[];
  pinned: boolean;
  archived: boolean;
  lastModifiedTime: string;
  stepCount: number;
  source: 'antigravity' | 'antigravity-cli';
  needsTriage: boolean;
}

export interface TriageProposal {
  conversationId: string;
  originalTitle: string;
  suggestedTitle: string;
  suggestedSummary: string;
  suggestedTags: string[];
  suggestedProjectId?: string;
  suggestArchive: boolean;
  sourceEngine: 'api' | 'codex' | 'claude' | 'agent' | 'local';
  transcriptPreview?: string;
}

export type PendingOp =
  | {
      id: string;
      kind: 'create_project';
      tempProjectId: string;
      name: string;
      folderPath?: string;
      createdAt: string;
    }
  | {
      id: string;
      kind: 'rename_project';
      projectId: string;
      oldName: string;
      newName: string;
      createdAt: string;
    }
  | {
      id: string;
      kind: 'move_conversation';
      conversationId: string;
      conversationTitle: string;
      fromProjectId: string;
      targetProjectId: string;
      newTitle?: string;
      newTags?: string[];
      createdAt: string;
    }
  | {
      id: string;
      kind: 'update_annotation';
      conversationId: string;
      title?: string;
      summary?: string;
      tags?: string[];
      pinned?: boolean;
      archived?: boolean;
      createdAt: string;
    };

export interface UndoBatch {
  batchId: string;
  timestamp: string;
  appliedCount: number;
  ops: Array<{
    kind: string;
    projectId?: string;
    oldName?: string;
    conversationId?: string;
    fromProjectId?: string;
    oldTitle?: string;
    oldTags?: string[];
    oldPinned?: boolean;
    oldArchived?: boolean;
  }>;
}

export interface TriageSuggestedMove {
  conversationId: string;
  suggestedProjectId: string;
  suggestedTitle: string;
  suggestedSummary: string;
  suggestedTags: string[];
}

export interface TriageJobState {
  jobId: string;
  running: boolean;
  cancelRequested: boolean;
  mode: 'ai' | 'local';
  engineLabel: string;
  total: number;
  completed: number;
  queuedIds: string[];
  activeIds: string[];
  doneIds: string[];
  failed: Record<string, string>;
  suggestedMoves: TriageSuggestedMove[];
  lastError: string | null;
  updatedAt: number;
}

export interface OrbitSnapshot {
  config: OrbitConfig;
  lsConnected: boolean;
  lsAddress: string | null;
  aiStatus: AiCapabilityStatus;
  projects: OrbitProject[];
  conversations: OrbitConversation[];
  pendingOps: PendingOp[];
  watcherActive: boolean;
  lastAppliedBatch?: { batchId: string; timestamp: string; appliedCount: number } | null;
  undoAvailable: boolean;
}
