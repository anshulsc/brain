import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Hash, Search, WrapText, X } from 'lucide-react';
import { useVirtualizer } from '@tanstack/react-virtual';

import { cx } from '@/core/utils/cx';
import {
  classifyTerminalLine,
  hasAnsiCodes,
  parseAnsiLine,
  type TerminalLineTone,
} from './terminalAnsi';

const TONE_CLASS: Record<TerminalLineTone, string> = {
  plain: 'text-ink',
  prompt: 'font-semibold text-accent',
  pass: 'text-positive',
  error: 'bg-negative/10 text-negative',
  warn: 'bg-warning/8 text-warning',
  'diff-add': 'bg-positive/12 text-positive',
  'diff-del': 'bg-negative/12 text-negative',
  'diff-hunk': 'bg-accent/12 text-accent',
  meta: 'text-area-career',
};

const FILE_LINE_RE = /((?:[\w.-]+\/)+[\w.-]+\.[A-Za-z0-9]+(?::\d+(?::\d+)?)?)/g;

function renderPlainSemanticLine(line: string, tone: TerminalLineTone) {
  if (tone === 'prompt') {
    const match = /^(\s*(?:\$|❯|➜|>)\s+)(.*)$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      return (
        <>
          <span className="font-semibold text-accent">{match[1]}</span>
          <span className="font-medium text-ink-hi">{match[2]}</span>
        </>
      );
    }
  }
  if (tone !== 'plain' && tone !== 'meta') return line;
  // Highlight file paths with optional :line:col in cerulean so stack traces & logs pop.
  const parts: (string | { path: string; key: number })[] = [];
  let last = 0;
  let k = 0;
  for (const m of line.matchAll(FILE_LINE_RE)) {
    const idx = m.index;
    if (idx > last) parts.push(line.slice(last, idx));
    parts.push({ path: m[0], key: k++ });
    last = idx + m[0].length;
  }
  if (parts.length === 0) return line;
  if (last < line.length) parts.push(line.slice(last));
  return parts.map((p, i) =>
    typeof p === 'string' ? (
      <span key={i}>{p}</span>
    ) : (
      <span
        key={`p_${String(p.key)}`}
        className="text-area-career underline decoration-area-career/30 underline-offset-2"
      >
        {p.path}
      </span>
    ),
  );
}

interface Props {
  output: string;
  label?: string;
  live?: boolean;
  emptyText?: string;
  maxHeightClass?: string;
  headerExtra?: React.ReactNode;
}

