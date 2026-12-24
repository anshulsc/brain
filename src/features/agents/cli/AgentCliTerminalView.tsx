import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ArrowDown,
  ArrowDownToLine,
  Check,
  Copy,
  Hash,
  Search,
  Shield,
  Terminal,
  WrapText,
  X,
} from 'lucide-react';

import { ProviderIcon } from '@/components/icons/AgentIcons';
import type { AiCliAgentInfo } from '@/core/desktop/aiBridge';
import type { OrchDispatch, OrchTask } from '@/core/desktop/orchestrationBridge';
import { cx } from '@/core/utils/cx';
import {
  formatCliInvocation,
  permissionBadgeClass,
  permissionMeta,
  statusLabel,
} from '../studio/agentMeta';
import {
  classifyTerminalLine,
  hasAnsiCodes,
  createAgentStreamIncrementalParser,
  parseAnsiLine,
  type AgentStreamItem,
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

function formatEventCliLine(item: AgentStreamItem): {
  badge: string;
  badgeClass: string;
  text: string;
} {
  switch (item.kind) {
    case 'init':
      return {
        badge: 'INIT',
        badgeClass: 'bg-area-career/15 text-area-career',
        text: item.meta ?? item.title,
      };
    case 'thinking':
      return {
        badge: 'THINK',
        badgeClass: 'bg-area-culture/15 text-area-culture',
        text: item.body ?? item.title,
      };
    case 'tool_use':
      return {
        badge: item.title.toUpperCase().slice(0, 10),
        badgeClass:
          item.toolCategory === 'agent'
            ? 'bg-area-culture/15 text-area-culture'
            : item.toolCategory === 'shell'
              ? 'bg-warning/15 text-warning'
              : item.toolCategory === 'edit'
                ? 'bg-positive/15 text-positive'
                : item.toolCategory === 'read'
                  ? 'bg-area-career/15 text-area-career'
                  : 'bg-area-research/15 text-area-research',
        text: item.body
          ? item.toolCategory === 'shell'
            ? `$ ${item.body}`
            : item.body
          : item.title,
      };
    case 'tool_result':
      return {
        badge: item.isError ? 'ERR' : 'OUT',
        badgeClass: item.isError ? 'bg-negative/15 text-negative' : 'bg-raised text-ink-lo',
        text: item.body || item.title,
      };
    case 'assistant':
      return { badge: 'REPLY', badgeClass: 'bg-accent/15 text-accent', text: item.title };
    case 'usage':
      return {
        badge: 'DONE',
        badgeClass: 'bg-positive/15 text-positive',
        text: item.meta ?? item.title,
      };
    case 'error':
      return {
        badge: 'ERROR',
        badgeClass: 'bg-negative/20 text-negative',
        text: item.body ?? item.title,
      };
    default:
      return { badge: 'LOG', badgeClass: 'bg-raised text-ink-faint', text: item.title };
  }
}

interface Props {
  task: OrchTask;
  dispatch: OrchDispatch | null;
  agentInfo: AiCliAgentInfo | null;
  output: string;
  cwdLabel: string;
}

/**
 * Full-height CLI Terminal view for an active or completed Agent Session.
 * Displays the real binary/version/flags banner, live ANSI/NDJSON output,
 * Structured vs Raw toggle, search filter, and smart auto-scroll lock.
 */
export function AgentCliTerminalView({ task, dispatch, agentInfo, output, cwdLabel }: Props) {
  const [formatMode, setFormatMode] = useState<'cli' | 'raw'>('cli');
  const [autoFollow, setAutoFollow] = useState(true);
  const [pinnedBottom, setPinnedBottom] = useState(true);
  const [wrap, setWrap] = useState(true);
  const [showLineNumbers, setShowLineNumbers] = useState(true);
  const [showFilter, setShowFilter] = useState(false);
  const [filter, setFilter] = useState('');
  const [copied, setCopied] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const followRafRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  const activeStatus = dispatch?.status ?? task.status;
  const isLive =
    activeStatus === 'running' || activeStatus === 'starting' || activeStatus === 'dispatched';
  const binary = agentInfo?.binary ?? task.agentId;
  const cliVersion = agentInfo?.version ?? null;
  const invocation = useMemo(
    () => formatCliInvocation(task, dispatch, binary),
    [binary, dispatch, task],
  );
  const [parseIncremental] = useState(createAgentStreamIncrementalParser);
  const parsed = useMemo(() => parseIncremental(output), [output, parseIncremental]);
  const rawLines = useMemo(
    () => (output ? output.replace(/\r\n?/g, '\n').split('\n') : []),
    [output],
  );

  const effectiveMode = formatMode === 'cli' && parsed.isStructured ? 'cli' : 'raw';
  const needle = filter.trim().toLowerCase();

  const filteredItems = useMemo(() => {
    if (!needle) return parsed.items;
    return parsed.items.filter(
      (it) =>
        it.title.toLowerCase().includes(needle) ||
        (it.body?.toLowerCase().includes(needle) ?? false) ||
        (it.meta?.toLowerCase().includes(needle) ?? false),
    );
  }, [needle, parsed.items]);

  const filteredRawLines = useMemo(() => {
    const mapped = rawLines.map((text, idx) => ({ num: idx + 1, text }));
    return needle ? mapped.filter((l) => l.text.toLowerCase().includes(needle)) : mapped;
  }, [needle, rawLines]);

  // eslint-disable-next-line react-hooks/incompatible-library -- Row methods are consumed in this render only.
  const virtualizer = useVirtualizer({
    count: effectiveMode === 'cli' ? filteredItems.length : filteredRawLines.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => (effectiveMode === 'cli' ? 28 : 20),
    overscan: 12,
  });

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    setPinnedBottom(true);
  }, []);

  const scheduleScrollToBottom = useCallback(() => {
    if (followRafRef.current !== null) window.cancelAnimationFrame(followRafRef.current);
    followRafRef.current = window.requestAnimationFrame(() => {
      followRafRef.current = null;
      scrollToBottom();
    });
  }, [scrollToBottom]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (followRafRef.current !== null) window.cancelAnimationFrame(followRafRef.current);
    };
  }, []);

  useEffect(() => {
    if (!autoFollow || !pinnedBottom) return;
    scrollToBottom();
  }, [autoFollow, effectiveMode, output, pinnedBottom, scrollToBottom]);

  const handleScroll = (): void => {
    const el = scrollRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    setPinnedBottom(dist < 72);
  };

  const copyAll = (): void => {
    const text = output || invocation;
    void navigator.clipboard
      .writeText(text)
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

  const perm = permissionMeta(task.permissionMode);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-void font-mono">
      {/* CLI Session Metadata & Toolbar Banner */}
      <div className="flex flex-col gap-1.5 border-b border-hair bg-base/85 px-3.5 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-2xs">
            <span
              aria-hidden
              className={cx(
                'size-2 shrink-0 rounded-full',
                isLive
                  ? 'animate-pulse bg-positive'
                  : activeStatus === 'failed'
                    ? 'bg-negative'
                    : 'bg-area-career',
              )}
            />
            <ProviderIcon provider={task.agentId} size={13} />
            <span className="font-semibold text-ink-hi">{agentInfo?.label ?? task.agentId}</span>
            {cliVersion && (
              <span className="rounded-xs border border-hair bg-inset px-1.5 py-0.5 text-[10px] text-area-craft">
                v{cliVersion}
              </span>
            )}
            <span
              className={cx(
                'inline-flex items-center gap-1 rounded-xs border px-1.5 py-0.5 text-[10px]',
                permissionBadgeClass(task.permissionMode),
              )}
              title={perm?.description}
            >
              <Shield size={9} aria-hidden />
              {perm?.shortLabel}
            </span>
            <span className="text-[10px] text-ink-faint">
              {statusLabel(activeStatus)}
              {dispatch?.pid ? ` · pid ${String(dispatch.pid)}` : ''}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1 font-sans">
            {parsed.isStructured && (
              <div className="flex items-center rounded-xs border border-hair bg-inset p-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setFormatMode('cli');
                  }}
                  className={cx(
                    'rounded-xs px-1.5 py-0.5 text-[10px] font-medium transition-colors',
                    formatMode === 'cli'
                      ? 'bg-raised text-ink-hi'
                      : 'text-ink-faint hover:text-ink-hi',
                  )}
                >
                  CLI Events
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFormatMode('raw');
                  }}
                  className={cx(
                    'rounded-xs px-1.5 py-0.5 text-[10px] font-medium transition-colors',
                    formatMode === 'raw'
                      ? 'bg-raised text-ink-hi'
                      : 'text-ink-faint hover:text-ink-hi',
                  )}
                >
                  Raw Stream
                </button>
              </div>
            )}

            <button
              type="button"
              title={autoFollow ? 'Auto-scroll enabled' : 'Auto-scroll paused'}
              aria-pressed={autoFollow}
              onClick={() => {
                setAutoFollow((v) => {
                  const next = !v;
                  if (next) scheduleScrollToBottom();
                  return next;
                });
              }}
              className={cx(
                'inline-flex h-6 items-center gap-1 rounded-xs px-1.5 text-[10px] transition-colors',
                autoFollow
                  ? 'bg-raised text-positive'
                  : 'text-ink-faint hover:bg-raised hover:text-ink-hi',
              )}
            >
              <ArrowDownToLine size={11} aria-hidden />
              <span className="hidden sm:inline">Follow</span>
            </button>

            <button
              type="button"
              title="Filter CLI output"
              aria-label="Filter CLI output"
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

            {effectiveMode === 'raw' && (
              <button
                type="button"
                title={showLineNumbers ? 'Hide line numbers' : 'Show line numbers'}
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
            )}

            <button
              type="button"
              title={wrap ? 'Disable wrap' : 'Enable wrap'}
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

            <button
              type="button"
              onClick={copyAll}
              className="inline-flex h-6 items-center gap-1 rounded-xs px-1.5 text-[10px] text-ink-faint hover:bg-raised hover:text-ink-hi"
            >
              {copied ? (
                <Check size={11} className="text-positive" aria-hidden />
              ) : (
                <Copy size={11} aria-hidden />
              )}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
        </div>

        {/* Invoked Command Line */}
        <div className="flex items-center gap-2 overflow-x-auto rounded-xs border border-hair/70 bg-inset/80 px-2.5 py-1 text-[11px]">
          <Terminal size={11} className="shrink-0 text-accent" aria-hidden />
          <span className="shrink-0 text-area-craft">{cwdLabel}</span>
          <span className="shrink-0 text-accent">$</span>
          <code className="truncate text-ink-lo">{invocation}</code>
        </div>
      </div>

      {showFilter && (
        <div className="flex items-center gap-1.5 border-b border-hair bg-inset/70 px-3 py-1.5">
          <Search size={11} className="shrink-0 text-ink-faint" aria-hidden />
          <input
            type="text"
            autoFocus
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
            }}
            placeholder="Filter CLI output…"
            className="min-w-0 flex-1 bg-transparent font-mono text-2xs text-ink-hi placeholder:text-ink-faint focus:outline-none"
          />
          {filter && (
            <button
              type="button"
              aria-label="Clear filter"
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

      {/* Full-Height CLI Stream Console */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className={cx(
          'min-h-0 flex-1 overflow-auto px-3.5 py-3 text-2xs leading-5',
          wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre',
        )}
      >
        {!output ? (
          <div className="flex flex-col gap-1 text-ink-faint">
            <span className="text-accent">❯ {task.title}</span>
            <span>
              {isLive
                ? `Waiting for ${binary} CLI output…`
                : 'No CLI output captured for this turn.'}
            </span>
          </div>
        ) : effectiveMode === 'cli' ? (
          <div
            className={filteredItems.length > 0 ? 'relative w-full' : 'flex flex-col gap-1.5'}
            style={
              filteredItems.length > 0
                ? { height: `${String(virtualizer.getTotalSize())}px` }
                : undefined
            }
          >
            {filteredItems.length === 0 ? (
              <p className="text-ink-faint">No matching CLI events.</p>
            ) : (
              virtualizer.getVirtualItems().map((virtualRow) => {
                const item = filteredItems[virtualRow.index];
                if (!item) return null;
                const idx = virtualRow.index;
                const line = formatEventCliLine(item);
                return (
                  <div
                    key={item.id}
                    ref={virtualizer.measureElement}
                    data-index={idx}
                    style={{ transform: `translateY(${String(virtualRow.start)}px)` }}
                    className="absolute left-0 top-0 flex w-full items-start gap-2 rounded-xs px-1.5 py-0.5 hover:bg-raised/45"
                  >
                    <span className="w-6 shrink-0 select-none text-right text-[10px] text-ink-faint/60 tnum">
                      {String(idx + 1)}
                    </span>
                    <span
                      className={cx(
                        'mt-0.5 w-14 shrink-0 truncate rounded-xs px-1 py-0.25 text-center text-[9px] font-semibold',
                        line.badgeClass,
                      )}
                    >
                      {line.badge}
                    </span>
                    <span
                      className={cx(
                        'min-w-0 flex-1',
                        item.kind === 'error'
                          ? 'text-negative'
                          : item.kind === 'thinking'
                            ? 'italic text-ink-lo'
                            : item.kind === 'assistant'
                              ? 'text-ink-hi'
                              : 'text-ink',
                      )}
                    >
                      {line.text}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        ) : (
          <div
            className="relative w-full"
            style={{ height: `${String(virtualizer.getTotalSize())}px` }}
          >
            {filteredRawLines.length === 0 ? (
              <p className="text-ink-faint">No matching lines.</p>
            ) : (
              virtualizer.getVirtualItems().map((virtualRow) => {
                const lineItem = filteredRawLines[virtualRow.index];
                if (!lineItem) return null;
                const { num, text } = lineItem;
                const ansi = hasAnsiCodes(text);
                const tone = ansi ? 'plain' : classifyTerminalLine(text);
                return (
                  <div
                    key={num}
                    ref={virtualizer.measureElement}
                    data-index={virtualRow.index}
                    style={{ transform: `translateY(${String(virtualRow.start)}px)` }}
                    className={cx(
                      'absolute left-0 top-0 flex w-full items-start gap-2.5 px-1.5 hover:bg-raised/40',
                      !ansi && TONE_CLASS[tone],
                    )}
                  >
                    {showLineNumbers && (
                      <span className="w-8 shrink-0 select-none text-right text-[10px] text-ink-faint/60 tnum">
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
                        : text || ' '}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Floating Jump-to-Bottom Pill when scrolled up */}
      {!pinnedBottom && output && (
        <button
          type="button"
          onClick={() => {
            setAutoFollow(true);
            scrollToBottom();
          }}
          className="absolute bottom-3 right-4 inline-flex items-center gap-1.5 rounded-full border border-soft bg-raised/95 px-3 py-1 font-sans text-2xs font-medium text-ink-hi shadow-(--shadow-overlay) hover:border-accent"
        >
          {isLive && (
            <span className="size-1.5 animate-pulse rounded-full bg-positive" aria-hidden />
          )}
          <ArrowDown size={11} aria-hidden />
          <span>Jump to latest</span>
        </button>
      )}
    </div>
  );
}
