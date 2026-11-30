import { AsyncLocalStorage } from 'node:async_hooks';
import type { AgentModel } from './domain';
import type { AgentProvider } from './provider-options';

export type RepositoryChoice = { name: string; private: boolean; avatarUrl: string };
export type GitHubIdentity = {
  login: string;
  avatarUrl: string;
  token: string;
  repositories: RepositoryChoice[];
  selected: string[];
};

export const identity = new AsyncLocalStorage<GitHubIdentity | 'legacy' | 'anonymous'>();
export type AgentCredential = { apiKey: string; provider: AgentProvider; baseURL: string; model: AgentModel; models: AgentModel[] };
export const agentCredential = new AsyncLocalStorage<AgentCredential | undefined>();
export const githubOAuthEnabled = () => Boolean(process.env.GITHUB_OAUTH_CLIENT_ID?.trim() && process.env.GITHUB_OAUTH_CLIENT_SECRET?.trim());
