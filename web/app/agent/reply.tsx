import { memo } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remend, { isWithinCodeBlock } from 'remend';

const components: Components = {
  h1: 'h2',
  h2: 'h2',
  h3: 'h3',
  table: ({ children }) => <div className="chat-table" tabIndex={0}><table>{children}</table></div>,
  a: ({ href, children }) => href
    ? <a href={href} target="_blank" rel="noreferrer">{children}</a>
    : <span>{children}</span>,
};

export const ReplyMarkdown = memo(function ReplyMarkdown({ content, streaming }: { content: string; streaming: boolean }) {
  // Older replies can contain a space before the closing bold delimiter in a section label.
  const markdown = content.replace(/^( {0,3})\*\*([^*\r\n]+?\S)[ \t]+\*\*(?=\s|$)/gm,
    (match, indent: string, label: string, offset: number) =>
      isWithinCodeBlock(content, offset + indent.length) ? match : `${indent}**${label}**`);

  return <div className="chat-markdown">
    <Markdown components={components} remarkPlugins={[remarkGfm]} skipHtml disallowedElements={['img']}>
      {streaming ? remend(markdown, { katex: false, singleTilde: false }) : markdown}
    </Markdown>
  </div>;
});

export function createReplyReveal(onText: (text: string) => void, signal: AbortSignal) {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const characters: string[] = [];
  let visible = '';
  let index = 0;
  let timer: number | undefined;
  let onFinished: (() => void) | undefined;

  function reveal() {
    timer = undefined;
    const remaining = characters.length - index;
    if (remaining) {
      // Catch up quickly if several tokens arrive together, with no added motion in the background.
      const count = reducedMotion.matches || document.hidden ? remaining : Math.max(1, Math.ceil(remaining / 9));
      visible += characters.slice(index, index + count).join('');
      index += count;
      onText(visible);
    }
    if (index < characters.length) timer = window.setTimeout(reveal, 16);
    else onFinished?.();
  }

  function append(text: string) {
    if (signal.aborted) return;
    characters.push(...Array.from(characters.length ? text : text.trimStart()));
    if (timer === undefined && index < characters.length) timer = window.setTimeout(reveal, 16);
  }

  signal.addEventListener('abort', () => {
    window.clearTimeout(timer);
    onFinished?.();
  }, { once: true });

  return {
    append,
    finish(content: string) {
      if (!characters.length) append(content);
      if (signal.aborted || index === characters.length) return Promise.resolve();
      return new Promise<void>(resolve => { onFinished = resolve; });
    },
  };
}
