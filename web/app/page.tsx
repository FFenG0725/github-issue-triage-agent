'use client';

import { useCallback, useEffect, useEffectEvent, useState } from 'react';
import Link from 'next/link';
import { ArrowDownUp, ArrowUpRight, Bot, Check, ChevronDown, CircleDot, ClipboardList, GitPullRequest, History, Inbox, ListChecks, LoaderCircle, MessageSquare, MessagesSquare, RefreshCw, Search, ScanText } from 'lucide-react';
import type { Action, Comment, Draft, Issue, KnowledgeStatus } from '../../api/src/domain';
import { api, message, type Configuration } from './client';
import { useWorkspace } from './header';
import { GitHubAvatar } from './github-avatar';

type Row = { number: number; title: string; author: string; status: Issue['status']; state: string; updated: string; priority: string; labels: string[]; analysis_error: string | null; retry: boolean };
type HistoryRow = { id: string; number: number; event: string; created_at: string; details: { actor?: string; error?: string; actions?: Action[] } };
type Queue = { issues: Row[]; syncedAt: string | null; options: { labels: string[]; assignees: string[] }; knowledge?: KnowledgeStatus | null };
type Detail = Issue & { comments: Comment[]; commentsError: string; history: HistoryRow[] };
type AnalysisState = '排队中' | '分析中' | '分析完成' | '分析失败';

const states = [
  { key: 'pending', label: '待分诊', icon: Inbox },
  { key: 'review', label: '待确认', icon: ListChecks },
  { key: 'done', label: '已处理', icon: Check },
] as const;
const actionNames = { labels: '标签', assignee: '负责人', comment: '评论' };
const emptyDraft: Draft = { labels: [], priority: '', assignee: '', comment: '', duplicate: 'pending' };
const time = (value: string) => new Date(value).toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export default function Home() {
  const { config, repo, error, reload, openSettings } = useWorkspace();
  return <div className="workbench">
    {config && repo ? <Workbench key={config.login + ':' + repo} config={config} repo={repo}/> : <div className="placeholder">{(error || config?.connectionError)
      ? <><p>{error || config?.connectionError}</p><button className="btn" onClick={reload}>重试</button></>
      : config ? <><p>选择要在工作台使用的 GitHub 仓库。</p><button className="btn primary" onClick={openSettings}>设置仓库</button></> : '正在连接工作台…'}</div>}
  </div>;
}

