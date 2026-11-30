import type { Metadata } from 'next';
import { AgentChat } from './chat';

export const metadata: Metadata = { title: 'Agent 对话 · Issue 分诊台' };

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const repo = typeof params.repo === 'string' ? params.repo : '';
  const number = typeof params.issue === 'string' && /^\d+$/.test(params.issue) ? Number(params.issue) : 0;
  return <AgentChat key={repo + '/' + number} initialRepo={repo} initialNumber={Number.isSafeInteger(number) ? number : 0}/>;
}
