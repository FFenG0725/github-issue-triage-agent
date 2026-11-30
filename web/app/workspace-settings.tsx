'use client';

import { useEffect, useRef, useState } from 'react';
import { Bot, Check, Palette, X } from 'lucide-react';
import { identifyProvider, providerOptions, type AgentProvider } from '../../api/src/provider-options';
import { api, message, type Configuration } from './client';

const themes = [
  { id: 'blue', label: '蓝灰' },
  { id: 'sage', label: '青绿' },
  { id: 'dark', label: '深色' },
] as const;
export type Theme = typeof themes[number]['id'];
export const themeStorageKey = 'triage-theme';
export const isTheme = (value: string | null): value is Theme => themes.some(theme => theme.id === value);

export function WorkspaceSettings({ theme, setTheme, config, update, close }: {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  config?: Configuration;
  update: (config: Configuration) => void;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [apiKey, setApiKey] = useState('');
  const [provider, setProvider] = useState<AgentProvider | 'auto'>('auto');
  const [baseURL, setBaseURL] = useState(config?.agentSettings?.baseURL ?? '');
  const [working, setWorking] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const settings = config?.agentSettings;
  const key = apiKey.trim();
  const detected = provider === 'auto' && key ? identifyProvider(key) : undefined;
  const currentProvider = settings?.provider;
  const fallback = provider === 'auto' && key && !detected && currentProvider !== 'custom' ? currentProvider : undefined;
  const canConnect = Boolean(key && (detected || fallback || provider !== 'auto') && (provider !== 'custom' || baseURL.trim()));

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  async function save(data: object, success: string) {
    if (working) return;
    setError('');
    setFeedback('');
    setWorking(true);
    try {
      update(await api<Configuration>('settings/agent', undefined, data));
      setApiKey('');
      setFeedback(success);
    } catch (err) { setError(message(err)); }
    finally { setWorking(false); }
  }

  return <dialog ref={dialog} className="account-dialog workspace-settings" aria-labelledby="workspace-settings-title" onClose={close}
    onCancel={event => { if (working) event.preventDefault(); }}>
    <header className="account-dialog-heading">
      <h2 id="workspace-settings-title">设置</h2>
      <button type="button" className="icon-button" disabled={working} aria-label="关闭设置" onClick={close}><X size={18}/></button>
    </header>
    <section className="account-section">
      <h3 id="theme-title"><Palette size={16}/>界面色调</h3>
      <div className="theme-options" role="group" aria-labelledby="theme-title">
        {themes.map(option => <button type="button" className="theme-option" key={option.id} aria-pressed={theme === option.id} onClick={() => setTheme(option.id)}>
          <span className="theme-sample" data-palette={option.id} aria-hidden="true"><i/><i/><i/></span>
          <span>{option.label}</span>{theme === option.id && <Check className="theme-check" size={15} aria-hidden="true"/>}
        </button>)}
      </div>
    </section>
    <section className="account-section">
      <h3><Bot size={16}/>Agent 模型</h3>
      {!config ? <p className="muted">正在连接服务…</p> : config.requiresLogin ? <p className="muted">登录 GitHub 后即可配置个人 API Key。</p> : <>
        <div className="model-status">
          <div><small>当前模型</small><strong title={settings?.model?.id}>{settings?.model?.name ?? '尚未连接'}</strong></div>
          {settings?.provider && <small>{providerOptions[settings.provider]}</small>}
        </div>
        {settings?.source === 'session' && settings.models.length > 1 && <label className="field">选择模型
          <select value={settings.model?.id ?? ''} disabled={working} onChange={event => void save({ action: 'select', modelId: event.target.value }, '模型已切换。')}>
            {settings.models.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}
          </select>
        </label>}
        <form className="agent-key-form" onSubmit={event => {
          event.preventDefault();
          if (!canConnect) return;
          void save({
            action: 'connect', apiKey: key,
            ...(provider === 'auto' ? (fallback ? { provider: fallback } : {}) : { provider }),
            ...(provider === 'custom' ? { baseURL: baseURL.trim() } : {}),
          }, '已读取可用模型，并更新当前模型。');
        }}>
          <label className="field">API Key
            <input type="password" autoComplete="off" spellCheck={false} placeholder={settings?.source === 'session' ? '输入新 Key 以替换' : '输入你的 API Key'}
              maxLength={512} value={apiKey} disabled={working} onChange={event => setApiKey(event.target.value)} required/>
          </label>
          <label className="field">服务商
            <select value={provider} disabled={working} onChange={event => setProvider(event.target.value as typeof provider)}>
              <option value="auto">自动识别</option>
              {Object.entries(providerOptions).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          {provider === 'auto' && key && <small aria-live="polite">{detected
            ? '识别为 ' + providerOptions[detected]
            : fallback ? `Key 格式无法区分厂商。可用当前服务商 ${providerOptions[fallback]} 校验，也可从上方切换。`
            : 'Key 格式无法区分厂商，请选择服务商后校验。'}</small>}
          {provider === 'custom' && <label className="field">Base URL
            <input type="url" placeholder="https://api.example.com/v1" autoComplete="off" spellCheck={false} maxLength={500}
              value={baseURL} disabled={working} onChange={event => setBaseURL(event.target.value)} required/>
            <small>填写厂商提供的 HTTPS 地址，接口需支持模型列表和对话。</small>
          </label>}
          <button type="submit" className="btn primary" disabled={working || !canConnect}>
            {working ? '正在读取模型…' : fallback ? `用 ${providerOptions[fallback]} 校验并保存` : '检测并保存'}
          </button>
        </form>
        <small>API Key 随当前登录会话保留，服务重启后需重新填写。</small>
        {settings?.source === 'session' && <button type="button" className="text-button agent-reset" disabled={working}
          onClick={() => void save({ action: 'reset' }, '已移除个人 API Key。')}>移除个人 API Key</button>}
        {error && <p role="alert" className="error">{error}</p>}
        {feedback && <p role="status" className="muted">{feedback}</p>}
      </>}
    </section>
  </dialog>;
}
