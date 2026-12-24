import { memo, useMemo } from 'react';
import { cx } from '@/core/utils/cx';
import { renderMarkdownBlocks, type MarkdownVariant } from './markdown/blockRenderer';
import type { MarkdownWikilinkOptions } from './markdown/wikilinks';

export type { MarkdownVariant };
export type { MarkdownWikilinkOptions };

interface MarkdownProps {
  source: string;
  className?: string;
  variant?: MarkdownVariant;
  onOpenFile?: (relPath: string, jumpLine?: number) => void;
  wikilinks?: MarkdownWikilinkOptions;
}

/**
 * Theme-safe pure-React Markdown renderer (zero `dangerouslySetInnerHTML`):
 * syntax-highlighted code blocks, LaTeX math via Temml MathML, GFM tables,
 * callouts, task checkboxes, nested inline formatting, and clickable file chips.
 */
export const Markdown = memo(function Markdown({
  source,
  className,
  variant = 'chat',
  onOpenFile,
  wikilinks,
}: MarkdownProps) {
  const blocks = useMemo(
    () => renderMarkdownBlocks(source, variant, onOpenFile, wikilinks),
    [onOpenFile, source, variant, wikilinks],
  );

  return (
    <div
      className={cx(
        'flex flex-col text-ink',
        variant === 'claude'
          ? 'w-full max-w-none gap-3.5 font-display text-[15.5px] leading-[1.72] tracking-[-0.004em]'
          : variant === 'document'
            ? 'w-full max-w-none gap-4 text-[15px] leading-[1.75]'
            : 'prose-col gap-3 text-sm leading-relaxed',
        className,
      )}
    >
      {blocks}
    </div>
  );
});
