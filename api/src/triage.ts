import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import { Agent } from './agent';
import { DEMO, demoLabels, demoAssignees, demoSources, initialComments, type Candidate, type ChatContext, type ChatMessage, type ChatSummary, type Draft, type Issue, type KnowledgeChunk, type KnowledgeStatus, type Source } from './domain';
import { GitHub } from './github';
import { Vectors } from './vectors';
import { githubOAuthEnabled, identity, type AgentCredential, type RepositoryChoice } from './identity';

type ChatSession = { conversationId: string; context?: ChatContext };
type Memory = { scope: string; messages: ChatMessage[]; last_request: string; truncated: boolean };

@Injectable()
export class Triage implements OnModuleInit, OnModuleDestroy {
  private readonly pool = new Pool({ connectionString: process.env.DATABASE_URL || 'postgres://triage:triage-local@127.0.0.1:55418/triage', connectionTimeoutMillis: 5000 });
  private repos = [...new Set((process.env.GITHUB_REPOS ?? '').split(',').map(repo => repo.trim().toLowerCase()).filter(Boolean))];
  private readonly legacyDemo = !process.env.GITHUB_TOKEN && this.repos.length === 0;
  private readonly oauthEnabled = githubOAuthEnabled();
  private legacyChoices: RepositoryChoice[] = [];
  private login = '';
  private accountAvatarUrl = '';
  private repoOwnerAvatars: Record<string, string> = {};
  private connectionError = '';
  private readonly indexed = new Map<string, Promise<void>>();

  constructor(private readonly github: GitHub, private readonly agent: Agent, private readonly vectors: Vectors) {}

  private get demo() {
    const active = identity.getStore();
    return active === 'anonymous' || (typeof active !== 'object' && this.legacyDemo);
  }

  async onModuleInit() {
    if (this.repos.some(repo => !/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.split('/').some(part => part === '.' || part === '..'))) {
      throw new Error('GITHUB_REPOS must contain comma-separated owner/repo values.');
    }
    await this.pool.query(
      'CREATE TABLE IF NOT EXISTS repos (repo text PRIMARY KEY, synced_at timestamptz, options jsonb NOT NULL);' +
      "CREATE TABLE IF NOT EXISTS issues (repo text NOT NULL, number integer NOT NULL, source jsonb NOT NULL, status text NOT NULL DEFAULT 'pending', draft jsonb, suggestion jsonb, analysis_error text, revision integer NOT NULL DEFAULT 0, plan jsonb, demo_comments jsonb NOT NULL DEFAULT '[]', PRIMARY KEY (repo, number));" +
      "DO $$ BEGIN IF EXISTS (SELECT FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='issues' AND column_name='embedding') THEN ALTER TABLE issues ALTER COLUMN embedding DROP NOT NULL; END IF; END $$;" +
      'CREATE TABLE IF NOT EXISTS history (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, repo text NOT NULL, number integer NOT NULL, event text NOT NULL, details jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());' +
      'CREATE INDEX IF NOT EXISTS history_repo_number_id ON history (repo, number, id DESC);' +
      'CREATE TABLE IF NOT EXISTS agent_memory (owner text NOT NULL, id uuid NOT NULL, scope text NOT NULL, messages jsonb NOT NULL, last_request uuid NOT NULL, truncated boolean NOT NULL DEFAULT false, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (owner,id));' +
      'ALTER TABLE agent_memory ADD COLUMN IF NOT EXISTS title text;',
    );
    await this.pool.query('CREATE TABLE IF NOT EXISTS repo_knowledge (repo text PRIMARY KEY, revision uuid NOT NULL, file_count integer NOT NULL, chunks jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());');
    await this.pool.query('CREATE TABLE IF NOT EXISTS github_repo_preferences (login text PRIMARY KEY, repos text[] NOT NULL);');
    if (!(await this.pool.query('SELECT 1 FROM repos WHERE repo=$1', [DEMO])).rowCount) {
      await identity.run('anonymous', () => this.sync(DEMO, false));
    }
    if (!this.legacyDemo && !this.oauthEnabled) await this.connectAccount();
  }

  async onModuleDestroy() { await this.pool.end(); }

