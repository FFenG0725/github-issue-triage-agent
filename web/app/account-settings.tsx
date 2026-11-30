'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, GitPullRequest, LockKeyhole, LogIn, Search, UserRound, X } from 'lucide-react';
import { api, message } from './client';
import { GitHubAvatar } from './github-avatar';

type Settings = {
  oauthEnabled: boolean;
  activeId: string;
  accounts: { id: string; login: string; avatarUrl: string }[];
  repositories: { name: string; private: boolean }[];
  selected: string[];
};

export function AccountSettings({ callbackFailed, close, saved }: {
  callbackFailed: boolean; close: () => void; saved: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [settings, setSettings] = useState<Settings>();
  const [selected, setSelected] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(callbackFailed ? 'GitHub 登录未完成，请重新授权。' : '');

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    let active = true;
    api<Settings>('auth').then(result => {
      if (active) { setSettings(result); setSelected(result.selected); }
    }).catch(err => { if (active) setError(message(err)); });
    return () => { active = false; };
  }, []);

  async function apply(path: string, data: object, changeAccount = true) {
    setBusy(true);
    setError('');
    try {
      await api('auth/' + path, undefined, data);
      if (changeAccount) {
        window.location.assign(path === 'logout' ? '/' : '/?githubAuth=manage');
      } else {
        saved();
      }
    } catch (err) { setError(message(err)); }
    finally { setBusy(false); }
  }

  const repositories = settings?.repositories.filter(repo => repo.name.includes(filter.trim().toLowerCase())) ?? [];
  const changed = Boolean(settings && (selected.length !== settings.selected.length || selected.some(repo => !settings.selected.includes(repo))));

  return <dialog ref={dialog} className="account-dialog" aria-labelledby="account-title" onClose={close}
    onCancel={event => { if (busy) event.preventDefault(); }}>
    <header className="account-dialog-heading">
      <h2 id="account-title">GitHub 账号与仓库</h2>
      <button type="button" className="icon-button" disabled={busy} aria-label="关闭账号设置" onClick={close}><X size={18}/></button>
    </header>
    {error && <p className="error" role="alert">{error}</p>}
    {!settings && !error && <p className="muted" role="status">正在读取账号设置…</p>}
    {settings && <>
      <section className="account-section">
        <h3>账号</h3>
        {settings.accounts.map(account => <button type="button" className="account-option" key={account.id}
          disabled={busy || account.id === settings.activeId} onClick={() => apply('switch', { id: account.id })}>
          <GitHubAvatar url={account.avatarUrl} size={28} fallback={<UserRound size={16}/>}/>
          <span>@{account.login}</span>
          {account.id === settings.activeId ? <span className="account-option-end"><Check size={15}/>当前账号</span>
            : <span className="account-option-end">切换</span>}
        </button>)}
        <div className="account-actions">
          {settings.oauthEnabled && <a className="btn primary" href="/triage-api/auth/github"><LogIn size={16}/>{settings.activeId ? '登录另一个 GitHub 账号' : 'GitHub 登录'}</a>}
          {settings.activeId && <button type="button" className="btn" disabled={busy} onClick={() => apply('logout', {})}>退出当前账号</button>}
        </div>
        <details className="account-token">
          <summary>使用 GitHub Token 连接</summary>
          <form className="account-token-form" onSubmit={event => { event.preventDefault(); if (!busy && token.trim()) void apply('token', { token: token.trim() }); }}>
            <label className="field">个人访问令牌<input type="password" autoComplete="off" value={token} maxLength={512} onChange={event => setToken(event.target.value)} required/></label>
            <button type="submit" className="btn" disabled={busy || !token.trim()}>连接账号</button>
          </form>
        </details>
        {!settings.oauthEnabled && <p className="muted">GitHub 网页登录尚未启用，请联系工作台管理员。</p>}
      </section>
      {settings.activeId && <section className="account-section">
        <div className="section-title"><h3>启用的仓库</h3><span>已选 {selected.length} 个</span></div>
        <label className="search"><Search size={16}/><input aria-label="搜索可用仓库" placeholder="搜索仓库" value={filter} onChange={event => setFilter(event.target.value)}/></label>
        {repositories.length ? <div className="account-repo-list">{repositories.map(repo => <label key={repo.name} className="account-repo">
          <input type="checkbox" checked={selected.includes(repo.name)} disabled={busy} onChange={event => {
            const checked = event.target.checked;
            setSelected(value => checked ? [...value, repo.name] : value.filter(item => item !== repo.name));
          }}/>
          {repo.private ? <LockKeyhole size={15}/> : <GitPullRequest size={15}/>}
          <span>{repo.name}</span>
        </label>)}</div> : <p className="muted">{filter ? '没有匹配的仓库。' : '当前账号没有可用且启用了 Issues 的仓库。'}</p>}
        <div className="account-actions account-actions-end">
          <button className="btn primary" type="button" disabled={busy || !changed} onClick={() => apply('repositories', { id: settings.activeId, repos: selected }, false)}>
            保存仓库设置<ArrowUpRight size={15}/>
          </button>
        </div>
      </section>}
    </>}
  </dialog>;
}
