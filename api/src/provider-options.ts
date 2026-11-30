export const providerOptions = {
  deepseek: 'DeepSeek',
  openai: 'OpenAI',
  anthropic: 'Anthropic（Claude）',
  gemini: 'Google Gemini',
  xai: 'xAI（Grok）',
  qwen: '通义千问（阿里云百炼）',
  moonshot: 'Moonshot（Kimi）',
  siliconflow: '硅基流动',
  openrouter: 'OpenRouter',
  groq: 'Groq',
  custom: '自定义 OpenAI 兼容接口',
} as const;

export type AgentProvider = keyof typeof providerOptions;

export function identifyProvider(apiKey: string): AgentProvider | undefined {
  if (apiKey.startsWith('sk-ant-')) return 'anthropic';
  if (apiKey.startsWith('sk-or-v1-')) return 'openrouter';
  if (/^sk-(proj|svcacct)-/.test(apiKey)) return 'openai';
  if (/^AIza[\w-]+$/.test(apiKey)) return 'gemini';
  if (apiKey.startsWith('xai-')) return 'xai';
  if (apiKey.startsWith('gsk_')) return 'groq';
  return undefined;
}
