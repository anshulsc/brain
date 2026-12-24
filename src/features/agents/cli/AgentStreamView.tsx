import { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileCode2,
  FilePenLine,
  Globe,
  Search,
  Sparkles,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';

import { Markdown } from '@/components/Markdown';
import { cx } from '@/core/utils/cx';
import {
  classifyTerminalLine,
  parseAnsiLine,
  hasAnsiCodes,
  type AgentStreamItem,
} from './terminalAnsi';
import { TerminalOutputView } from './TerminalOutputView';
import { createAgentStreamIncrementalParser } from './terminalAnsi';

const TOOL_STYLE: Record<
  NonNullable<AgentStreamItem['toolCategory']>,
  { badge: string; border: string; Icon: typeof Terminal }
> = {
  shell: {
    badge: 'bg-warning/15 text-warning',
    border: 'border-warning/30 bg-warning/5',
    Icon: Terminal,
  },
  edit: {
    badge: 'bg-positive/15 text-positive',
    border: 'border-positive/30 bg-positive/5',
    Icon: FilePenLine,
  },
  read: {
    badge: 'bg-area-career/15 text-area-career',
    border: 'border-area-career/30 bg-area-career/5',
    Icon: FileCode2,
  },
  search: {
    badge: 'bg-area-research/15 text-area-research',
    border: 'border-area-research/30 bg-area-research/5',
    Icon: Search,
  },
  web: {
    badge: 'bg-area-craft/15 text-area-craft',
    border: 'border-area-craft/30 bg-area-craft/5',
    Icon: Globe,
  },
  agent: {
    badge: 'bg-area-culture/15 text-area-culture',
    border: 'border-area-culture/30 bg-area-culture/5',
    Icon: Sparkles,
  },
  other: {
    badge: 'bg-accent/15 text-accent',
    border: 'border-accent/30 bg-accent/5',
    Icon: Wrench,
  },
};

function CollapsibleThought({ body }: { body: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-sm border border-area-culture/30 bg-area-culture/8 px-2.5 py-1.5">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
        }}
        className="flex w-full items-center gap-1.5 text-left text-2xs font-medium text-area-culture"
      >
        {open ? <ChevronDown size={11} aria-hidden /> : <ChevronRight size={11} aria-hidden />}
        <Brain size={11} aria-hidden />
        <span>Reasoning</span>
        {!open && (
          <span className="ml-1 min-w-0 flex-1 truncate font-normal italic text-ink-lo">
            {body.slice(0, 90)}
          </span>
        )}
      </button>
      {open && (
        <p className="mt-1.5 whitespace-pre-wrap break-words pl-4 text-2xs italic leading-relaxed text-ink-lo">
          {body}
        </p>
      )}
    </div>
  );
}

function CollapsibleToolResult({ item }: { item: AgentStreamItem }) {
  const [open, setOpen] = useState(Boolean(item.isError));
  return (
    <div
      className={cx(
        'rounded-sm border px-2.5 py-1',
        item.isError ? 'border-negative/35 bg-negative/8' : 'border-hair bg-inset/65',
      )}
    >
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
        }}
        className="flex w-full items-center gap-1.5 text-left text-2xs"
      >
        {item.isError ? (
          <XCircle size={11} className="shrink-0 text-negative" aria-hidden />
        ) : (
          <CheckCircle2 size={11} className="shrink-0 text-positive" aria-hidden />
        )}
        <span className={cx('font-medium', item.isError ? 'text-negative' : 'text-ink-lo')}>
          {item.title}
        </span>
        {item.body && !open && (
          <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-ink-faint">
            {item.body.split('\n')[0]}
          </span>
        )}
        {item.body &&
          (open ? (
            <ChevronDown size={11} className="shrink-0 text-ink-faint" aria-hidden />
          ) : (
            <ChevronRight size={11} className="shrink-0 text-ink-faint" aria-hidden />
          ))}
      </button>
      {open && item.body && (
        <pre className="mt-1.5 max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-xs bg-void/70 p-2 font-mono text-[10px] leading-4 text-ink-lo">
          {item.body}
        </pre>
      )}
    </div>
  );
}