function Workbench({ repo, config }: { repo: string; config: Configuration }) {
  const { takeLoginSync } = useWorkspace();
  const [queue, setQueue] = useState<Queue>();
  const [status, setStatus] = useState<Issue['status']>('pending');
  const [current, setCurrent] = useState<number>();
  const [selected, setSelected] = useState<number[]>([]);
  const [search, setSearch] = useState('');
  const [label, setLabel] = useState('');
  const [priority, setPriority] = useState('');
  const [page, setPage] = useState(1);
  const [feedback, setFeedback] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Record<number, AnalysisState>>({});
  const [refresh, setRefresh] = useState(0);
  const [repoHistory, setRepoHistory] = useState<HistoryRow[] | null>(null);

  const reload = useCallback(async () => {
    const data = await api<Queue>('issues', repo);
    setQueue(data);
    return data;
  }, [repo]);
  const filtered = (queue?.issues ?? []).filter(issue =>
    (!search || ('#' + issue.number + ' ' + issue.title).toLowerCase().includes(search.trim().toLowerCase())) &&
    (!label || issue.labels.includes(label)) && (!priority || issue.priority === priority),
  );
  const matching = filtered.filter(issue => issue.status === status);
  const pages = Math.max(1, Math.ceil(matching.length / 12));
  const actualPage = Math.min(page, pages);
  const rows = matching.slice((actualPage - 1) * 12, actualPage * 12);
  const selectable = rows.filter(issue => issue.state === 'open' && !issue.retry && issue.status !== 'done').map(issue => issue.number);
  const allSelected = selectable.length > 0 && selectable.every(number => selected.includes(number));

  async function sync(afterLogin = false) {
    if (syncing || running) return;
    setSyncing(true);
    if (afterLogin) setFeedback('已登录 GitHub，正在同步当前仓库…');
    try {
      const result = await api<{ count: number; indexError?: string; knowledge?: KnowledgeStatus | null; knowledgeError?: string }>('sync', repo, {});
      const data = await reload();
      if (!current && data.issues[0]) {
        setCurrent(data.issues[0].number);
        setStatus(data.issues[0].status);
      }
      setRefresh(value => value + 1);
      const indexMessage = result.indexError || 'Issue 索引已更新';
      const knowledgeMessage = result.knowledgeError || (result.knowledge ? '知识库已索引 ' + result.knowledge.files + ' 个文件' : '');
      setFeedback(['已同步 ' + result.count + ' 条开放 Issue', indexMessage, knowledgeMessage].filter(Boolean).join(' · '));
    } catch (error) { setFeedback(afterLogin ? '已登录 GitHub，自动同步失败。' + message(error) : message(error)); }
    finally { setSyncing(false); }
  }

  const syncAfterLogin = useEffectEvent(() => {
    if (config.login && takeLoginSync()) void sync(true);
  });

  useEffect(() => {
    let active = true;
    reload().then(data => {
      if (!active) return;
      const first = data.issues[0];
      if (first) { setCurrent(first.number); setStatus(first.status); }
    }).catch(err => { if (active) setFeedback(message(err)); })
      .finally(() => { if (active) syncAfterLogin(); });
    return () => { active = false; };
  }, [reload]);

  async function analyze(numbers: number[]) {
    if (!numbers.length) return;
    setRunning(true);
    setProgress(Object.fromEntries(numbers.map(number => [number, '排队中'])));
    let failures = 0;
    try {
      for (const number of numbers) {
        setProgress(value => ({ ...value, [number]: '分析中' }));
        const result = await api<{ ok: boolean; message?: string }>('issues/' + number + '/analyze', repo, {}).catch(error => ({ ok: false, message: message(error) }));
        if (!result.ok) {
          failures++;
          if (numbers.length === 1) setFeedback(result.message ?? '分析失败。');
        }
        setProgress(value => ({ ...value, [number]: result.ok ? '分析完成' : '分析失败' }));
      }
      const data = await reload();
      if (current && numbers.includes(current)) {
        setRefresh(value => value + 1);
        if (numbers.length === 1 && !failures) setStatus(data.issues.find(issue => issue.number === current)?.status ?? 'review');
      }
      if (numbers.length > 1 || !failures) setFeedback('分析完成 · 成功 ' + (numbers.length - failures) + ' · 失败 ' + failures);
      setSelected([]);
    } catch (error) { setFeedback(message(error)); }
    finally { setRunning(false); }
  }

  async function changed() {
    const result = await reload();
    const updated = result.issues.find(issue => issue.number === current);
    if (updated) setStatus(updated.status);
    setRefresh(value => value + 1);
  }

  return <>
    <section className="workspace-heading">
      <div>
        <h1>分诊工作台</h1>
        <div className="repo-path">
          <GitHubAvatar url={config.repoOwnerAvatars?.[repo]} size={18} fallback={<GitPullRequest size={15}/>}/>
          <span>{repo}</span>
        </div>
      </div>
      <div className="toolbar-actions">
        {queue?.syncedAt && <span className="muted hidden sm:inline">同步于 {time(queue.syncedAt)}</span>}
        <button className="btn" onClick={() => api<HistoryRow[]>('history', repo).then(setRepoHistory).catch(err => setFeedback(message(err)))}><History size={16}/>处理记录</button>
        <button className="btn primary" disabled={syncing || running} onClick={() => sync()}><RefreshCw className={syncing ? 'animate-spin' : ''} size={16}/>{syncing ? '正在同步…' : '同步 Issues'}</button>
      </div>
    </section>
    <div className="toolbar">
      <nav className="queue-statuses" aria-label="分诊队列">{states.map(({ key, label, icon: Icon }) =>
        <button key={key} aria-pressed={status === key} className="queue-status" onClick={() => { setStatus(key); setPage(1); setSelected([]); setCurrent(filtered.find(issue => issue.status === key)?.number); }}>
          <Icon size={16}/><span>{label}</span><strong>{filtered.filter(issue => issue.status === key).length}</strong>
        </button>,
      )}</nav>
    </div>
    {feedback && <div className="feedback" role="status">{feedback}<button aria-label="关闭提示" onClick={() => setFeedback('')}>×</button></div>}
    <main className="workspace">
      <aside className="queue">
        <div className="queue-controls">
          <div className="section-title"><h2>Issue 队列</h2><span>{matching.length} 条</span></div>
          <label className="search"><Search size={16}/><input aria-label="搜索 Issue" placeholder="搜索标题或编号" value={search} onChange={e => { setSearch(e.target.value); setPage(1); setSelected([]); }}/></label>
          <div className="grid grid-cols-2 gap-2">
            <select aria-label="按标签筛选" value={label} onChange={e => { setLabel(e.target.value); setPage(1); setSelected([]); }}><option value="">全部标签</option>{queue?.options.labels.map(value => <option key={value}>{value}</option>)}</select>
            <select aria-label="按优先级筛选" value={priority} onChange={e => { setPriority(e.target.value); setPage(1); setSelected([]); }}><option value="">全部优先级</option>{['P1', 'P2', 'P3'].map(value => <option key={value}>{value}</option>)}</select>
          </div>
          {status !== 'done' && <div className="batch">
            <label><input type="checkbox" checked={allSelected} disabled={!selectable.length || running} onChange={() => setSelected(list => allSelected ? list.filter(number => !selectable.includes(number)) : [...new Set([...list, ...selectable])])}/>全选本页 · {selected.length}</label>
            <button className="btn" disabled={!config.analysisReady || !selected.length || running || syncing} onClick={() => analyze(selected)}><ScanText size={16}/>批量分析</button>
          </div>}
        </div>
        <ul className="issue-list" aria-label="Issue 列表">
        {!rows.length && <li className="queue-empty"><Inbox size={22}/><p>{queue ? '当前队列没有匹配的 Issue' : '正在加载 Issue…'}</p>{!queue?.syncedAt && queue && <small>点击「同步 Issues」载入仓库数据</small>}</li>}
        {rows.map(issue => <li key={issue.number} className={'issue-row ' + (issue.number === current ? 'selected' : '')}>
          {issue.state === 'open' && !issue.retry && status !== 'done' && <input aria-label={'选中 #' + issue.number} type="checkbox" disabled={running} checked={selected.includes(issue.number)} onChange={() => setSelected(list => list.includes(issue.number) ? list.filter(number => number !== issue.number) : [...list, issue.number])}/>}
          <button className="issue-button" aria-current={issue.number === current ? 'true' : undefined} onClick={() => setCurrent(issue.number)}>
            <div className="issue-title"><strong>{issue.title}</strong>{issue.priority && <span className={'priority ' + issue.priority}>{issue.priority}</span>}</div>
            <div className="issue-meta"><span className="issue-number">#{issue.number}</span><span>@{issue.author}</span><time dateTime={issue.updated}>{time(issue.updated)}</time></div>
            <div className="flex flex-wrap items-center gap-1">{issue.labels.slice(0, 3).map(item => <span className="chip" key={item}>{item}</span>)}{(progress[issue.number] || issue.analysis_error || issue.retry) && <span className="muted">{progress[issue.number] || (issue.retry ? '待重试写回' : '分析失败')}</span>}</div>
          </button>
        </li>)}
        </ul>
        {pages > 1 && <div className="batch px-4 py-3"><button className="btn" disabled={actualPage <= 1} onClick={() => setPage(actualPage - 1)}>上一页</button><small>{actualPage} / {pages}</small><button className="btn" disabled={actualPage >= pages} onClick={() => setPage(actualPage + 1)}>下一页</button></div>}
      </aside>
      {current && queue ? <IssueView key={current} repo={repo} number={current} refresh={refresh} options={queue.options} config={config} analyze={() => analyze([current])} analyzing={running} onChange={changed} notify={setFeedback}/> : <div className="placeholder"><ClipboardList size={28}/>选择一条 Issue 开始分诊</div>}
    </main>
    {repoHistory && <Modal title="仓库处理记录" close={() => setRepoHistory(null)}><Records entries={repoHistory} showNumber/></Modal>}
  </>;
}

