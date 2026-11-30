'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, ArrowUpRight, Bot, ChevronDown, CircleDot, ClipboardCopy, FileText, GitPullRequest, History, Plus, UserRound } from 'lucide-react';
import type { ChatContext, ChatMessage, ChatSummary, KnowledgeStatus } from '../../../api/src/domain';
import { useWorkspace } from '../header';
import { api, message, streamChat } from '../client';
import { createReplyReveal, ReplyMarkdown } from './reply';

type IssueOption = { number: number; title: string };

const generalPrompts = ['如何给仓库制定 Issue 分诊规则？', '帮我写一份 Bug 报告模板'];
const issuePrompts = ['概括这条 Issue 和仍缺的信息', '建议优先级，并起草一条回复'];
const repositoryPrompts = ['README 里怎么说明项目的用法？', '帮我找项目入口，并引用相关文件'];
const sessionDate = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function MessageBubble({ role, content, sources, streaming = false, onCopy }: ChatMessage & {
  streaming?: boolean;
  onCopy?: () => void;
}) {
  const assistant = role === 'assistant';
  const Avatar = assistant ? Bot : UserRound;

  return <article className={'chat-entry ' + role}>
    <span className="chat-avatar" aria-hidden="true"><Avatar size={16}/></span>
    <div className="chat-bubble">
      <header>
        <strong>{assistant ? 'Agent' : '你'}</strong>
        {onCopy && <button type="button" className="icon-button" aria-label="复制回复" onClick={onCopy}><ClipboardCopy size={16}/></button>}
      </header>
      {streaming && !content.trim() ? <div className="chat-thinking">
        <span className="chat-thinking-dots" aria-hidden="true"><i/><i/><i/></span>
        <span>正在思考…</span>
      </div> : assistant ? <ReplyMarkdown content={content} streaming={streaming}/> : <div className="source-text">{content}</div>}
      {Boolean(sources?.length) && <ul className="chat-sources" aria-label="检索到的项目资料">
        {sources?.map((source, index) => {
          const filenameStart = source.path.lastIndexOf('/') + 1;
          return <li key={source.url + ':' + index}>
            <a href={source.url} target="_blank" rel="noreferrer">
              <FileText size={14}/><span><span className="chat-source-directory">{source.path.slice(0, filenameStart)}</span><wbr/>{source.path.slice(filenameStart)}:{source.start}</span><ArrowUpRight size={14}/>
            </a>
          </li>;
        })}
      </ul>}
    </div>
  </article>;
}

