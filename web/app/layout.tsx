import type { Metadata } from 'next';
import '@fontsource-variable/instrument-sans';
import { WorkspaceShell } from './header';
import './globals.css';

export const metadata: Metadata = { title: 'Issue 分诊台', description: 'GitHub Issue 分诊 Agent 工作台' };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="zh-CN"><body><WorkspaceShell>{children}</WorkspaceShell></body></html>;
}
