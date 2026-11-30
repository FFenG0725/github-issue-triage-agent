import { BadRequestException, ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { GitHub } from './github';
import { agentCredential, githubOAuthEnabled, identity, type AgentCredential, type GitHubIdentity } from './identity';
import { Triage } from './triage';

const cookieName = 'triage_github_session';
const legacyId = '__legacy';
const sessionDuration = 7 * 24 * 60 * 60;
type OAuthAttempt = { state: string; verifier: string; expires: number };
type BrowserSession = { accounts: Map<string, GitHubIdentity>; credentials: Map<string, AgentCredential>; active: string; legacy: boolean; expires: number; oauth?: OAuthAttempt };

@Injectable()
export class Accounts {
  private readonly sessions = new Map<string, BrowserSession>();
  private readonly origin = new URL(process.env.APP_ORIGIN || 'http://127.0.0.1:3018').origin;
  readonly oauthEnabled = githubOAuthEnabled();

  constructor(private readonly github: GitHub, private readonly triage: Triage) {}

  private cookie(req: IncomingMessage) {
    return req.headers.cookie?.split(';').map(value => value.trim()).find(value => value.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  }

  private session(req: IncomingMessage) {
    const id = this.cookie(req);
    const session = id && this.sessions.get(id);
    return session && session.expires > Date.now() ? session : undefined;
  }

  private ensureSession(req: IncomingMessage, res: ServerResponse, localWorkspace = false) {
    const existing = this.session(req);
    if (existing) return existing;
    for (const [id, session] of this.sessions) {
      if (session.expires <= Date.now()) this.sessions.delete(id);
    }
    const id = randomBytes(32).toString('base64url');
    const legacy = !this.cookie(req) && !this.oauthEnabled && (localWorkspace || Boolean(this.triage.legacyAccount()));
    const session: BrowserSession = { accounts: new Map(), credentials: new Map(), active: legacy ? legacyId : '', legacy, expires: Date.now() + sessionDuration * 1000 };
    this.sessions.set(id, session);
    res.setHeader('Set-Cookie', cookieName + '=' + id + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + sessionDuration + (this.origin.startsWith('https:') ? '; Secure' : ''));
    return session;
  }

  run<T>(req: IncomingMessage, callback: () => T) {
    const session = this.session(req);
    const account = session?.accounts.get(session.active);
    const legacy = session ? session.active === legacyId : !this.cookie(req) && !this.oauthEnabled;
    return identity.run(account ?? (legacy ? 'legacy' : 'anonymous'),
      () => agentCredential.run(session?.credentials.get(session.active), callback));
  }

  async changeAgent(req: IncomingMessage, res: ServerResponse, edit: (current?: AgentCredential) => AgentCredential | undefined | Promise<AgentCredential | undefined>) {
    const active = identity.getStore();
    if (!active || active === 'anonymous') throw new UnauthorizedException('请先登录 GitHub。');
    const id = active === 'legacy' ? legacyId : active.login.toLowerCase();
    const session = this.session(req);
    const current = session?.credentials.get(id);
    const next = await edit(current);
    const target = session ?? this.ensureSession(req, res, active === 'legacy');
    if (target.expires <= Date.now() || target.active !== id || target.credentials.get(id) !== current) {
      throw new ConflictException('账号或模型配置已变化，请刷新页面后重试。');
    }
    if (next) target.credentials.set(id, next);
    else target.credentials.delete(id);
    return next;
  }

  settings(req: IncomingMessage) {
    const session = this.session(req);
    const legacy = session ? session.legacy : !this.cookie(req) && !this.oauthEnabled;
    const legacyAccount = legacy ? this.triage.legacyAccount() : undefined;
    const activeId = session?.active ?? (legacyAccount ? legacyId : '');
    const active = activeId === legacyId ? legacyAccount : session?.accounts.get(activeId);
    const accounts = Array.from(session?.accounts ?? []).map(([id, { login, avatarUrl }]) => ({ id, login, avatarUrl }));
    if (legacyAccount && !accounts.some(account => account.login.toLowerCase() === legacyAccount.login.toLowerCase())) {
      accounts.unshift({ id: legacyId, login: legacyAccount.login, avatarUrl: legacyAccount.avatarUrl });
    }
    return { oauthEnabled: this.oauthEnabled, activeId, accounts, repositories: active?.repositories ?? [], selected: active?.selected ?? [] };
  }

  async addToken(req: IncomingMessage, res: ServerResponse, token: string, selectDefaultRepo = false) {
    const [profile, repositories] = await Promise.all([this.github.account(token), this.github.accessibleRepositories(token)]);
    const owner = profile.login.toLowerCase() + '/';
    const suggestedRepo = selectDefaultRepo ? repositories.find(repo => repo.name.startsWith(owner)) ?? repositories[0] : undefined;
    const selected = await this.triage.loadRepoPreferences(profile.login, repositories, suggestedRepo ? [suggestedRepo.name] : []);
    const session = this.ensureSession(req, res);
    const id = profile.login.toLowerCase();
    session.accounts.set(id, { ...profile, token, repositories, selected });
    session.active = id;
  }

  switch(req: IncomingMessage, id: string) {
    const session = this.session(req);
    if (!session || !(session.accounts.has(id) || (id === legacyId && session.legacy))) throw new UnauthorizedException('这个账号尚未连接。');
    session.active = id;
  }

  logout(req: IncomingMessage, res: ServerResponse) {
    const session = this.ensureSession(req, res);
    session.credentials.delete(session.active);
    if (session.active === legacyId) session.legacy = false;
    else session.accounts.delete(session.active);
    session.active = '';
  }

  async saveRepositories(req: IncomingMessage, id: string, repos: string[]) {
    const session = this.session(req);
    const active = this.settings(req);
    if (!active.activeId || active.activeId !== id) throw new UnauthorizedException('当前账号已变化，请重新打开仓库设置。');
    const available = new Set(active.repositories.map(repo => repo.name));
    const selected = [...new Set(repos)];
    if (selected.some(repo => !available.has(repo))) throw new BadRequestException('选中的仓库超出了当前账号的授权范围。');
    const account = active.accounts.find(item => item.id === active.activeId);
    if (!account) throw new UnauthorizedException('请重新登录 GitHub。');
    await this.triage.saveRepoPreferences(account.login, selected, active.activeId === legacyId);
    const connected = session?.accounts.get(active.activeId);
    if (connected) session?.accounts.set(active.activeId, { ...connected, selected });
  }

  startOAuth(req: IncomingMessage, res: ServerResponse) {
    if (!this.oauthEnabled) throw new BadRequestException('请先配置 GitHub OAuth Client ID 和 Client Secret。');
    const session = this.ensureSession(req, res);
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    session.oauth = { state, verifier, expires: Date.now() + 10 * 60 * 1000 };
    const url = new URL('https://github.com/login/oauth/authorize');
    url.search = new URLSearchParams({
      client_id: process.env.GITHUB_OAUTH_CLIENT_ID!.trim(), redirect_uri: this.callbackUrl,
      scope: process.env.GITHUB_OAUTH_SCOPE || 'repo', state, prompt: 'select_account',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    }).toString();
    return url.toString();
  }

  async finishOAuth(req: IncomingMessage, res: ServerResponse, code: string, state: string) {
    const session = this.session(req);
    const attempt = session?.oauth;
    if (!this.oauthEnabled || !attempt || attempt.state !== state || attempt.expires < Date.now() || !code) {
      return this.origin + '/?githubAuth=failed';
    }
    if (session) delete session.oauth;
    try {
      const response = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(12000),
        body: JSON.stringify({
          client_id: process.env.GITHUB_OAUTH_CLIENT_ID?.trim(), client_secret: process.env.GITHUB_OAUTH_CLIENT_SECRET?.trim(),
          redirect_uri: this.callbackUrl, code, code_verifier: attempt.verifier,
        }),
      });
      const result = await response.json() as { access_token?: string };
      if (!response.ok || !result.access_token) return this.origin + '/?githubAuth=failed';
      await this.addToken(req, res, result.access_token, true);
      return this.origin + '/?githubAuth=connected';
    } catch { return this.origin + '/?githubAuth=failed'; }
  }

  private get callbackUrl() { return this.origin + '/triage-api/auth/github/callback'; }
}