  private async connectAccount() {
    try {
      if (!process.env.GITHUB_TOKEN) throw new Error('请在项目 .env 配置 GITHUB_TOKEN。');
      const account = await this.github.account();
      this.login = account.login;
      const expected = process.env.GITHUB_EXPECTED_LOGIN?.trim();
      if (expected && this.login.toLowerCase() !== expected.toLowerCase()) {
        throw new Error('GitHub Token 所属账号与配置的账号不一致。');
      }
      const configured = this.repos;
      const accessible = await this.github.accessibleRepositories();
      this.legacyChoices = configured.length ? accessible.filter(repo => configured.includes(repo.name)) : accessible;
      this.repos = this.legacyChoices.map(repo => repo.name);
      if (!this.repos.length) throw new Error('这个账号没有可用的 Issue 仓库，请检查 Token 的仓库授权或配置 GITHUB_REPOS。');
      this.accountAvatarUrl = account.avatarUrl;
      this.repoOwnerAvatars = Object.fromEntries(this.legacyChoices.map(repo => [repo.name, repo.avatarUrl]));
      this.repos = await this.loadRepoPreferences(this.login, this.legacyChoices, this.repos);
    } catch (error) {
      this.connectionError = error instanceof Error ? error.message : 'GitHub 连接失败。';
    }
  }

  repositories(custom?: AgentCredential | null) {
    const active = identity.getStore();
    const account = typeof active === 'object' ? active : undefined;
    const legacy = !account && active !== 'anonymous';
    const agentSettings = this.agent.settings(custom);
    const hasModel = Boolean(agentSettings.model);
    return {
      repos: account ? account.selected : this.demo ? [DEMO] : this.connectionError ? [] : this.repos,
      demo: this.demo,
      mode: hasModel || !this.demo ? 'model' : 'rules',
      analysisReady: hasModel || this.demo,
      chatReady: hasModel && active !== 'anonymous',
      agentSettings: active === 'anonymous' ? undefined : agentSettings,
      requiresLogin: active === 'anonymous',
      oauthEnabled: this.oauthEnabled,
      login: account?.login ?? (legacy && !this.connectionError ? this.login : ''),
      accountAvatarUrl: account?.avatarUrl ?? (legacy ? this.accountAvatarUrl : ''),
      repoOwnerAvatars: account ? Object.fromEntries(account.repositories.map(repo => [repo.name, repo.avatarUrl])) : legacy ? this.repoOwnerAvatars : {},
      connectionError: legacy ? this.connectionError : '',
    };
  }

  legacyAccount() {
    return !this.connectionError && this.login
      ? { login: this.login, avatarUrl: this.accountAvatarUrl, repositories: this.legacyChoices, selected: this.repos }
      : undefined;
  }

  async loadRepoPreferences(login: string, choices: RepositoryChoice[], defaults: string[] = []) {
    const { rows } = await this.pool.query<{ repos: string[] }>('SELECT repos FROM github_repo_preferences WHERE login=$1', [login.toLowerCase()]);
    const available = new Set(choices.map(repo => repo.name));
    return (rows[0]?.repos ?? defaults).filter(repo => available.has(repo));
  }

  async saveRepoPreferences(login: string, repos: string[], legacy: boolean) {
    await this.pool.query('INSERT INTO github_repo_preferences(login,repos) VALUES($1,$2) ON CONFLICT(login) DO UPDATE SET repos=excluded.repos',
      [login.toLowerCase(), repos]);
    if (legacy) this.repos = repos;
  }

  private check(repo: string) {
    if (!this.repositories().repos.includes(repo)) throw new NotFoundException('仓库未配置。');
  }

