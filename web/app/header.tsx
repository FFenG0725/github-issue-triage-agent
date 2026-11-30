'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, GitPullRequest, Inbox, ListFilter, LogIn, MessagesSquare, Settings, UserRound } from 'lucide-react';
import { api, message, setApiAccount, type Configuration } from './client';
import { GitHubAvatar } from './github-avatar';
import { AccountSettings } from './account-settings';
import { isTheme, themeStorageKey, WorkspaceSettings, type Theme } from './workspace-settings';

type WorkspaceState = { config?: Configuration; error: string; repo: string; reload: () => void; openSettings: () => void; takeLoginSync: () => boolean };
const WorkspaceContext = createContext<WorkspaceState>({ error: '', repo: '', reload: () => {}, openSettings: () => {}, takeLoginSync: () => false });
export const useWorkspace = () => useContext(WorkspaceContext);

export function WorkspaceShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const chat = pathname === '/agent';
  const frame = useRef<HTMLDivElement>(null);
  const previousPath = useRef(pathname);
  const loginSyncPending = useRef(false);
  const [config, setConfig] = useState<Configuration>();
  const [repo, setRepo] = useState('');
  const [error, setError] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [workspaceSettingsOpen, setWorkspaceSettingsOpen] = useState(false);
  const [theme, setTheme] = useState<Theme>('blue');
  const [callbackFailed, setCallbackFailed] = useState(false);
  function openSettings() { setCallbackFailed(false); setSettingsOpen(true); }
  const takeLoginSync = useCallback(() => {
    const pending = loginSyncPending.current;
    loginSyncPending.current = false;
    return pending;
  }, []);
  const reload = useCallback(() => {
    setError('');
    api<Configuration>('repos').then(result => {
      setApiAccount(result.login);
      setConfig(result);
      setRepo(current => result.repos.includes(current) ? current : result.repos[0] ?? '');
    }).catch(err => setError(message(err)));
  }, []);
  useEffect(reload, [reload]);
  useLayoutEffect(() => {
    try {
      const savedTheme = localStorage.getItem(themeStorageKey);
      if (isTheme(savedTheme)) {
        document.documentElement.dataset.theme = savedTheme;
        setTheme(savedTheme);
      }
    } catch { /* Theme selection still works during this visit. */ }
  }, []);
  function applyTheme(next: Theme) {
    document.documentElement.dataset.theme = next;
    setTheme(next);
    try { localStorage.setItem(themeStorageKey, next); }
    catch { /* Theme selection still works during this visit. */ }
  }
  useEffect(() => {
    const url = new URL(window.location.href);
    const auth = url.searchParams.get('githubAuth');
    if (!auth) return;
    if (auth === 'connected') loginSyncPending.current = true;
    if (auth === 'failed' || auth === 'manage') {
      setCallbackFailed(auth === 'failed');
      setSettingsOpen(true);
    }
    url.searchParams.delete('githubAuth');
    window.history.replaceState(window.history.state, '', url);
  }, []);

  useLayoutEffect(() => {
    if (previousPath.current === pathname) return;
    previousPath.current = pathname;
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const animation = frame.current?.animate(
      reduceMotion ? [{ opacity: 0.88 }, { opacity: 1 }] : [
        { opacity: 0.7, transform: 'translateY(5px)' },
        { opacity: 1, transform: 'none' },
      ],
      { duration: reduceMotion ? 100 : 220, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
    );
    return () => animation?.cancel();
  }, [pathname]);

  return <WorkspaceContext.Provider value={{ config, error, repo, reload, openSettings, takeLoginSync }}>
    <div className="shell">
    <header className="topbar">
    <div className="topbar-start">
      <Link href="/" scroll={false} className="brand" aria-label="Issue 分诊台首页"><span className="brand-mark" aria-hidden="true"><ListFilter size={18}/></span><strong>Issue 分诊台</strong></Link>
      <nav className="main-nav" aria-label="工作台导航">
        <Link href="/" scroll={false} aria-current={!chat ? 'page' : undefined}><Inbox size={16}/>分诊工作台</Link>
        <Link href="/agent" scroll={false} aria-current={chat ? 'page' : undefined}><MessagesSquare size={16}/>Agent 对话</Link>
      </nav>
    </div>
    <div className="header-meta">
      <div className="account-controls">
      {config?.oauthEnabled && !config.login ? <a className="account-trigger" href="/triage-api/auth/github"><LogIn size={16}/>GitHub 登录</a> :
      <button type="button" className="account-trigger" aria-label={config?.login ? 'GitHub 账号与仓库设置' : 'GitHub 登录'} onClick={openSettings}>
        {config?.login ? <GitHubAvatar url={config.accountAvatarUrl} size={22} fallback={<UserRound size={14}/>}/> : <LogIn size={16}/>}
        <span>{config?.login ? '@' + config.login : 'GitHub 登录'}</span><ChevronDown size={14}/>
      </button>}
      <button type="button" className="settings-trigger" aria-label="设置" aria-haspopup="dialog" onClick={() => setWorkspaceSettingsOpen(true)}><Settings size={17}/></button>
      </div>
      {!chat && Boolean(config?.repos.length) && <label className="repo-select"><GitPullRequest size={15}/><select aria-label="选择仓库" value={repo} onChange={event => setRepo(event.target.value)}>{config?.repos.map(name => <option key={name}>{name}</option>)}</select></label>}
    </div>
    </header>
    <div className="route-frame" ref={frame}>{children}</div>
    {settingsOpen && <AccountSettings callbackFailed={callbackFailed} close={() => setSettingsOpen(false)}
      saved={() => { setSettingsOpen(false); reload(); }}/>}
    {workspaceSettingsOpen && <WorkspaceSettings theme={theme} setTheme={applyTheme} config={config} close={() => setWorkspaceSettingsOpen(false)}
      update={setConfig}/>}
    </div>
  </WorkspaceContext.Provider>;
}
