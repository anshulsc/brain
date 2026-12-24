import type { ReactNode } from 'react';
import { BookOpen, History, Inbox } from 'lucide-react';

import { AreaDot, ShortcutCombo } from '@/components/ui/Chip';
import { TYPE_META } from '@/core/domain/nodeMeta';
import { cx } from '@/core/utils/cx';
import type { PaletteResult } from './paletteCommands';

export function PaletteResultButton({
  hit,
  id,
  active,
  onMouseEnter,
  onClick,
}: {
  hit: PaletteResult;
  id: string;
  active: boolean;
  onMouseEnter: () => void;
  onClick: () => void;
}) {
  let content: ReactNode;
  if (hit.kind === 'command') {
    content = (
      <>
        <hit.command.icon
          size={14}
          strokeWidth={1.5}
          aria-hidden
          className="shrink-0 text-ink-faint"
        />
        <span className="min-w-0 grow truncate text-xs font-medium">{hit.command.label}</span>
        {hit.command.keys && <ShortcutCombo keys={hit.command.keys} compact />}
      </>
    );
  } else if (hit.kind === 'capture') {
    content = (
      <>
        <Inbox size={13} strokeWidth={1.5} aria-hidden className="shrink-0 text-ink-faint" />
        <span className="min-w-0 grow truncate text-xs text-ink-lo">{hit.hit.capture.text}</span>
        <span className="shrink-0 font-mono text-[10px] text-ink-faint">inbox</span>
      </>
    );
  } else if (hit.kind === 'notebook') {
    content = (
      <>
        <span className="flex w-full items-center gap-2.5">
          <BookOpen size={13} strokeWidth={1.5} aria-hidden className="shrink-0 text-ink-faint" />
          <span className="min-w-0 grow truncate text-xs font-medium text-ink-hi">
            {hit.hit.title}
          </span>
          <span className="shrink-0 font-mono text-[10px] text-ink-faint">local Markdown</span>
        </span>
        {hit.hit.snippet && (
          <span className="truncate pl-6 text-2xs text-ink-faint">{hit.hit.snippet}</span>
        )}
      </>
    );
  } else if (hit.kind === 'vault') {
    content = (
      <>
        <span className="flex w-full items-center gap-2.5">
          <History size={13} strokeWidth={1.5} aria-hidden className="shrink-0 text-ink-faint" />
          <span className="min-w-0 grow truncate text-xs font-medium text-ink-hi">
            {hit.hit.title}
          </span>
          <span className="shrink-0 font-mono text-[10px] text-ink-faint">
            {hit.hit.source === 'brain' ? 'Brain' : `${hit.hit.agentId} local`}
          </span>
        </span>
        {hit.hit.snippet && (
          <span className="truncate pl-6 text-2xs text-ink-faint">{hit.hit.snippet}</span>
        )}
      </>
    );
  } else {
    const { icon: Icon, label } = TYPE_META[hit.hit.node.type];
    content = (
      <>
        <span className="flex w-full items-center gap-2.5">
          <Icon
            size={13}
            strokeWidth={1.5}
            aria-label={label}
            className="shrink-0 text-ink-faint"
          />
          {hit.hit.node.areas[0] && <AreaDot area={hit.hit.node.areas[0]} size={5} />}
          <span className="min-w-0 grow truncate text-xs font-medium text-ink-hi">
            {hit.hit.node.title}
          </span>
          <span className="shrink-0 font-mono text-[10px] text-ink-faint">{label}</span>
        </span>
        {hit.hit.context && (
          <span className="truncate pl-6 text-2xs text-ink-faint">{hit.hit.context}</span>
        )}
      </>
    );
  }

  return (
    <button
      id={id}
      type="button"
      role="option"
      aria-selected={active}
      onMouseEnter={onMouseEnter}
      onClick={onClick}
      className={cx(
        'flex w-full items-center gap-2.5 rounded-sm border-l-2 px-2.5 py-2 text-left transition-colors',
        active
          ? 'border-accent bg-raised text-ink-hi'
          : 'border-transparent text-ink hover:bg-raised/55',
        hit.kind !== 'command' && hit.kind !== 'capture' && 'flex-col items-stretch gap-0.5',
      )}
    >
      {content}
    </button>
  );
}
