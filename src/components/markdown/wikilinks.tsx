import type { ReactNode } from 'react';

import { parseWikilinks, resolveWikilinkTarget } from '@/core/domain/wikilinks';
import { openNode } from '@/core/state/ui';
import { cx } from '@/core/utils/cx';
import type { BrainNode } from '@/types/node';

export interface MarkdownWikilinkOptions {
  nodes: readonly BrainNode[];
  onCreate?: ((title: string) => void) | undefined;
}

export function renderWikilink(
  token: string,
  key: string,
  options: MarkdownWikilinkOptions,
): ReactNode {
  const link = parseWikilinks(token)[0];
  if (!link) return token;
  const target = resolveWikilinkTarget(link.target, options.nodes);
  const label = link.alias ?? `${link.target}${link.heading ? `#${link.heading}` : ''}`;
  const className = cx(
    'mx-0.5 inline rounded-xs border px-1.5 py-0.25 font-sans text-[0.92em] transition-colors',
    target
      ? 'border-accent/35 bg-accent-soft text-accent hover:border-accent hover:text-ink-hi'
      : 'border-dashed border-hair text-ink-faint hover:border-accent/50 hover:text-accent',
  );
  if (target) {
    return (
      <button
        key={key}
        type="button"
        title={`Open ${target.title}`}
        onClick={() => {
          openNode(target.id);
        }}
        className={className}
      >
        {label}
      </button>
    );
  }
  if (options.onCreate) {
    return (
      <button
        key={key}
        type="button"
        title={`Create ${link.target}`}
        onClick={() => {
          options.onCreate?.(link.target);
        }}
        className={className}
      >
        {label} <span aria-hidden>＋</span>
      </button>
    );
  }
  return (
    <span key={key} className={className} title={`No node named ${link.target}`}>
      {label}
    </span>
  );
}
