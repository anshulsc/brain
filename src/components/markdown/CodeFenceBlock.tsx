import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';

import {
  languageBadgeDot,
  resolveFenceLanguage,
  tokenClassName,
  tokenizeDocument,
  type CodeLanguage,
} from '@/features/agents/editor/syntaxHighlight';
import { cx } from '@/core/utils/cx';

function renderHighlightedCode(
  lines: readonly string[],
  lang: CodeLanguage,
  allowLineNums: boolean,
): ReactNode {
  const showLineNums = allowLineNums && lines.length > 2;
  if (lang === 'plain' || lines.length > 800) {
    if (!showLineNums) return lines.join('\n');
    return lines.map((line, idx) => (
      <span key={idx} className="flex">
        <span
          aria-hidden
          className="mr-3 inline-block w-7 shrink-0 text-right text-[10px] text-ink-faint/60 select-none tnum"
        >
          {String(idx + 1)}
        </span>
        <span className="min-w-0 flex-1">{line || ' '}</span>
      </span>
    ));
  }
  const tokenized = tokenizeDocument(lines, lang);
  return tokenized.map((tokens, idx) => (
    <span key={idx} className="flex">
      {showLineNums && (
        <span
          aria-hidden
          className="mr-3 inline-block w-7 shrink-0 text-right text-[10px] text-ink-faint/60 select-none tnum"
        >
          {String(idx + 1)}
        </span>
      )}
      <span className="min-w-0 flex-1">
        {tokens.length === 0
          ? ' '
          : tokens.map((tok, ti) => (
              <span key={ti} className={tokenClassName(tok.kind)}>
                {tok.text}
              </span>
            ))}
        {tokens.length === 1 && tokens[0]?.text === '' ? ' ' : null}
      </span>
    </span>
  ));
}

export const CodeFenceBlock = memo(function CodeFenceBlock({
  rawLang,
  code,
  claudeStyle,
}: {
  rawLang: string;
  code: string;
  claudeStyle: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const lang = useMemo(() => resolveFenceLanguage(rawLang), [rawLang]);
  const lines = useMemo(() => code.split('\n'), [code]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const renderedBody = useMemo(() => {
    if (lang.id === 'diff') {
      return lines.map((line, idx) => (
        <span
          key={idx}
          className={cx(
            'block rounded-xs px-1',
            line.startsWith('+') && !line.startsWith('+++')
              ? 'bg-positive/12 text-positive'
              : line.startsWith('-') && !line.startsWith('---')
                ? 'bg-negative/12 text-negative'
                : line.startsWith('@@')
                  ? 'bg-accent/12 text-accent'
                  : 'text-ink-lo',
          )}
        >
          {line || ' '}
        </span>
      ));
    }
    return renderHighlightedCode(lines, lang.id, !claudeStyle);
  }, [claudeStyle, lang.id, lines]);

  const copy = (): void => {
    void navigator.clipboard
      .writeText(code)
      .then(() => {
        if (!mountedRef.current) return;
        setCopied(true);
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null;
          setCopied(false);
        }, 1400);
      })
      .catch(() => undefined);
  };

  return (
    <div
      className={cx(
        'my-1 overflow-hidden border font-sans',
        claudeStyle ? 'rounded-xl border-hair/85 bg-base/95' : 'rounded-sm border-hair bg-inset/85',
      )}
    >
      <div
        className={cx(
          'flex items-center justify-between gap-2 border-b px-3 py-1.5',
          claudeStyle ? 'border-hair/70 bg-raised/45' : 'border-hair bg-base/80',
        )}
      >
        <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-ink-faint">
          {!claudeStyle && (
            <span className={cx('size-1.5 rounded-full', languageBadgeDot(lang.id))} aria-hidden />
          )}
          <span className={cx('font-medium', claudeStyle ? 'text-ink-lo' : 'text-ink-hi')}>
            {claudeStyle ? lang.label.toLowerCase() : lang.label}
          </span>
          {!claudeStyle && (
            <span className="text-[10px] text-ink-faint tnum">
              · {String(lines.length)} {lines.length === 1 ? 'line' : 'lines'}
            </span>
          )}
        </span>
        <button
          type="button"
          onClick={copy}
          className="inline-flex items-center gap-1 rounded-xs px-1.5 py-0.5 font-sans text-[11px] text-ink-faint transition-colors hover:bg-raised hover:text-ink-hi"
        >
          {copied ? (
            <Check size={11} className="text-positive" aria-hidden />
          ) : (
            <Copy size={11} aria-hidden />
          )}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre
        className={cx(
          'overflow-x-auto font-mono',
          claudeStyle ? 'px-4 py-3 text-[12.5px] leading-[1.6]' : 'px-3 py-2.5 text-2xs leading-5',
        )}
      >
        <code>{renderedBody}</code>
      </pre>
    </div>
  );
});