  private async locked<T>(repo: string, number: number, fn: (client: PoolClient) => Promise<T>) {
    this.check(repo);
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query('SELECT pg_try_advisory_lock(hashtext($1), $2) AS locked', [repo, number]);
      if (!rows[0].locked) throw new ConflictException('该操作正在进行，请稍后重试。');
      try { return await fn(client); }
      finally { await client.query('SELECT pg_advisory_unlock(hashtext($1), $2)', [repo, number]); }
    } finally { client.release(); }
  }

  private async putSource(client: PoolClient, repo: string, source: Source) {
    await client.query(
      "INSERT INTO issues (repo, number, source, demo_comments) VALUES ($1,$2,$3,$4) ON CONFLICT(repo,number) DO UPDATE SET source=excluded.source WHERE issues.source->>'updated' <= excluded.source->>'updated'",
      [repo, source.number, source, JSON.stringify(this.demo && source.number === 128 ? initialComments : [])],
    );
  }

  sync(repo: string, buildIndex = true) {
    return this.locked(repo, 0, async client => {
      const [sources, options] = this.demo
        ? [demoSources, { labels: demoLabels, assignees: demoAssignees }] as const
        : await Promise.all([this.github.issues(repo), this.github.options(repo)]);
      let syncedAt: Date;
      await client.query('BEGIN');
      try {
        for (const source of sources) {
          if (this.demo && (await client.query('SELECT 1 FROM issues WHERE repo=$1 AND number=$2', [repo, source.number])).rowCount) continue;
          await this.putSource(client, repo, source);
        }
        const { rows } = await client.query('INSERT INTO repos VALUES ($1, now(), $2) ON CONFLICT(repo) DO UPDATE SET synced_at=now(), options=excluded.options RETURNING synced_at', [repo, options]);
        syncedAt = rows[0].synced_at;
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
      const result = { syncedAt, count: sources.filter(source => source.state === 'open').length };
      if (!buildIndex) return result;
      await this.indexed.get(repo)?.catch(() => {});
      this.indexed.delete(repo);
      const [index, knowledge] = await Promise.allSettled([
        this.ensureIndex(repo, client),
        this.demo ? Promise.resolve(null) : this.syncKnowledge(repo, client),
      ]);
      return {
        ...result, indexError: index.status === 'rejected' ? String(index.reason.message) : '',
        knowledge: knowledge.status === 'fulfilled' ? knowledge.value : null,
        knowledgeError: knowledge.status === 'rejected' ? String(knowledge.reason.message) : '',
      };
    });
  }

  private async syncKnowledge(repo: string, db: PoolClient): Promise<KnowledgeStatus> {
    const chunks = await this.github.repositoryKnowledge(repo).catch(() => {
      throw new BadRequestException('项目文件同步失败，请检查 GitHub Token 的 Contents 读取权限后重试。');
    });
    const revision = randomUUID();
    const previous = await db.query<{ revision: string; populated: boolean }>(
      'SELECT revision,jsonb_array_length(chunks)>0 AS populated FROM repo_knowledge WHERE repo=$1', [repo],
    );
    const files = new Set(chunks.map(chunk => chunk.path)).size;
    let updatedAt: Date;
    try {
      await this.vectors.indexKnowledge(repo, revision, chunks);
      const { rows } = await db.query<{ updated_at: Date }>(
        'INSERT INTO repo_knowledge(repo,revision,file_count,chunks) VALUES($1,$2,$3,$4) ' +
        'ON CONFLICT(repo) DO UPDATE SET revision=excluded.revision,file_count=excluded.file_count,chunks=excluded.chunks,updated_at=now() RETURNING updated_at',
        [repo, revision, files, JSON.stringify(chunks)],
      );
      updatedAt = rows[0].updated_at;
    } catch {
      if (chunks.length) await this.vectors.deleteKnowledge(repo, revision).catch(() => {});
      throw new BadRequestException('项目知识库索引更新失败，请检查 Milvus 后重试。');
    }
    const old = previous.rows[0];
    if (old?.populated) await this.vectors.deleteKnowledge(repo, old.revision).catch(() => {});
    return { files, chunks: chunks.length, updatedAt: updatedAt.toISOString() };
  }

  private async retrieveKnowledge(repo: string, query: string, db: PoolClient): Promise<KnowledgeChunk[]> {
    if (!query.trim()) return [];
    const { rows } = await db.query<{ revision: string }>(
      'SELECT revision FROM repo_knowledge WHERE repo=$1 AND jsonb_array_length(chunks)>0', [repo],
    );
    if (!rows[0]) return [];
    const revision = rows[0].revision;
    const searchText = query.slice(0, 2400);
    const [named, vectorHits] = await Promise.all([
      db.query<{ ordinal: number }>(
        "SELECT (entry.position-1)::int AS ordinal FROM repo_knowledge, jsonb_array_elements(chunks) WITH ORDINALITY AS entry(chunk,position) " +
        "WHERE repo=$1 AND revision=$2 AND (strpos(lower($3), lower(entry.chunk->>'path'))>0 " +
        "OR (lower($3) LIKE '%readme%' AND lower(entry.chunk->>'path') LIKE 'readme%')) ORDER BY entry.position LIMIT 2",
        [repo, revision, searchText],
      ),
      this.vectors.searchKnowledge(repo, revision, searchText).catch(() => []),
    ]);
    const hits = [...new Set([...named.rows.map(row => row.ordinal), ...vectorHits])];
    if (!hits.length) return [];
    const matched = await db.query<{ chunk: KnowledgeChunk }>(
      'SELECT chunks->hit.ordinal AS chunk FROM repo_knowledge, unnest($3::int[]) WITH ORDINALITY AS hit(ordinal,rank) ' +
      'WHERE repo=$1 AND revision=$2 ORDER BY hit.rank', [repo, revision, hits],
    );
    return matched.rows.map(row => row.chunk).filter(Boolean).slice(0, 4);
  }

  private ensureIndex(repo: string, db: Pool | PoolClient) {
    const existing = this.indexed.get(repo);
    if (existing) return existing;
    const job = db.query<{ source: Source }>('SELECT source FROM issues WHERE repo=$1', [repo])
      .then(result => this.vectors.index(repo, result.rows.map(row => row.source)))
      .catch(error => { this.indexed.delete(repo); throw error; });
    this.indexed.set(repo, job);
    return job;
  }

  private async candidates(repo: string, source: Source, db: Pool | PoolClient): Promise<Candidate[]> {
    await this.ensureIndex(repo, db);
    const hits = await this.vectors.search(repo, source);
    if (!hits.length) return [];
    const { rows } = await db.query<{ source: Source }>(
      'SELECT source FROM issues WHERE repo=$1 AND number=ANY($2::int[])', [repo, hits.map(hit => hit.number)],
    );
    const sources = new Map(rows.map(({ source }) => [source.number, source]));
    return hits.flatMap(hit => {
      const item = sources.get(hit.number);
      return item ? [{ number: item.number, title: item.title, body: item.body, url: item.url, score: hit.score }] : [];
    });
  }

  async list(repo: string) {
    this.check(repo);
    const [issues, metadata, knowledge] = await Promise.all([
      this.pool.query(
        "SELECT number,status,analysis_error,source->>'title' AS title, source->>'author' AS author, source->>'state' AS state,source->>'updated' AS updated, COALESCE(draft->>'priority',suggestion->>'priority','') AS priority, COALESCE(draft->'labels',suggestion->'labels',source->'labels') AS labels, (plan IS NOT NULL AND status <> 'done') AS retry FROM issues WHERE repo=$1 AND (source->>'state'='open' OR status <> 'pending') ORDER BY source->>'updated' DESC, number DESC", [repo]),
      this.pool.query('SELECT synced_at, options FROM repos WHERE repo=$1', [repo]),
      this.pool.query<KnowledgeStatus>('SELECT file_count AS files,jsonb_array_length(chunks) AS chunks,updated_at AS "updatedAt" FROM repo_knowledge WHERE repo=$1', [repo]),
    ]);
    return { issues: issues.rows, syncedAt: metadata.rows[0]?.synced_at ?? null, options: metadata.rows[0]?.options ?? { labels: [], assignees: [] }, knowledge: knowledge.rows[0] ?? null };
  }

  private async get(repo: string, number: number, db: Pool | PoolClient = this.pool) {
    this.check(repo);
    const { rows } = await db.query<Issue>('SELECT * FROM issues WHERE repo=$1 AND number=$2', [repo, number]);
    if (!rows[0]) throw new NotFoundException('Issue 不存在，请先同步。');
    return rows[0];
  }

  private async comments(issue: Issue) {
    return this.demo ? issue.demo_comments : this.github.comments(issue.repo, issue.number);
  }

  private memoryScope(context?: ChatContext) {
    if (!context) return 'general';
    this.check(context.repo);
    return context.number === undefined ? context.repo : context.repo + '#' + context.number;
  }

  private memoryOwner() {
    return this.demo ? 'demo' : this.repositories().login.toLowerCase() || 'unconnected';
  }

  private async readMemory(db: Pool | PoolClient, owner: string, id: string, scope: string) {
    const { rows } = await db.query<Memory>('SELECT scope,messages,last_request,truncated FROM agent_memory WHERE owner=$1 AND id=$2', [owner, id]);
    if (rows[0] && rows[0].scope !== scope) throw new NotFoundException('此会话不属于当前上下文。');
    return rows[0];
  }

  async chatHistory({ conversationId, context }: ChatSession) {
    if (identity.getStore() === 'anonymous') return { messages: [] };
    const memory = await this.readMemory(this.pool, this.memoryOwner(), conversationId, this.memoryScope(context));
    return { messages: memory?.messages ?? [] };
  }

  async chatSessions(): Promise<{ sessions: ChatSummary[] }> {
    if (identity.getStore() === 'anonymous') return { sessions: [] };
    const { rows } = await this.pool.query<{ id: string; scope: string; title: string; updated_at: Date }>(
      "SELECT id, scope, COALESCE(title, LEFT(messages->0->>'content', 100), '未命名对话') AS title, updated_at " +
      "FROM agent_memory WHERE owner=$1 AND (scope='general' OR split_part(scope, '#', 1)=ANY($2::text[])) " +
      'ORDER BY updated_at DESC, id DESC',
      [this.memoryOwner(), this.repositories().repos],
    );
    return {
      sessions: rows.map(row => {
        const [repo, number] = row.scope.split('#');
        return {
          id: row.id, title: row.title, updatedAt: row.updated_at.toISOString(),
          context: row.scope === 'general' ? undefined : { repo, number: number === undefined ? undefined : Number(number) },
        };
      }),
    };
  }

  async chat({ conversationId, context, question, requestId }: ChatSession & { question: string; requestId: string }, onDelta?: (text: string) => void) {
    if (identity.getStore() === 'anonymous') throw new UnauthorizedException('请先登录 GitHub。');
    const owner = this.memoryOwner();
    const scope = this.memoryScope(context);
    const client = await this.pool.connect();
    const lock = 'chat:' + owner + ':' + conversationId;
    try {
      const { rows } = await client.query('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked', [lock]);
      if (!rows[0].locked) throw new ConflictException('当前会话正在回复，请稍后重试。');
      try {
        const memory = await this.readMemory(client, owner, conversationId, scope);
        if (memory?.last_request === requestId) return { messages: memory.messages, truncated: memory.truncated };
        let reference;
        if (context?.number !== undefined && this.agent.mode === 'model') {
          const issue = await this.get(context.repo, context.number, client);
          const [source, comments] = await Promise.all([
            this.demo ? issue.source : this.github.issue(issue.repo, issue.number),
            this.comments(issue),
          ]);
          reference = { source, comments, related: await this.candidates(context.repo, source, client) };
        }
        const past = memory?.messages ?? [];
        const user: ChatMessage = { role: 'user', content: question };
        const documents = context && this.agent.mode === 'model'
          ? await this.retrieveKnowledge(context.repo, [question, reference?.source.title, past.at(-2)?.content?.slice(0, 300)].filter(Boolean).join('\n'), client)
          : [];
        const result = await this.agent.chat([...past.slice(-12).map(item => ({ role: item.role, content: item.content.slice(0, 1800) })), user], reference, documents, onDelta);
        const reply: ChatMessage = {
          role: 'assistant', content: result.content,
          ...(documents.length ? { sources: documents.map(({ path, start, end, url }) => ({ path, start, end, url })) } : {}),
        };
        const messages = [...past, user, reply].slice(-60);
        await client.query(
          'INSERT INTO agent_memory(owner,id,scope,messages,last_request,truncated,title) VALUES($1,$2,$3,$4,$5,$6,LEFT($7,100)) ' +
          'ON CONFLICT(owner,id) DO UPDATE SET messages=excluded.messages,last_request=excluded.last_request,truncated=excluded.truncated,' +
          'title=COALESCE(agent_memory.title, excluded.title),updated_at=now()',
          [owner, conversationId, scope, JSON.stringify(messages), requestId, result.truncated, past[0]?.content ?? question],
        );
        return { messages, truncated: result.truncated };
      } finally { await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [lock]); }
    } finally { client.release(); }
  }

  async detail(repo: string, number: number) {
    const issue = await this.get(repo, number);
    const [comments, source, history] = await Promise.all([
      this.comments(issue).then(value => ({ value, error: '' })).catch(() => ({ value: [], error: 'GitHub 评论读取失败，请重试。' })),
      this.demo ? issue.source : this.github.issue(repo, number).catch(() => issue.source),
      this.history(repo, number),
    ]);
    return { ...issue, source, comments: comments.value.map(comment => ({ ...comment, body: comment.body.replace(/\n\n<!-- triage:[a-f0-9-]+ -->$/i, '') })), commentsError: comments.error, history };
  }

  async history(repo: string, number?: number) {
    this.check(repo);
    const filter = number === undefined ? '' : ' AND number=$2';
    const { rows } = await this.pool.query('SELECT id,number,event,details,created_at FROM history WHERE repo=$1' + filter + ' ORDER BY id DESC LIMIT 100', number === undefined ? [repo] : [repo, number]);
    return rows;
  }

  private async log(client: PoolClient, issue: Issue, event: string, details: object = {}) {
    await client.query('INSERT INTO history(repo,number,event,details) VALUES ($1,$2,$3,$4)', [issue.repo, issue.number, event, details]);
  }

  private async options(repo: string, client: PoolClient): Promise<{ labels: string[]; assignees: string[] }> {
    const { rows } = await client.query('SELECT options FROM repos WHERE repo=$1', [repo]);
    return rows[0].options;
  }

  analyze(repo: string, number: number) {
    return this.locked(repo, number, async client => {
      const issue = await this.get(repo, number, client);
      const reanalyzingCompleted = issue.status === 'done';
      if (!reanalyzingCompleted) this.editable(issue);
      try {
        const [source, comments, options] = await Promise.all([
          this.demo ? issue.source : this.github.issue(repo, number),
          this.comments(issue),
          this.options(repo, client),
        ]);
        if (source.state !== 'open') throw new ConflictException('Issue 已关闭。');
        const [candidate] = await this.candidates(repo, source, client);
        const documents = this.agent.mode === 'model'
          ? await this.retrieveKnowledge(repo, [source.title, source.body.slice(0, 1000), comments.at(-1)?.body.slice(0, 500)].filter(Boolean).join('\n'), client)
          : [];
        const suggestion = await this.agent.analyze(source, comments, options, candidate ?? null, this.demo, documents);
        await client.query('BEGIN');
        try {
          await this.putSource(client, repo, source);
          await client.query(
            "UPDATE issues SET suggestion=$3,status='review',analysis_error=NULL,revision=revision+1," +
            'draft=CASE WHEN $4 THEN NULL ELSE draft END,plan=CASE WHEN $4 THEN NULL ELSE plan END WHERE repo=$1 AND number=$2',
            [repo, number, suggestion, reanalyzingCompleted],
          );
          await this.log(client, issue, reanalyzingCompleted ? '重新分析完成' : '分析完成', { actor: 'Agent', mode: this.agent.mode });
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
        return { ok: true };
      } catch (error) {
        const message = error instanceof Error ? error.message.slice(0, 300) : '分析失败。';
        await client.query('UPDATE issues SET analysis_error=$3 WHERE repo=$1 AND number=$2', [repo, number, message]);
        await this.log(client, issue, '分析失败', { actor: 'Agent', error: message });
        return { ok: false, message };
      }
    });
  }

  private editable(issue: Issue, revision?: number) {
    if (issue.status === 'done' || issue.plan) throw new ConflictException('该 Issue 已提交，请查看写回结果。');
    if (revision !== undefined && issue.revision !== revision) throw new ConflictException('已有更新，请刷新后重新确认。');
  }

  private validateOptions(draft: Draft, options: { labels: string[]; assignees: string[] }) {
    if (draft.labels.some(label => !options.labels.includes(label)) || (draft.assignee && !options.assignees.includes(draft.assignee))) {
      throw new BadRequestException('标签或负责人已变更，请同步仓库后重新选择。');
    }
  }

  save(repo: string, number: number, draft: Draft, revision: number) {
    return this.locked(repo, number, async client => {
      const issue = await this.get(repo, number, client);
      this.editable(issue, revision);
      this.validateOptions(draft, await this.options(repo, client));
      await client.query("UPDATE issues SET draft=$3,status='review',revision=revision+1 WHERE repo=$1 AND number=$2", [repo, number, draft]);
      await this.log(client, issue, '保存草稿', { actor: '维护者' });
      return { ok: true };
    });
  }

  submit(repo: string, number: number, draft: Draft, revision: number, sourceUpdated: string) {
    return this.locked(repo, number, async client => {
      const issue = await this.get(repo, number, client);
      this.editable(issue, revision);
      const source = this.demo ? issue.source : await this.github.issue(repo, number);
      if (source.state !== 'open' || source.updated !== sourceUpdated) throw new ConflictException('GitHub Issue 已变更，请刷新详情并重新确认。');
      this.validateOptions(draft, this.demo ? await this.options(repo, client) : await this.github.options(repo));
      const actions: NonNullable<Issue['plan']>['actions'] = [];
      if (draft.labels.length) actions.push({ type: 'labels', status: 'pending' });
      if (draft.assignee) actions.push({ type: 'assignee', status: 'pending' });
      if (draft.comment) actions.push({ type: 'comment', status: 'pending' });
      issue.plan = { id: randomUUID(), draft, actions };
      await client.query("UPDATE issues SET plan=$3,draft=$4,status='review',revision=revision+1 WHERE repo=$1 AND number=$2", [repo, number, issue.plan, draft]);
      await this.log(client, issue, '确认提交', { actor: '维护者' });
      return this.execute(client, issue);
    });
  }

  retry(repo: string, number: number) {
    return this.locked(repo, number, async client => {
      const issue = await this.get(repo, number, client);
      if (!issue.plan || issue.status === 'done') throw new ConflictException('没有待重试的操作。');
      if (!this.demo && (await this.github.issue(repo, number)).state !== 'open') throw new ConflictException('GitHub Issue 已关闭。');
      await this.log(client, issue, '重试写回', { actor: '维护者' });
      return this.execute(client, issue);
    });
  }

  private async execute(client: PoolClient, issue: Issue) {
    const plan = issue.plan!;
    const { repo, number } = issue;
    for (const action of plan.actions) {
      if (action.status === 'success') continue;
      try {
        if (this.demo) await this.demoWrite(client, issue, action.type);
        else if (action.type === 'labels') await this.github.write(repo, number, 'labels', { labels: plan.draft.labels });
        else if (action.type === 'assignee') {
          const assigned = await this.github.write(repo, number, 'assignees', { assignees: [plan.draft.assignee] });
          if (!assigned.assignees?.some((user: { login: string }) => user.login === plan.draft.assignee)) throw new Error('GitHub 未接受此负责人。');
        } else {
          const marker = '<!-- triage:' + plan.id + ' -->';
          const existing = (await this.github.comments(repo, number)).find(comment => comment.body.endsWith('\n\n' + marker));
          action.url = existing?.url ?? (await this.github.write(repo, number, 'comments', { body: plan.draft.comment + '\n\n' + marker })).html_url;
        }
        action.status = 'success';
        delete action.error;
      } catch (error) {
        action.status = 'failed';
        action.error = error instanceof Error ? error.message.slice(0, 300) : '写回失败。';
      }
      await client.query('UPDATE issues SET plan=$3 WHERE repo=$1 AND number=$2', [repo, number, plan]);
    }
    const ok = plan.actions.every(action => action.status === 'success');
    await client.query('UPDATE issues SET status=$3 WHERE repo=$1 AND number=$2', [repo, number, ok ? 'done' : 'review']);
    await this.log(client, issue, ok ? '写回完成' : '部分操作待重试', { actor: '维护者', actions: plan.actions });
    return { ok, actions: plan.actions };
  }

  private async demoWrite(client: PoolClient, issue: Issue, type: 'labels' | 'assignee' | 'comment') {
    const plan = issue.plan!;
    if (type === 'comment') {
      if (!issue.demo_comments.some(comment => comment.id === plan.id)) {
        issue.demo_comments.push({ id: plan.id, author: 'maintainer', body: plan.draft.comment, time: new Date().toISOString() });
      }
    } else if (type === 'labels') issue.source.labels = [...new Set([...issue.source.labels, ...plan.draft.labels])];
    else issue.source.assignees = [...new Set([...issue.source.assignees, plan.draft.assignee])];
    await client.query('UPDATE issues SET source=$3,demo_comments=$4 WHERE repo=$1 AND number=$2', [issue.repo, issue.number, issue.source, JSON.stringify(issue.demo_comments)]);
  }
}
