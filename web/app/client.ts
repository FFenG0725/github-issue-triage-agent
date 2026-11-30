import type { AgentSettings, ChatContext, ChatResult, ChatStreamEvent } from '../../api/src/domain';

export type Configuration = {
  repos: string[]; demo: boolean; mode: 'rules' | 'model'; analysisReady: boolean;
  chatReady: boolean; login: string; connectionError: string;
  accountAvatarUrl?: string; repoOwnerAvatars?: Record<string, string>;
  requiresLogin?: boolean;
  oauthEnabled?: boolean;
  agentSettings?: AgentSettings;
};

export const message = (error: unknown) => error instanceof Error ? error.message : '操作失败，请重试。';
let accountLogin = '';
export function setApiAccount(login: string) { accountLogin = login; }

function request(path: string, repo?: string, data?: object, signal?: AbortSignal) {
  const headers: Record<string, string> = {};
  if (accountLogin && path !== 'repos') headers['X-Triage-Account'] = accountLogin;
  if (data) Object.assign(headers, { 'Content-Type': 'application/json', 'X-Triage-Client': 'workbench' });
  return fetch('/triage-api/' + path + (repo ? '?repo=' + encodeURIComponent(repo) : ''), {
    cache: 'no-store', headers, signal,
    ...(data ? { method: 'POST', body: JSON.stringify(data) } : {}),
  });
}

async function checkResponse(response: Response) {
  if (response.ok) return;
  const result = await response.json().catch(() => null);
  throw new Error(result?.message ?? '请求失败，请检查 API 是否已启动。');
}

export async function api<T>(path: string, repo?: string, data?: object): Promise<T> {
  const response = await request(path, repo, data);
  await checkResponse(response);
  const result = await response.json().catch(() => null);
  return result as T;
}


export async function streamChat(
  data: { conversationId: string; requestId: string; question: string; context?: ChatContext },
  onDelta: (text: string) => void,
  signal: AbortSignal,
): Promise<ChatResult> {
  const response = await request('chat/stream', undefined, data, signal);
  await checkResponse(response);
  const interrupted = '回复连接已中断，请重新发送。';
  if (!response.body) throw new Error(interrupted);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
        if (!line) continue;
        const event = JSON.parse(line) as ChatStreamEvent;
        if (event.type === 'delta') onDelta(event.text);
        if (event.type === 'done') return { messages: event.messages, truncated: event.truncated };
        if (event.type === 'error') throw new Error(event.message);
      }
    }
    throw new Error(interrupted);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