export function AgentChat({ initialRepo, initialNumber }: { initialRepo: string; initialNumber: number }) {
  const { config, error: connectionError } = useWorkspace();
  const [repo, setRepo] = useState(initialRepo);
  const [number, setNumber] = useState(initialNumber);
  const [issues, setIssues] = useState<IssueOption[]>();
  const [knowledge, setKnowledge] = useState<KnowledgeStatus | null>();
  const [issueError, setIssueError] = useState('');
  const [missingTitle, setMissingTitle] = useState('');
  const [sessions, setSessions] = useState<ChatSummary[]>();
  const [sessionError, setSessionError] = useState('');
  const [sessionRefresh, setSessionRefresh] = useState(0);
  const [selected, setSelected] = useState<ChatSummary>();
  const [activeId, setActiveId] = useState('');
  const [sidebarExpanded, setSidebarExpanded] = useState(false);
  const refreshSessions = () => setSessionRefresh(value => value + 1);

  useEffect(() => {
    if (!config) return;
    let active = true;
    api<{ sessions: ChatSummary[] }>('chat/sessions')
      .then(result => { if (active) { setSessions(result.sessions); setSessionError(''); } })
      .catch(error => { if (active) setSessionError(message(error)); });
    return () => { active = false; };
  }, [config, sessionRefresh]);

  useEffect(() => {
    if (config && repo && !config.repos.includes(repo)) { setRepo(''); setNumber(0); setSelected(undefined); }
  }, [config, repo]);

  useEffect(() => {
    if (!repo || !config?.repos.includes(repo)) return;
    let active = true;
    api<{ issues: IssueOption[]; knowledge: KnowledgeStatus | null }>('issues', repo)
      .then(value => { if (active) { setIssues(value.issues); setKnowledge(value.knowledge); } })
      .catch(error => { if (active) setIssueError(message(error)); });
    return () => { active = false; };
  }, [config, repo]);

  const chosen = issues?.find(issue => issue.number === number);
  useEffect(() => {
    if (!issues || !number || chosen) return;
    let active = true;
    api<{ source: { title: string } }>('issues/' + number, repo)
      .then(value => { if (active) setMissingTitle(value.source.title); })
      .catch(error => { if (active) { setIssueError(message(error)); if (!selected) setNumber(0); } });
    return () => { active = false; };
  }, [issues, chosen, number, repo, selected]);

  const scope = selected?.context ?? (repo ? { repo, number: number || undefined } : undefined);
  const key = ['issue-triage-chat-v2', config?.login || 'local', scope?.repo || 'general', scope?.number || 0].join(':');
  const loadingIssue = Boolean(number && !selected && !chosen && !missingTitle);

  function openSession(session: ChatSummary) {
    const nextRepo = session.context?.repo ?? '';
    if (nextRepo !== repo) { setIssues(undefined); setKnowledge(undefined); }
    setRepo(nextRepo);
    setNumber(session.context?.number ?? 0);
    setIssueError('');
    setMissingTitle('');
    setSelected(session);
    setSidebarExpanded(false);
  }

  return <main className="chat-layout">
      <aside className="chat-sidebar" data-expanded={sidebarExpanded}>
        <button type="button" className="chat-sidebar-toggle" aria-expanded={sidebarExpanded} aria-controls="chat-sidebar-content" onClick={() => setSidebarExpanded(value => !value)}>
          <History size={16}/>历史对话与上下文<ChevronDown size={16}/>
        </button>
        <div className="chat-sidebar-content" id="chat-sidebar-content">
        <section className="chat-history" aria-label="历史对话">
          <div className="section-title"><h2>历史对话</h2><History size={16}/></div>
          {sessionError ? <div className="chat-history-error"><p className="error" role="alert">{sessionError}</p><button className="btn" onClick={refreshSessions}>重试</button></div> :
            !sessions?.length && <p className="muted">{sessions ? '暂无历史对话' : '正在加载历史对话…'}</p>}
          {Boolean(sessions?.length) && <ul className="chat-history-list">
            {sessions?.map(session => <li key={session.id}>
              <button className="chat-history-item" aria-current={activeId === session.id ? 'true' : undefined}
                onClick={() => { if (activeId !== session.id) openSession(session); }}>
                <strong title={session.title}>{session.title}</strong>
                <small>{session.context ? session.context.repo.split('/')[1] + (session.context.number ? ' #' + session.context.number : '') : '通用对话'} · {sessionDate.format(new Date(session.updatedAt))}</small>
              </button>
            </li>)}
          </ul>}
        </section>
        <div className="section-title"><h2>对话上下文</h2><GitPullRequest size={16}/></div>
        <label className="field">仓库<select value={repo} disabled={!config} onChange={event => {
          setSelected(undefined); setIssues(undefined); setKnowledge(undefined); setIssueError(''); setMissingTitle(''); setNumber(0); setRepo(event.target.value);
        }}><option value="">通用对话</option>{config?.repos.map(name => <option key={name}>{name}</option>)}</select></label>
        {repo && <label className="field">引用 Issue<select value={number} disabled={!issues} onChange={event => {
          setSelected(undefined); setIssueError(''); setMissingTitle(''); setNumber(Number(event.target.value));
        }}>
          <option value={0}>{issues ? '不引用 Issue' : '正在读取已同步的 Issue…'}</option>
          {number > 0 && !chosen && <option value={number}>#{number}{missingTitle && ' ' + missingTitle}</option>}
          {issues?.map(issue => <option key={issue.number} value={issue.number}>#{issue.number} {issue.title}</option>)}
        </select></label>}
        {(connectionError || issueError || config?.connectionError) && <p className="error" role="alert">{connectionError || issueError || config?.connectionError}</p>}
        {repo && issues?.length === 0 && !number && <p className="muted">先在分诊工作台同步这个仓库，再选择 Issue。</p>}
        {number > 0 && <div className="context-card"><span className="issue-number">#{number}</span>{(chosen?.title || missingTitle) && <strong>{chosen?.title || missingTitle}</strong>}<small>分析时读取 Issue 正文和最新评论</small></div>}
        {repo ? <div className="context-card"><strong>项目知识库</strong><small>{knowledge ? `已索引 ${knowledge.files} 个文件 · ${knowledge.chunks} 个片段` : knowledge === null ? '到分诊工作台同步仓库以载入项目文件。' : '正在读取知识库状态…'}</small></div>
          : <p className="muted">选择仓库后可以查阅项目资料，也可以进一步引用 Issue。</p>}
        <div className="context-card"><strong>Agent 权限</strong><small>读取项目资料和选定 Issue，生成分诊建议。标签、指派和评论由维护者在分诊台确认。</small></div>
        </div>
      </aside>
      <Conversation key={key + ':' + (selected?.id ?? '')} storageKey={key} scope={scope} sessionId={selected?.id}
        onActive={setActiveId} onSaved={refreshSessions} onNew={() => setSelected(undefined)} ready={Boolean(config?.chatReady) && !loadingIssue}
        modelName={config?.agentSettings?.model?.name}
        blockedReason={config && (config.requiresLogin ? '请先登录 GitHub。' : !config.chatReady ? '请在设置中配置 Agent API Key。' : loadingIssue ? '正在加载 Issue 上下文。' : '')}/>
    </main>;
}

function Conversation({ storageKey, scope, sessionId, ready, blockedReason, modelName, onActive, onSaved, onNew }: {
  storageKey: string; scope?: ChatContext; sessionId?: string; ready: boolean; blockedReason?: string; modelName?: string;
  onActive: (id: string) => void; onSaved: () => void; onNew: () => void;
}) {
  const [history, setHistory] = useState<ChatMessage[]>([]);
  const [conversationId, setConversationId] = useState('');
  const [hydrated, setHydrated] = useState(false);
  const [input, setInput] = useState('');
  const [pending, setPending] = useState('');
  const [reply, setReply] = useState('');
  const [feedback, setFeedback] = useState('');
  const [notice, setNotice] = useState('');
  const chatBody = useRef<HTMLDivElement>(null);
  const followReply = useRef(true);
  const activeRequest = useRef<AbortController | null>(null);
  const retry = useRef<{ question: string; id: string } | null>(null);

  useEffect(() => {
    let active = true;
    let id = sessionId ?? crypto.randomUUID();
    try {
      id = sessionId ?? (localStorage.getItem(storageKey) || id);
      localStorage.setItem(storageKey, id);
    } catch { /* The session can still run with its in-memory identifier. */ }
    setConversationId(id);
    onActive(id);
    api<{ messages: ChatMessage[] }>('chat/history', undefined, { conversationId: id, context: scope })
      .then(result => { if (active) setHistory(result.messages); })
      .catch(error => { if (active) setFeedback(message(error)); })
      .finally(() => { if (active) setHydrated(true); });
    return () => { active = false; };
  }, [storageKey, scope?.repo, scope?.number, sessionId, onActive]);

  useEffect(() => () => activeRequest.current?.abort(), []);

  useLayoutEffect(() => {
    const body = chatBody.current;
    if (body && followReply.current) body.scrollTop = body.scrollHeight;
  }, [history, pending, reply]);

  function startNew() {
    const id = crypto.randomUUID();
    setConversationId(id);
    onActive(id);
    setHistory([]);
    setInput('');
    setFeedback('');
    setNotice('');
    retry.current = null;
    try { localStorage.setItem(storageKey, id); }
    catch { setNotice('浏览器存储不可用，刷新后无法恢复当前会话。'); }
    onNew();
  }

  async function send(value: string) {
    const question = value.trim();
    if (!ready || !hydrated || activeRequest.current || !question) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    const reveal = createReplyReveal(setReply, controller.signal);
    followReply.current = true;
    setPending(question);
    setInput('');
    setFeedback('');
    setNotice('');
    const requestId = retry.current?.question === question ? retry.current.id : crypto.randomUUID();
    retry.current = { question, id: requestId };
    try {
      const result = await streamChat({ conversationId, requestId, question, context: scope }, reveal.append, controller.signal);
      await reveal.finish(result.messages.at(-1)?.content ?? '');
      if (controller.signal.aborted) return;
      setHistory(result.messages);
      onSaved();
      retry.current = null;
      if (result.truncated) setNotice('回复已达到长度上限，可以继续追问。');
    } catch (error) {
      if (controller.signal.aborted) return;
      setFeedback(message(error));
      setInput(question);
    } finally {
      if (!controller.signal.aborted) {
        controller.abort();
        setPending('');
        setReply('');
      }
      activeRequest.current = null;
    }
  }

  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); setNotice('已复制回复'); }
    catch { setNotice('无法访问剪贴板，请手动复制。'); }
  }

  return <section className="conversation">
    <header className="conversation-header">
      <div><h1>Agent 对话</h1><div className="chat-scope"><CircleDot size={14}/>{scope ? scope.repo + (scope.number ? ' / #' + scope.number : '') : '通用对话'}</div></div>
      <button className="btn" disabled={Boolean(pending) || (!history.length && !input)} onClick={startNew}><Plus size={16}/>新对话</button>
    </header>
    <div className="chat-body" ref={chatBody} aria-live="polite" aria-busy={Boolean(pending)} onScroll={event => {
      const body = event.currentTarget;
      followReply.current = body.scrollHeight - body.scrollTop - body.clientHeight < 32;
    }}>
      {!hydrated && <p className="muted" role="status">正在加载对话…</p>}
      {hydrated && !history.length && !pending && <div className="chat-empty">
        <h2>{scope?.number ? '从这条 Issue 开始' : scope ? '查阅项目资料' : '你想讨论什么？'}</h2>
        <div className="chat-prompts">{(scope?.number ? issuePrompts : scope ? repositoryPrompts : generalPrompts).map(prompt =>
          <button key={prompt} disabled={!ready || !hydrated} onClick={() => send(prompt)}><FileText size={16}/><span>{prompt}</span><ArrowUpRight size={16}/></button>)}</div>
      </div>}
      {history.map((entry, index) => <MessageBubble key={index} {...entry}
        onCopy={entry.role === 'assistant' ? () => { void copy(entry.content); } : undefined}/>)}
      {pending && <>
        <MessageBubble role="user" content={pending}/>
        <MessageBubble role="assistant" content={reply} streaming/>
      </>}
    </div>
    <form className="composer" onSubmit={event => { event.preventDefault(); void send(input); }}>
      {blockedReason && <p className="chat-hint">{blockedReason}</p>}
      {feedback && <p className="error" role="alert">{feedback}</p>}
      {notice && <p className="chat-hint" role="status">{notice}</p>}
      <div className="composer-box">
        <textarea aria-label="输入消息" placeholder="向 Agent 提问…" rows={2} maxLength={4000} value={input} onChange={event => setInput(event.target.value)}
          disabled={!ready || !hydrated || Boolean(pending)} onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send(input);
            }
          }}/>
        <button className="btn primary" type="submit" disabled={!ready || !hydrated || !input.trim() || Boolean(pending)}><ArrowUp size={16}/>发送</button>
      </div>
      <div className="composer-meta"><span className="model-name">{modelName ?? '未配置模型'}</span><span className="composer-shortcuts"><kbd>Enter</kbd> 发送 <kbd>Shift + Enter</kbd> 换行</span></div>
    </form>
  </section>;
}
