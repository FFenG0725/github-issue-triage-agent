import { z } from 'zod';
import type { AgentProvider } from './provider-options';

export const DEMO = 'acme/notes';
export const demoLabels = ['bug', 'needs-info', 'enhancement', 'ui', 'search', 'crash'];
export const demoAssignees = ['mei', 'wangyi'];
export type ChatMessage = { role: 'user' | 'assistant'; content: string; sources?: Omit<KnowledgeChunk, 'text'>[] };
export type ChatResult = { messages: ChatMessage[]; truncated: boolean };
export type AgentModel = { id: string; name: string };
export type AgentSettings = { source: 'session' | 'environment' | 'none'; model: AgentModel | null; models: AgentModel[]; provider?: AgentProvider; baseURL?: string };
export type ChatStreamEvent = { type: 'delta'; text: string } | ({ type: 'done' } & ChatResult) | { type: 'error'; message: string };
export type ChatContext = { repo: string; number?: number };
export type KnowledgeChunk = { path: string; start: number; end: number; text: string; url: string };
export type KnowledgeStatus = { files: number; chunks: number; updatedAt: string };
export type ChatSummary = { id: string; title: string; updatedAt: string; context?: ChatContext };

export const draftSchema = z.object({
  labels: z.array(z.string().min(1).max(100)).max(50).transform(labels => [...new Set(labels)]),
  priority: z.enum(['', 'P1', 'P2', 'P3']),
  assignee: z.string().max(100),
  comment: z.string().trim().max(20000),
  duplicate: z.enum(['pending', 'confirmed', 'dismissed']),
});
export type Draft = z.infer<typeof draftSchema>;
export const emptyDraft: Draft = { labels: [], priority: '', assignee: '', comment: '', duplicate: 'pending' };

export interface Comment {
  id: number | string;
  author: string;
  body: string;
  time: string;
  url?: string;
}
export interface Source {
  number: number;
  title: string;
  body: string;
  state: string;
  author: string;
  updated: string;
  url: string;
  labels: string[];
  assignees: string[];
}
export interface Candidate {
  number: number;
  title: string;
  body: string;
  url: string;
  score: number;
}
export interface Suggestion extends Draft {
  reason: string;
  candidate: Candidate | null;
}
export interface Action {
  type: 'labels' | 'assignee' | 'comment';
  status: 'pending' | 'success' | 'failed';
  error?: string;
  url?: string;
}
export interface Issue {
  repo: string;
  number: number;
  source: Source;
  status: 'pending' | 'review' | 'done';
  draft: Draft | null;
  suggestion: Suggestion | null;
  analysis_error: string | null;
  revision: number;
  plan: { id: string; draft: Draft; actions: Action[] } | null;
  demo_comments: Comment[];
}

export function embedding(value: string) {
  const counts = Array<number>(384).fill(0);
  const tokens = value.toLowerCase().match(/[\p{Script=Han}]|[\p{L}\p{N}]+/gu) ?? [];
  for (const [i, token] of tokens.entries()) {
    for (const term of [token, token + '|' + (tokens[i + 1] ?? '')]) {
      let hash = 2166136261;
      for (const ch of term) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619);
      counts[(hash >>> 0) % counts.length]++;
    }
  }
  return counts;
}

const demoRows = [
  [128, '导出 PDF 时页面空白', '点击「导出 PDF」后，下载的文件只有空白页。Markdown 导出正常。\n\n复现步骤\n1. 打开一篇有内容的笔记\n2. 点击「导出 PDF」\n3. 打开下载的文件', 'lin', 'open'],
  [127, '添加深色模式', '夜间阅读时希望可以跟随系统主题。', 'zhangsan', 'open'],
  [126, '搜索结果顺序异常', '搜索同一个关键词时，结果每次刷新都不同。', 'wangyi', 'open'],
  [125, '支持导入 Markdown 文件', '希望批量导入已有的 Markdown 笔记。', 'chenhao', 'open'],
  [124, '同步后出现重复笔记', '网络恢复后点击同步，列表出现两份相同的笔记。', 'lihua', 'open'],
  [123, 'iOS 打开笔记偶发崩溃', '从历史记录打开长笔记时偶发崩溃。', 'sunhao', 'open'],
  [94, 'PDF 导出后内容为空', '点击导出 PDF 后下载的文件只有空白页。复现：打开笔记并导出 PDF。', 'mei', 'closed'],
] as const;

export const demoSources: Source[] = demoRows.map(([number, title, body, author, state], i) => ({
  number, title, body, author, state, updated: new Date(Date.now() - (i + 1) * 3600000).toISOString(),
  url: '', labels: [], assignees: [],
}));

export const initialComments: Comment[] = [
  { id: 1, author: 'lin', body: 'Chrome 版本已补充：141.0.7390.76，可以稳定复现。', time: new Date(Date.now() - 420000).toISOString() },
];