function IssueView({ repo, number, refresh, options, config, analyze, analyzing, onChange, notify }: {
  repo: string; number: number; refresh: number; options: Queue['options']; config: Configuration;
  analyze: () => Promise<void>; analyzing: boolean; onChange: () => Promise<void>; notify: (text: string) => void;
}) {
  const [detail, setDetail] = useState<Detail>();
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [error, setError] = useState('');
  const [panel, setPanel] = useState<'detail' | 'history'>('detail');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(false);
  const [compare, setCompare] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await api<Detail>('issues/' + number, repo);
      setDetail(data);
      setDraft(data.draft ?? data.suggestion ?? emptyDraft);
      setError('');
    } catch (err) { setError(message(err)); }
  }, [number, repo]);
  useEffect(() => { void load(); }, [load, refresh]);

  async function operation(path: 'draft' | 'submit' | 'retry') {
    if (!detail) return;
    setBusy(true);
    try {
      const body = path === 'retry' ? {} : { draft, revision: detail.revision, sourceUpdated: detail.source.updated };
      const result = await api<{ ok: boolean }>('issues/' + number + '/' + path, repo, body);
      setPreview(false);
      await onChange();
      notify(path === 'draft' ? '草稿已保存' : result.ok ? (config.demo ? '演示分诊已完成' : '分诊已完成') : '有操作尚未写回，请查看结果并重试。');
    } catch (err) { notify(message(err)); }
    finally { setBusy(false); }
  }

  if (!detail) return <div className="placeholder">{error ? <><p>{error}</p><button className="btn" onClick={load}>重试</button></> : <><LoaderCircle size={22} className="animate-spin"/>正在读取 Issue…</>}</div>;
  const { source, suggestion, plan } = detail;
  const canEdit = !plan && detail.status !== 'done';
  const disabled = busy || analyzing || !canEdit;
  const canAnalyze = canEdit || detail.status === 'done';
  const candidate = suggestion?.candidate;
  const update = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft(item => ({ ...item, [key]: value }));
  const writeSummary = [draft.labels.length ? draft.labels.length + ' 个标签' : '', draft.assignee ? '1 位负责人' : '', draft.comment.trim() ? '1 条评论' : ''].filter(Boolean).join(' · ');

  return <>
    <section className="detail">
      <div className="detail-header">
        <h2>{source.title}</h2>
        <div className="detail-meta"><span className="detail-number">#{number}</span><span className={'status ' + source.state}><CircleDot size={14}/>{source.state === 'open' ? 'Open' : 'Closed'}</span><span>@{source.author}</span><span>{time(source.updated)}</span>{source.url && <a href={source.url} target="_blank" rel="noreferrer">在 GitHub 查看 <ArrowUpRight size={14}/></a>}</div>
      </div>
      <nav className="detail-nav">
        <button className={'tab ' + (panel === 'detail' ? 'active' : '')} onClick={() => setPanel('detail')}><ClipboardList size={15}/>详情</button>
        <button className={'tab ' + (panel === 'history' ? 'active' : '')} onClick={() => setPanel('history')}><History size={15}/>处理记录</button>
        <Link className="detail-chat" scroll={false} href={'/agent?repo=' + encodeURIComponent(repo) + '&issue=' + number}><MessagesSquare size={16}/>询问 Agent</Link>
      </nav>
      {panel === 'detail' ? <>
        <section className="content-section"><h3>问题描述</h3><div className="source-text">{source.body || '提报者未填写描述。'}</div></section>
        <section className="content-section">
          <div className="section-title"><h3><MessageSquare size={17}/>最近评论 <small>{detail.comments.length}</small></h3><span>{config.demo ? '演示评论' : '来自 GitHub'}</span></div>
          {detail.commentsError ? <div className="muted">{detail.commentsError} <button className="btn" onClick={load}>重试</button></div> : detail.comments.length === 0 ? <p className="muted">暂无评论</p> :
            [...detail.comments].reverse().map(comment => <article className="comment" key={comment.id}><div className="avatar">{comment.author.slice(0, 1).toUpperCase()}</div><div><p><strong>@{comment.author}</strong> <small>{time(comment.time)}</small>{comment.url && <a href={comment.url} target="_blank" rel="noreferrer" aria-label="查看 GitHub 评论"><ArrowUpRight size={13}/></a>}</p><div className="source-text">{comment.body}</div></div></article>)}
        </section>
        {detail.history[0] && <section className="content-section"><h3>最近一次分诊</h3><div className="activity"><History size={16}/>{detail.history[0].event}<small>{time(detail.history[0].created_at)}</small></div></section>}
      </> : <section className="content-section"><Records entries={detail.history}/></section>}
    </section>
    <section className="review">
      <div className="section-title"><h2><Bot size={18} aria-hidden="true"/>Agent 建议</h2><span className="model-name">{config.agentSettings?.model?.name ?? (config.mode === 'rules' ? '规则分析' : '未配置模型')}</span></div>
      <div className="review-status"><span>{states.find(item => item.key === detail.status)?.label}</span><button className="btn" disabled={!config.analysisReady || busy || analyzing || !canAnalyze || source.state !== 'open'} onClick={analyze}>{analyzing ? <LoaderCircle className="animate-spin" size={16}/> : <ScanText size={16}/>} {suggestion || detail.status === 'done' ? '重新分析' : '开始分析'}</button></div>
      {!config.analysisReady && <p className="error">请在设置中配置 Agent API Key。</p>}
      {detail.analysis_error && <p role="alert" className="error">{detail.analysis_error}</p>}
      {suggestion && detail.draft && canEdit && <button className="text-button" disabled={disabled} onClick={() => setDraft(suggestion)}>采用最新建议</button>}
      <fieldset disabled={disabled} className="review-fields">
        <div className="grid grid-cols-2 gap-3">
          <label className="field">优先级<select value={draft.priority} onChange={e => update('priority', e.target.value as Draft['priority'])}><option value="">未设置</option><option value="P1">P1 · 高</option><option value="P2">P2 · 中</option><option value="P3">P3 · 低</option></select></label>
          <label className="field">负责人<select value={draft.assignee} onChange={e => update('assignee', e.target.value)}><option value="">不指派</option>{options.assignees.map(name => <option key={name} value={name}>@{name}</option>)}</select></label>
        </div>
        <div className="field"><label htmlFor="label-input">建议标签</label><div className="flex flex-wrap gap-2">{draft.labels.map(label => <button className="chip removable" aria-label={'移除标签 ' + label} key={label} onClick={() => update('labels', draft.labels.filter(item => item !== label))}>{label} <span>×</span></button>)}</div><select id="label-input" value="" onChange={e => { if (e.target.value) update('labels', [...draft.labels, e.target.value]); }}><option value="">添加标签…</option>{options.labels.filter(label => !draft.labels.includes(label)).map(label => <option key={label}>{label}</option>)}</select></div>
        <div><h3>判断依据</h3><p className="muted">{suggestion?.reason ?? '完成分析后会在这里显示判断依据。'}</p></div>
        <div><h3>疑似重复</h3>{candidate ? <div className="candidate">
          <div><strong>#{candidate.number} {candidate.title}</strong><small>文本相似度 {Math.round(candidate.score * 100)}%</small></div>
          <button className="btn" onClick={() => setCompare(true)}><ArrowDownUp size={14}/>查看对比</button>
          <select aria-label="重复项判断" value={draft.duplicate} onChange={e => update('duplicate', e.target.value as Draft['duplicate'])}><option value="pending">待确认</option><option value="confirmed">确认重复</option><option value="dismissed">排除</option></select>
        </div> : <p className="muted">{suggestion ? '未发现足够相似的 Issue。' : '分析时会检索同仓库 Issue。'}</p>}</div>
        <label className="field"><span><MessageSquare size={16}/>回复草稿</span><textarea rows={4} maxLength={20000} value={draft.comment} onChange={e => update('comment', e.target.value)} placeholder="编辑准备发布到该 Issue 的评论"/></label>
        {candidate && draft.duplicate === 'confirmed' && <button className="btn justify-self-start" onClick={() => {
          const reference = candidate.url || '#' + candidate.number;
          if (!draft.comment.includes(reference)) update('comment', [draft.comment.trim(), '相关 Issue：' + reference].filter(Boolean).join('\n\n').slice(0, 20000));
        }}>将重复项加入回复</button>}
      </fieldset>
      {plan && <div className="write-results"><h3>写回结果</h3><ActionResults actions={plan.actions}/>{plan.actions.length === 0 && <small>已记录工作台分诊结果。</small>}</div>}
      {canEdit && <button className="preview-strip w-full" disabled={disabled || source.state !== 'open'} onClick={() => setPreview(true)}><span>写回预览</span><small>{writeSummary || '仅记录工作台分诊结果'}</small><ChevronDown size={14}/></button>}
      <div className="review-footer">
        {canEdit && <><button className="btn" disabled={disabled} onClick={() => operation('draft')}>保存草稿</button><button className="btn primary" disabled={disabled || source.state !== 'open'} onClick={() => setPreview(true)}>{config.demo ? '预览演示写回' : '预览并写回 GitHub'}</button></>}
        {plan && detail.status !== 'done' && <button className="btn primary" disabled={busy} onClick={() => operation('retry')}>重试未完成操作</button>}
      </div>
    </section>
    {preview && <Modal title={config.demo ? '确认演示写回' : '确认写回 GitHub'} close={() => { if (!busy) setPreview(false); }}>
      <p className="muted">{repo} · #{number} {source.title}</p>
      <dl className="preview"><dt>添加标签</dt><dd>{draft.labels.join('、') || '无'}</dd><dt>指派负责人</dt><dd>{draft.assignee ? '@' + draft.assignee : '无'}</dd><dt>发布评论</dt><dd className="source-text">{draft.comment.trim() || '无'}</dd><dt>工作台优先级</dt><dd>{draft.priority || '未设置'}</dd>{candidate && <><dt>重复项判断</dt><dd>{draft.duplicate === 'confirmed' ? '确认重复 #' + candidate.number : draft.duplicate === 'dismissed' ? '已排除' : '待确认'}</dd></>}</dl>
      {config.demo && <p className="muted">演示操作仅保存到本地数据库。</p>}
      <div className="review-footer"><button className="btn" disabled={busy} onClick={() => setPreview(false)}>返回修改</button><button className="btn primary" disabled={busy} onClick={() => operation('submit')}>{busy ? '正在提交…' : '确认提交'}</button></div>
    </Modal>}
    {compare && candidate && <Modal title="对比疑似重复 Issue" close={() => setCompare(false)}>
      <div className="compare-grid"><div><h3>#{number} {source.title}</h3><p className="source-text">{source.body || '无描述'}</p></div><div><h3>#{candidate.number} {candidate.title}</h3><p className="source-text">{candidate.body || '无描述'}</p>{candidate.url && <a href={candidate.url} target="_blank" rel="noreferrer">在 GitHub 查看候选 Issue</a>}</div></div>
      <div className="review-footer"><button className="btn" onClick={() => { update('duplicate', 'dismissed'); setCompare(false); }}>排除</button><button className="btn primary" onClick={() => { update('duplicate', 'confirmed'); setCompare(false); }}>确认重复</button></div>
    </Modal>}
  </>;
}