export function TerminalOutputView({
  output,
  label = 'Terminal',
  live = false,
  emptyText = 'No output captured yet.',
  maxHeightClass = 'max-h-80',
  headerExtra,
}: Props) {
  const [filter, setFilter] = useState('');
  const [showFilter, setShowFilter] = useState(false);
  const [wrap, setWrap] = useState(true);
  const [showLineNumbers, setShowLineNumbers] = useState(true);
  const [copied, setCopied] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const rawLines = useMemo(
    () => (output ? output.replace(/\r\n?/g, '\n').split('\n') : []),
    [output],
  );

  const visibleLines = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const mapped = rawLines.map((text, idx) => ({ num: idx + 1, text }));
    return q ? mapped.filter((l) => l.text.toLowerCase().includes(q)) : mapped;
  }, [filter, rawLines]);

  // eslint-disable-next-line react-hooks/incompatible-library -- Row methods are consumed in this render only.
  const virtualizer = useVirtualizer({
    count: visibleLines.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 20,
    getItemKey: (index) => visibleLines[index]?.num ?? index,
    overscan: 12,
  });

  useEffect(() => {
    if (!live || !scrollRef.current) return;
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [live, output]);

  const copyAll = (): void => {
    if (!output) return;
    void navigator.clipboard
      .writeText(output)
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
    <div className="flex flex-col overflow-hidden rounded-sm border border-hair bg-void">
      {/* Terminal Chrome Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hair bg-base/90 px-2.5 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden
            className={cx(
              'size-2 shrink-0 rounded-full',
              live ? 'animate-pulse bg-positive' : output ? 'bg-area-career' : 'bg-ink-faint/50',
            )}
          />
          <span className="truncate font-mono text-2xs font-medium text-ink-hi">{label}</span>
          {rawLines.length > 0 && (
            <span className="shrink-0 font-mono text-[10px] text-ink-faint tnum">
              {String(visibleLines.length)}
              {filter.trim() ? `/${String(rawLines.length)}` : ''} lines
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {headerExtra}
          <button
            type="button"
            title="Filter terminal output"
            aria-label="Filter terminal output"
            onClick={() => {
              setShowFilter((v) => !v);
            }}
            className={cx(
              'grid size-6 place-items-center rounded-xs transition-colors',
              showFilter || filter
                ? 'bg-raised text-ink-hi'
                : 'text-ink-faint hover:bg-raised hover:text-ink-hi',
            )}
          >
            <Search size={11} aria-hidden />
          </button>
          <button
            type="button"
            title={showLineNumbers ? 'Hide line numbers' : 'Show line numbers'}
            aria-label="Toggle line numbers"
            onClick={() => {
              setShowLineNumbers((v) => !v);
            }}
            className={cx(
              'grid size-6 place-items-center rounded-xs transition-colors',
              showLineNumbers
                ? 'bg-raised text-ink-hi'
                : 'text-ink-faint hover:bg-raised hover:text-ink-hi',
            )}
          >
            <Hash size={11} aria-hidden />
          </button>
          <button
            type="button"
            title={wrap ? 'Disable word wrap' : 'Enable word wrap'}
            aria-label="Toggle wrap"
            onClick={() => {
              setWrap((v) => !v);
            }}
            className={cx(
              'grid size-6 place-items-center rounded-xs transition-colors',
              wrap ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:bg-raised hover:text-ink-hi',
            )}
          >
            <WrapText size={11} aria-hidden />
          </button>
          {output && (
            <button
              type="button"
              onClick={copyAll}
              className="inline-flex h-6 items-center gap-1 rounded-xs px-1.5 font-sans text-[11px] text-ink-faint hover:bg-raised hover:text-ink-hi"
            >
              {copied ? (
                <Check size={11} className="text-positive" aria-hidden />
              ) : (
                <Copy size={11} aria-hidden />
              )}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          )}
        </div>
      </div>

      {showFilter && (
        <div className="flex items-center gap-1.5 border-b border-hair bg-inset/70 px-2.5 py-1">
          <Search size={11} className="shrink-0 text-ink-faint" aria-hidden />
          <input
            type="text"
            autoFocus
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
            }}
            placeholder="Filter lines…"
            className="min-w-0 flex-1 bg-transparent font-mono text-2xs text-ink-hi placeholder:text-ink-faint focus:outline-none"
          />
          {filter && (
            <button
              type="button"
              aria-label="Clear terminal filter"
              onClick={() => {
                setFilter('');
              }}
              className="text-ink-faint hover:text-ink-hi"
            >
              <X size={11} aria-hidden />
            </button>
          )}
        </div>
      )}

      {/* ANSI + Semantic Colored Lines */}
      <div
        ref={scrollRef}
        className={cx(
          'overflow-auto py-2 font-mono text-2xs leading-5',
          maxHeightClass,
          wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre',
        )}
      >
        {visibleLines.length === 0 ? (
          <p className="px-3 py-2 text-ink-faint">{filter ? 'No matching lines.' : emptyText}</p>
        ) : (
          <div
            className="relative w-full"
            style={{ height: `${String(virtualizer.getTotalSize())}px` }}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const line = visibleLines[virtualRow.index];
              if (!line) return null;
              const { num, text } = line;
              const ansi = hasAnsiCodes(text);
              const tone = ansi ? 'plain' : classifyTerminalLine(text);
              return (
                <div
                  key={virtualRow.key}
                  ref={virtualizer.measureElement}
                  data-index={virtualRow.index}
                  className={cx(
                    'absolute left-0 top-0 flex w-full items-start gap-2.5 px-2.5 hover:bg-raised/40',
                    !ansi && TONE_CLASS[tone],
                  )}
                  style={{ transform: `translateY(${String(virtualRow.start)}px)` }}
                >
                  {showLineNumbers && (
                    <span className="w-7 shrink-0 select-none text-right text-[10px] text-ink-faint/65 tnum">
                      {String(num)}
                    </span>
                  )}
                  <span className="min-w-0 flex-1">
                    {ansi
                      ? parseAnsiLine(text).map((seg, si) => (
                          <span
                            key={si}
                            className={cx(
                              seg.style.fg ?? 'text-ink',
                              seg.style.bg,
                              seg.style.bold && 'font-semibold',
                              seg.style.dim && 'opacity-65',
                              seg.style.italic && 'italic',
                              seg.style.underline && 'underline underline-offset-2',
                            )}
                          >
                            {seg.text}
                          </span>
                        ))
                      : renderPlainSemanticLine(text || ' ', tone)}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
