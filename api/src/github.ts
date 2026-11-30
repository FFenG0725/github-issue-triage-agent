import { BadGatewayException, Injectable } from '@nestjs/common';
import type { Comment, Source } from './domain';
import { knowledgeFileRank, maxKnowledgeFiles, splitKnowledgeFile } from './knowledge';
import { identity, type RepositoryChoice } from './identity';

type GitHubIssue = {
  number: number; title: string; body: string | null; state: string; user: { login: string } | null;
  updated_at: string; html_url: string; labels: { name: string }[];
  assignees: { login: string }[]; pull_request?: unknown;
};

@Injectable()
export class GitHub {
  private async request(path: string, body?: object, tokenOverride?: string) {
    const active = identity.getStore();
    const token = tokenOverride ?? (typeof active === 'object' ? active.token : active === 'anonymous' ? undefined : process.env.GITHUB_TOKEN);
    const response = await fetch('https://api.github.com' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      throw new BadGatewayException('GitHub 请求失败（HTTP ' + response.status + '）。请检查仓库权限或稍后重试。');
    }
    return response;
  }

  private async list<T>(path: string, maxPages = Infinity, tokenOverride?: string): Promise<T[]> {
    const result: T[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const response = await this.request(path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page, undefined, tokenOverride);
      result.push(...await response.json() as T[]);
      if (!response.headers.get('link')?.includes('rel="next"')) break;
    }
    return result;
  }

  private toSource(issue: GitHubIssue): Source {
    return {
      number: issue.number, title: issue.title, body: issue.body ?? '', state: issue.state,
      author: issue.user?.login ?? 'ghost', updated: issue.updated_at, url: issue.html_url,
      labels: issue.labels.map(label => label.name), assignees: issue.assignees.map(user => user.login),
    };
  }

  async account(token?: string) {
    const response = await this.request('/user', undefined, token);
    const { login, avatar_url } = await response.json() as { login: string; avatar_url: string };
    return { login, avatarUrl: avatar_url };
  }

  async accessibleRepositories(token?: string): Promise<RepositoryChoice[]> {
    const rows = await this.list<{
      full_name: string; private: boolean; archived: boolean; has_issues: boolean;
      owner: { avatar_url: string }; permissions?: { pull?: boolean };
    }>('/user/repos?affiliation=owner,collaborator,organization_member&sort=updated', Infinity, token);
    return rows.filter(repo => !repo.archived && repo.has_issues && repo.permissions?.pull !== false)
      .map(repo => ({ name: repo.full_name.toLowerCase(), private: repo.private, avatarUrl: repo.owner.avatar_url }));
  }

  async repositoryKnowledge(repo: string) {
    const prefix = '/repos/' + repo;
    const metadata = await (await this.request(prefix)).json() as { default_branch: string };
    const branch = await (await this.request(prefix + '/branches/' + encodeURIComponent(metadata.default_branch))).json() as {
      commit: { sha: string; commit: { tree: { sha: string } } };
    };
    const { sha, commit } = branch.commit;
    const tree = await (await this.request(prefix + '/git/trees/' + commit.tree.sha + '?recursive=1')).json() as {
      truncated: boolean;
      tree: { path: string; mode: string; type: string; size?: number; sha: string }[];
    };
    if (tree.truncated) throw new BadGatewayException('仓库文件列表不完整，已保留原有知识库。');
    const files = tree.tree
      .filter(file => file.type === 'blob' && /^100(?:644|755)$/.test(file.mode) &&
        (file.size ?? Infinity) <= 65536 && knowledgeFileRank(file.path) >= 0)
      .sort((left, right) => knowledgeFileRank(left.path) - knowledgeFileRank(right.path) || left.path.localeCompare(right.path))
      .slice(0, maxKnowledgeFiles);
    const chunks = [];
    for (let offset = 0; offset < files.length; offset += 8) {
      const batch = await Promise.all(files.slice(offset, offset + 8).map(async file => {
        const blob = await (await this.request(prefix + '/git/blobs/' + file.sha)).json() as { content: string; encoding: string };
        if (blob.encoding !== 'base64') return [];
        return splitKnowledgeFile(repo, sha, file.path, Buffer.from(blob.content, 'base64').toString('utf8'));
      }));
      chunks.push(...batch.flat());
    }
    return chunks;
  }

  async issues(repo: string) {
    const [open, closed] = await Promise.all([
      this.list<GitHubIssue>('/repos/' + repo + '/issues?state=open'),
      this.list<GitHubIssue>('/repos/' + repo + '/issues?state=closed&sort=updated', 3),
    ]);
    return [...open, ...closed].filter(issue => !issue.pull_request).map(issue => this.toSource(issue));
  }

  async issue(repo: string, number: number) {
    const response = await this.request('/repos/' + repo + '/issues/' + number);
    return this.toSource(await response.json() as GitHubIssue);
  }

  async options(repo: string) {
    const [labels, users] = await Promise.all([
      this.list<{ name: string }>('/repos/' + repo + '/labels'),
      this.list<{ login: string }>('/repos/' + repo + '/assignees'),
    ]);
    return { labels: labels.map(item => item.name), assignees: users.map(item => item.login) };
  }

  async comments(repo: string, number: number): Promise<Comment[]> {
    const comments = await this.list<{ id: number; user: { login: string } | null; body: string; created_at: string; html_url: string }>(
      '/repos/' + repo + '/issues/' + number + '/comments',
    );
    return comments.map(comment => ({
      id: comment.id, author: comment.user?.login ?? 'ghost', body: comment.body, time: comment.created_at, url: comment.html_url,
    }));
  }

  async write(repo: string, number: number, type: 'labels' | 'assignees' | 'comments', body: object) {
    const response = await this.request('/repos/' + repo + '/issues/' + number + '/' + type, body);
    return response.json();
  }
}