function ActionResults({ actions }: { actions: Action[] }) {
  return <ul>{actions.map(action => <li key={action.type}>{actionNames[action.type]} · {action.status === 'success' ? '成功' : action.status === 'failed' ? '失败' : '待处理'} {action.error && <small>{action.error}</small>} {action.url && <a href={action.url} target="_blank" rel="noreferrer">查看评论</a>}</li>)}</ul>;
}

function Records({ entries, showNumber = false }: { entries: HistoryRow[]; showNumber?: boolean }) {
  if (!entries.length) return <p className="muted">暂无处理记录</p>;
  return <ul className="records">{entries.map(entry => <li key={entry.id}><div><strong>{showNumber ? '#' + entry.number + ' · ' : ''}{entry.event}</strong><small>{entry.details.actor ?? '工作台'} · {time(entry.created_at)}</small></div>{entry.details.error && <p>{entry.details.error}</p>}{entry.details.actions && <ActionResults actions={entry.details.actions}/>}</li>)}</ul>;
}

function Modal({ title, close, children }: { title: string; close: () => void; children: React.ReactNode }) {
  return <div className="modal-backdrop" onClick={close}><section role="dialog" aria-modal="true" aria-label={title} className="modal" onClick={e => e.stopPropagation()} onKeyDown={e => { if (e.key === 'Escape') close(); }}><div className="section-title"><h2>{title}</h2><button autoFocus className="btn" aria-label="关闭" onClick={close}>×</button></div>{children}</section></div>;
}
