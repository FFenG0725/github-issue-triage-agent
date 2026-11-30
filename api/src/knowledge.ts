import type { KnowledgeChunk } from './domain';

export const maxKnowledgeFiles = 48;
const excludedFolders = /^(?:\.|node_modules$|vendor$|dist$|build$|coverage$|target$|out$|fixtures$)/i;
const documentation = /^(?:readme|changelog|contributing|architecture|faq|license)(?:\.|$)/i;
const textExtension = /\.(?:md|mdx|rst|txt|html?|css|scss|js|jsx|mjs|cjs|ts|tsx|vue|svelte|py|go|rs|java|kt|cs|sql|rb|php|swift)$/i;

export function knowledgeFileRank(path: string) {
  const parts = path.split('/');
  const name = parts.pop() ?? '';
  if (parts.some(part => excludedFolders.test(part)) || /^(?:\.|.*(?:secrets?|credentials?|private[-_]?key|\.min\.))/i.test(name)) return -1;
  if (documentation.test(name)) return 0;
  if (!textExtension.test(name)) return -1;
  return /\.(?:md|mdx|rst|txt)$/i.test(name) ? 1 : 2;
}

const credential = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16})\b|(?:password|secret|token|api[_-]?key)\s*[:=]\s*["'][^"'\r\n]{8,}["']/i;

export function splitKnowledgeFile(repo: string, commit: string, path: string, text: string): KnowledgeChunk[] {
  if (text.includes('\0') || text.includes('\uFFFD') || credential.test(text)) return [];
  const lines = text.split(/\r?\n/);
  const encodedPath = path.split('/').map(encodeURIComponent).join('/');
  const url = 'https://github.com/' + repo + '/blob/' + commit + '/' + encodedPath;
  const chunks: KnowledgeChunk[] = [];
  for (let offset = 0; offset < lines.length;) {
    let end = offset;
    let length = 0;
    while (end < lines.length && end - offset < 32 && (end === offset || length + lines[end].length < 1500)) {
      length += lines[end].length + 1;
      end++;
    }
    const content = lines.slice(offset, end).join('\n').trim();
    // Long generated or minified lines are split without losing their source line number.
    for (let position = 0; position < content.length; position += 1500) {
      chunks.push({ path, start: offset + 1, end, text: content.slice(position, position + 1500), url: url + '#L' + (offset + 1) + '-L' + end });
    }
    offset = end;
  }
  return chunks;
}
