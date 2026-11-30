import { BadGatewayException, Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConsistencyLevelEnum, DataType, MilvusClient, type FieldType, type ResStatus } from '@zilliz/milvus2-sdk-node';
import { embedding, type KnowledgeChunk, type Source } from './domain';

const collection = 'triage_issues_v1';
const knowledgeCollection = 'triage_repo_knowledge_v1';
const vectorize = (source: Source) => embedding(source.title + '\n' + source.title + '\n' + source.body.slice(0, 12000));

@Injectable()
export class Vectors implements OnModuleDestroy {
  private client?: MilvusClient;
  private readonly setup = new Map<string, Promise<MilvusClient>>();

  onModuleDestroy() { this.client?.closeConnection(); }

  private assert(result: ResStatus) {
    if (result.error_code !== 'Success') throw new Error(result.reason || 'Milvus operation failed');
  }

  private connection(collectionName = collection) {
    const existing = this.setup.get(collectionName);
    if (existing) return existing;
    const pending = this.initialize(collectionName).catch(() => {
      this.setup.delete(collectionName);
      throw new BadGatewayException('Milvus 暂不可用，请检查服务后重试。');
    });
    this.setup.set(collectionName, pending);
    return pending;
  }

  private async initialize(collection_name: string) {
    const client = this.client ??= new MilvusClient({ address: process.env.MILVUS_ADDRESS || '127.0.0.1:19518', timeout: 8000 });
    const lookupFields: FieldType[] = collection_name === collection
      ? [{ name: 'issue_number', data_type: DataType.Int64 }]
      : [
        { name: 'revision', data_type: DataType.VarChar, max_length: 36 },
        { name: 'ordinal', data_type: DataType.Int64 },
      ];
    const exists = await client.hasCollection({ collection_name });
    this.assert(exists.status);
    if (!exists.value) {
      this.assert(await client.createCollection({
        collection_name,
        consistency_level: 'Strong',
        fields: [
          { name: 'id', data_type: DataType.VarChar, is_primary_key: true, max_length: 256 },
          { name: 'repo', data_type: DataType.VarChar, max_length: 220 },
          ...lookupFields,
          { name: 'vector', data_type: DataType.FloatVector, dim: 384 },
        ],
      }));
    }
    const index = await client.listIndexes({ collection_name });
    if (index.status.error_code !== 'IndexNotExist') this.assert(index.status);
    if (!index.indexes.length) this.assert(await client.createIndex({
      collection_name, field_name: 'vector', index_type: 'AUTOINDEX', metric_type: 'COSINE',
    }));
    this.assert(await client.loadCollectionSync({ collection_name }));
    return client;
  }

  async index(repo: string, sources: Source[]) {
    try {
      const client = await this.connection();
      for (let offset = 0; offset < sources.length; offset += 128) {
        const data = sources.slice(offset, offset + 128).map(source => ({
          id: repo + '#' + source.number, repo, issue_number: source.number, vector: vectorize(source),
        }));
        this.assert((await client.upsert({ collection_name: collection, data })).status);
      }
    } catch { throw new BadGatewayException('Issue 已保存在 PostgreSQL，Milvus 索引更新失败。请检查 Milvus 后重新同步。'); }
  }

  async search(repo: string, source: Source) {
    try {
      const client = await this.connection();
      const result = await client.search({
        collection_name: collection, data: vectorize(source), anns_field: 'vector', limit: 4,
        filter: 'repo == ' + JSON.stringify(repo) + ' and issue_number != ' + source.number,
        output_fields: ['issue_number'], consistency_level: ConsistencyLevelEnum.Strong,
      });
      this.assert(result.status);
      return result.results.map(row => ({ number: Number(row.issue_number), score: Number(row.score) }))
        .filter(row => Number.isSafeInteger(row.number) && row.score >= 0.4);
    } catch { throw new BadGatewayException('Milvus 检索失败，请检查服务后重试。'); }
  }

  async indexKnowledge(repo: string, revision: string, chunks: KnowledgeChunk[]) {
    if (!chunks.length) return;
    const client = await this.connection(knowledgeCollection);
    for (let offset = 0; offset < chunks.length; offset += 128) {
      const data = chunks.slice(offset, offset + 128).map((chunk, index) => ({
        id: revision + ':' + (offset + index), repo, revision, ordinal: offset + index,
        vector: embedding(chunk.path.replace(/[\/_.-]/g, ' ') + '\n' + chunk.text),
      }));
      this.assert((await client.upsert({ collection_name: knowledgeCollection, data })).status);
    }
  }

  async searchKnowledge(repo: string, revision: string, query: string) {
    const client = await this.connection(knowledgeCollection);
    const result = await client.search({
      collection_name: knowledgeCollection, data: embedding(query), anns_field: 'vector', limit: 6,
      filter: this.knowledgeFilter(repo, revision), output_fields: ['ordinal'], consistency_level: ConsistencyLevelEnum.Strong,
    });
    this.assert(result.status);
    return result.results.filter(row => Number(row.score) >= 0.22).map(row => Number(row.ordinal));
  }

  async deleteKnowledge(repo: string, revision: string) {
    const client = await this.connection(knowledgeCollection);
    this.assert((await client.delete({ collection_name: knowledgeCollection, filter: this.knowledgeFilter(repo, revision) })).status);
  }

  private knowledgeFilter(repo: string, revision: string) {
    return 'repo == ' + JSON.stringify(repo) + ' and revision == ' + JSON.stringify(revision);
  }
}