function AgentStreamRichItem({ item }: { item: AgentStreamItem }) {
  if (item.kind === 'init') {
    return (
      <div className="inline-flex items-center gap-1.5 rounded-xs border border-area-career/30 bg-area-career/10 px-2 py-0.5 font-mono text-[10px] text-area-career">
        <Sparkles size={10} aria-hidden />
        <span>{item.meta ?? item.title}</span>
      </div>
    );
  }
  if (item.kind === 'thinking' && item.body) return <CollapsibleThought body={item.body} />;
  if (item.kind === 'tool_use') {
    const style = TOOL_STYLE[item.toolCategory ?? 'other'];
    const Icon = style.Icon;
    return (
      <div
        className={cx(
          'flex flex-col gap-1 rounded-sm border px-2.5 py-1.5',
          item.isError ? 'border-negative/40 bg-negative/8' : style.border,
        )}
      >
        <div className="flex items-center gap-1.5">
          <span
            className={cx(
              'inline-flex items-center gap-1 rounded-xs px-1.5 py-0.5 font-mono text-[10px] font-semibold',
              item.isError ? 'bg-negative/15 text-negative' : style.badge,
            )}
          >
            <Icon size={10} aria-hidden />
            {item.title}
          </span>
        </div>
        {item.body && (
          <code className="block overflow-x-auto whitespace-pre-wrap break-all font-mono text-2xs text-ink-hi">
            {item.toolCategory === 'shell' ? `$ ${item.body}` : item.body}
          </code>
        )}
      </div>
    );
  }
  if (item.kind === 'tool_result') return <CollapsibleToolResult item={item} />;
  if (item.kind === 'assistant') {
    return (
      <div className="rounded-sm bg-inset/45 px-2.5 py-2 text-xs text-ink">
        <Markdown source={item.title} className="text-xs gap-2" />
      </div>
    );
  }
  if (item.kind === 'usage') {
    return (
      <div className="inline-flex items-center gap-1.5 rounded-xs border border-positive/30 bg-positive/10 px-2 py-0.5 font-mono text-[10px] text-positive">
        <CheckCircle2 size={10} aria-hidden />
        <span>{item.title}</span>
        {item.meta && <span className="text-ink-lo">· {item.meta}</span>}
      </div>
    );
  }
  if (item.kind === 'error') {
    return (
      <div className="flex items-start gap-2 rounded-sm border border-negative/40 bg-negative/10 px-2.5 py-1.5 text-2xs text-negative">
        <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1">
          <span className="font-semibold">{item.title}: </span>
          <span className="whitespace-pre-wrap break-words">{item.body}</span>
        </div>
      </div>
    );
  }
  const ansi = hasAnsiCodes(item.title);
  const tone = ansi ? 'plain' : classifyTerminalLine(item.title);
  return (
    <div
      className={cx(
        'font-mono text-2xs leading-5',
        !ansi && tone === 'error'
          ? 'text-negative'
          : !ansi && tone === 'warn'
            ? 'text-warning'
            : !ansi && tone === 'pass'
              ? 'text-positive'
              : 'text-ink-lo',
      )}
    >
      {ansi
        ? parseAnsiLine(item.title).map((seg, si) => (
            <span
              key={si}
              className={cx(seg.style.fg ?? 'text-ink', seg.style.bold && 'font-semibold')}
            >
              {seg.text}
            </span>
          ))
        : item.title}
    </div>
  );
}

interface Props {
  output: string;
  agentLabel?: string;
  live?: boolean;
  emptyText?: string;
  defaultView?: 'rich' | 'terminal';
  maxHeightClass?: string;
}

export function AgentStreamView({
  output,
  agentLabel = 'agent',
  live = false,
  emptyText = 'Starting CLI session…',
  defaultView = 'rich',
  maxHeightClass = 'max-h-80',
}: Props) {
  const [parseIncremental] = useState(createAgentStreamIncrementalParser);
  const parsed = useMemo(() => parseIncremental(output), [output, parseIncremental]);
  const [view, setView] = useState<'rich' | 'terminal'>(defaultView);
  const scrollRef = useRef<HTMLDivElement>(null);

  const effectiveView = parsed.isStructured ? view : 'terminal';

  // eslint-disable-next-line react-hooks/incompatible-library -- Row methods are consumed in this render only.
  const virtualizer = useVirtualizer({
    count: parsed.items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 48,
    getItemKey: (index) => parsed.items[index]?.id ?? index,
    overscan: 12,
  });

  useEffect(() => {
    if (!live || effectiveView !== 'rich' || !scrollRef.current) return;
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [effectiveView, live, output]);

  const modeSwitch = parsed.isStructured ? (
    <div className="flex items-center rounded-xs border border-hair bg-inset p-0.5 font-sans">
      {(['rich', 'terminal'] as const).map((m) => (
        <button
          key={m}
          type="button"
          onClick={() => {
            setView(m);
          }}
          className={cx(
            'rounded-xs px-1.5 py-0.5 text-[10px] font-medium capitalize transition-colors',
            view === m ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:text-ink-hi',
          )}
        >
          {m === 'rich' ? 'Formatted' : 'Raw'}
        </button>
      ))}
    </div>
  ) : null;

  if (effectiveView === 'terminal') {
    return (
      <TerminalOutputView
        output={output}
        label={`${agentLabel} stdout`}
        live={live}
        emptyText={emptyText}
        maxHeightClass={maxHeightClass}
        headerExtra={modeSwitch}
      />
    );
  }

  return (
    <div className="flex flex-col overflow-hidden rounded-sm border border-hair bg-void">
      <div className="flex items-center justify-between gap-2 border-b border-hair bg-base/90 px-2.5 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden
            className={cx(
              'size-2 shrink-0 rounded-full',
              live ? 'animate-pulse bg-positive' : 'bg-area-research',
            )}
          />
          <span className="truncate font-mono text-2xs font-medium text-ink-hi">
            {agentLabel} stream
          </span>
          <span className="font-mono text-[10px] text-ink-faint tnum">
            {String(parsed.items.length)} events
          </span>
        </div>
        {modeSwitch}
      </div>

      <div ref={scrollRef} className={cx('min-h-0 overflow-y-auto p-2.5', maxHeightClass)}>
        <div
          className="relative w-full"
          style={{ height: `${String(virtualizer.getTotalSize())}px` }}
        >
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const item = parsed.items[virtualRow.index];
            if (!item) return null;
            return (
              <div
                key={virtualRow.key}
                ref={virtualizer.measureElement}
                data-index={virtualRow.index}
                className="absolute left-0 top-0 w-full pb-2"
                style={{ transform: `translateY(${String(virtualRow.start)}px)` }}
              >
                <AgentStreamRichItem item={item} />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
