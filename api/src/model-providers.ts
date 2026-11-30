import { BadGatewayException, BadRequestException } from '@nestjs/common';
import { ChatAnthropic } from '@langchain/anthropic';
import { ChatDeepSeek } from '@langchain/deepseek';
import { ChatOpenAI } from '@langchain/openai';
import { z } from 'zod';
import type { AgentCredential } from './identity';
import { compatibleBaseUrl, providerFetch } from './provider-network';
import { identifyProvider, providerOptions, type AgentProvider } from './provider-options';

const endpoints = {
  deepseek: 'https://api.deepseek.com',
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  xai: 'https://api.x.ai/v1',
  qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  moonshot: 'https://api.moonshot.cn/v1',
  siliconflow: 'https://api.siliconflow.cn/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  groq: 'https://api.groq.com/openai/v1',
} satisfies Record<Exclude<AgentProvider, 'custom'>, string>;

const modelEntry = z.object({
  id: z.string().min(1).max(200),
  name: z.string().max(200).nullish(),
  display_name: z.string().max(200).nullish(),
  architecture: z.object({ input_modalities: z.array(z.string()).optional(), output_modalities: z.array(z.string()).optional() }).nullish(),
  active: z.boolean().optional(),
});
const modelList = z.object({ data: z.array(z.unknown()) });

const defaultModels: Partial<Record<AgentProvider, RegExp>> = {
  deepseek: /^deepseek-flash$/,
  openai: /^gpt-5-mini$|^gpt-4\.1-mini$|^gpt-4o-mini$/,
  anthropic: /haiku/,
  gemini: /flash(?!.*preview|.*experimental|.*image)/,
  xai: /^grok-.*fast-non-reasoning$/,
  qwen: /^qwen-plus$/,
  moonshot: /^moonshot-v1-8k$/,
  openrouter: /^openai\/gpt-4o-mini$/,
};

type ConnectProvider = { apiKey: string; provider?: AgentProvider; baseURL?: string };

export async function discoverModels(input: ConnectProvider, current?: AgentCredential, defaultDeepSeek?: string): Promise<AgentCredential> {
  const provider = input.provider ?? identifyProvider(input.apiKey);
  if (!provider) throw new BadRequestException('此 Key 的格式无法区分厂商，请选择服务商后重试。');
  const baseURL = provider === 'custom' ? compatibleBaseUrl(input.baseURL) : endpoints[provider];
  const name = providerOptions[provider];
  const request = providerFetch(baseURL, provider === 'custom');
  const auth = provider === 'anthropic'
    ? { 'x-api-key': input.apiKey, 'anthropic-version': '2023-06-01' }
    : { Authorization: 'Bearer ' + input.apiKey };
  const path = provider === 'anthropic' ? '/models?limit=100' : provider === 'siliconflow' ? '/models?type=text&sub_type=chat' : '/models';
  const signal = AbortSignal.timeout(12000);

  async function get(pathname: string) {
    const headers = new Headers({ Accept: 'application/json' });
    for (const [key, value] of Object.entries(auth)) if (value) headers.set(key, value);
    let response: Response;
    try { response = await request(baseURL + pathname, { headers, signal }); }
    catch { throw new BadGatewayException('无法连接 ' + name + '，请检查接口地址或稍后重试。'); }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 401 || response.status === 403) {
        throw new BadRequestException(name + ' 拒绝了这个 API Key，请检查厂商、Key 和 API 权限。');
      }
      if (response.status === 404 || response.status === 405) {
        throw new BadRequestException('该接口没有提供模型列表，请确认 Base URL 指向支持 GET /models 的接口。');
      }
      throw new BadGatewayException(name + ' 的模型列表暂时不可用，请稍后重试。');
    }
    return response;
  }

  // OpenRouter can return a model catalog even if the key is invalid.
  if (provider === 'openrouter') await (await get('/key')).body?.cancel();
  const response = await get(provider === 'openrouter' ? '/models/user' : path);
  const result = modelList.safeParse(await response.json().catch(() => null));
  if (!result.success) throw new BadGatewayException(name + ' 返回的模型列表格式不受支持。');
  const models = new Map<string, { id: string; name: string }>();
  for (const raw of result.data.data) {
    const parsed = modelEntry.safeParse(raw);
    if (!parsed.success) continue;
    const item = parsed.data;
    const id = provider === 'gemini' ? item.id.replace(/^models\//, '') : item.id;
    if (!id || item.active === false || (item.architecture?.input_modalities && !item.architecture.input_modalities.includes('text')) ||
        (item.architecture?.output_modalities && !item.architecture.output_modalities.includes('text'))) continue;
    if (provider === 'openai' && (!/^(gpt-|chatgpt-|o[1-9])/.test(id) || /search-preview/.test(id))) continue;
    if (provider === 'gemini' && !id.startsWith('gemini-')) continue;
    if ((provider === 'groq' && id.startsWith('groq/compound')) || id.endsWith(':online')) continue;
    if (/(?:^|[-/:])(embedding|embed|rerank|moderation|tts|stt|whisper|transcribe|transcription|audio|realtime|image|imagen|video|veo|speech|instruct|codex|guard|safeguard)(?:[-/:]|$)/i.test(id)) continue;
    models.set(id, { id, name: item.display_name?.trim() || item.name?.trim() || id });
    if (models.size >= 500) break;
  }
  const available = [...models.values()];
  if (!available.length) throw new BadGatewayException(name + ' 未返回可用于文字对话的模型。');
  const preferred = current?.provider === provider && current.baseURL === baseURL
    ? current.model.id : provider === 'deepseek' ? defaultDeepSeek : undefined;
  const model = models.get(preferred ?? '') ?? available.find(item => defaultModels[provider]?.test(item.id)) ?? available[0];
  return { provider, baseURL, apiKey: input.apiKey, model, models: available };
}

export function createChatModel(credential: Omit<AgentCredential, 'models' | 'baseURL'> & { baseURL?: string }, structured: boolean) {
  const { provider, apiKey, model } = credential;
  const baseURL = provider === 'custom' ? compatibleBaseUrl(credential.baseURL) : endpoints[provider];
  const fetch = providerFetch(baseURL, provider === 'custom');
  const options = { apiKey, model: model.id, maxTokens: structured ? 1500 : 2400, maxRetries: 0 };
  if (provider === 'deepseek') {
    return new ChatDeepSeek({
      ...options, timeout: 25000, configuration: { baseURL, fetch },
      modelKwargs: { thinking: { type: 'disabled' }, ...(structured ? { response_format: { type: 'json_object' } } : {}) },
    });
  }
  if (provider === 'anthropic') {
    return new ChatAnthropic({ ...options, clientOptions: { baseURL: new URL(baseURL).origin, fetch, timeout: 25000 } });
  }
  return new ChatOpenAI({
    ...options, timeout: 25000, configuration: { baseURL, fetch }, useResponsesApi: false, streamUsage: false,
  });
}
