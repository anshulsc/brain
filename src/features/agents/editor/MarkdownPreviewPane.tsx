import type { RefObject } from 'react';
import { Check, Copy, ListTree, Monitor, Moon, MoveHorizontal, Sun } from 'lucide-react';

import { Markdown } from '@/components/Markdown';
import { cx } from '@/core/utils/cx';
import {
  PREVIEW_WIDTH_OPTIONS,
  type EditorSurfaceMode,
  type PreviewTheme,
  type PreviewWidth,
} from './editorPrefs';
import type { MarkdownHeadingItem } from './syntaxHighlight';

interface Props {
  draft: string;
  mode: EditorSurfaceMode;
  previewScrollRef: RefObject<HTMLDivElement | null>;
  previewWidth: PreviewWidth;
  previewTheme: PreviewTheme;
  showOutline: boolean;
  copiedMd: boolean;
  mdHeadings: readonly MarkdownHeadingItem[];
  mdStats: { words: number; readMins: number } | null;
  onWidthChange: (next: PreviewWidth) => void;
  onThemeChange: (next: PreviewTheme) => void;
  onToggleOutline: () => void;
  onCopyMarkdown: () => void;
  onSelectHeading: (slug: string, line: number) => void;
}

export function MarkdownPreviewPane({
  draft,
  previewScrollRef,
  previewWidth,
  previewTheme,
  showOutline,
  copiedMd,
  mdHeadings,
  mdStats,
  onWidthChange,
  onThemeChange,
  onToggleOutline,
  onCopyMarkdown,
  onSelectHeading,
}: Props) {
  const activeWidthOption =
    PREVIEW_WIDTH_OPTIONS.find((w) => w.id === previewWidth) ?? PREVIEW_WIDTH_OPTIONS[2];

  return (
    <div
      data-md-theme={previewTheme === 'auto' ? undefined : previewTheme}
      className="flex min-h-0 min-w-0 flex-1 overflow-hidden bg-void text-ink transition-colors"
    >
      <div ref={previewScrollRef} className="min-h-0 flex-1 overflow-y-auto px-6 py-6 sm:px-8">
        <div className={cx('mx-auto flex w-full flex-col gap-5', activeWidthOption?.cls)}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hair pb-3">
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-ink-faint tnum">
              <span className="inline-flex items-center gap-1.5 rounded-xs border border-hair bg-base px-2 py-0.5 text-ink-lo">
                <span className="size-1.5 rounded-full bg-area-culture" aria-hidden />
                Markdown Preview
              </span>
              {mdStats && (
                <>
                  <span>{String(mdStats.words)} words</span>
                  <span>·</span>
                  <span>~{String(mdStats.readMins)} min read</span>
                </>
              )}
              {mdHeadings.length > 0 && (
                <>
                  <span>·</span>
                  <span>{String(mdHeadings.length)} sections</span>
                </>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <div
                role="group"
                aria-label="Markdown preview width"
                className="glide relative inline-flex items-center rounded-xs border border-hair bg-inset p-0.5"
              >
                <MoveHorizontal size={10} className="mx-1 text-ink-faint" aria-hidden />
                {PREVIEW_WIDTH_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    title={opt.label}
                    aria-pressed={previewWidth === opt.id}
                    onClick={() => { onWidthChange(opt.id); }}
                    className={cx(
                      'rounded-xs px-1.5 py-0.5 font-mono text-[10px] transition-colors',
                      previewWidth === opt.id
                        ? 'bg-raised font-medium text-ink-hi'
                        : 'text-ink-faint hover:text-ink-hi',
                    )}
                  >
                    {opt.short}
                  </button>
                ))}
              </div>

              <div
                role="group"
                aria-label="Markdown preview theme"
                className="glide relative inline-flex items-center rounded-xs border border-hair bg-inset p-0.5"
              >
                {(
                  [
                    ['auto', 'Follow app theme', Monitor],
                    ['light', 'Light markdown mode', Sun],
                    ['dark', 'Dark markdown mode', Moon],
                  ] as const
                ).map(([id, label, Icon]) => (
                  <button
                    key={id}
                    type="button"
                    title={label}
                    aria-label={label}
                    aria-pressed={previewTheme === id}
                    onClick={() => { onThemeChange(id); }}
                    className={cx(
                      'inline-flex items-center gap-1 rounded-xs px-1.5 py-0.5 text-[10px] transition-colors',
                      previewTheme === id
                        ? 'bg-raised font-medium text-ink-hi'
                        : 'text-ink-faint hover:text-ink-hi',
                    )}
                  >
                    <Icon size={10} aria-hidden />
                    {id !== 'auto' && <span className="hidden sm:inline capitalize">{id}</span>}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={onCopyMarkdown}
                className="inline-flex items-center gap-1 rounded-xs border border-hair bg-base px-2 py-0.5 text-[11px] text-ink-lo hover:border-soft hover:text-ink-hi"
              >
                {copiedMd ? <Check size={10} className="text-positive" aria-hidden /> : <Copy size={10} aria-hidden />}
                {copiedMd ? 'Copied' : 'Copy MD'}
              </button>
              {mdHeadings.length > 0 && (
                <button
                  type="button"
                  title="Toggle Outline"
                  onClick={onToggleOutline}
                  className={cx(
                    'inline-flex items-center gap-1 rounded-xs border px-2 py-0.5 text-[11px] transition-colors',
                    showOutline
                      ? 'border-soft bg-raised text-ink-hi'
                      : 'border-hair bg-base text-ink-lo hover:text-ink-hi',
                  )}
                >
                  <ListTree size={10} aria-hidden /> Outline
                </button>
              )}
            </div>
          </div>

          <article className="pb-10">
            <Markdown source={draft} variant="document" />
          </article>
        </div>
      </div>

      {showOutline && mdHeadings.length > 0 && (
        <aside
          aria-label="Document outline"
          className="hidden w-52 shrink-0 flex-col gap-1 border-l border-hair bg-base/80 p-3 overflow-y-auto xl:flex"
        >
          <span className="mb-1 text-[10px] font-medium uppercase tracking-wider text-ink-faint">
            On this page
          </span>
          {mdHeadings.map((h) => (
            <button
              key={h.slug}
              type="button"
              onClick={() => { onSelectHeading(h.slug, h.line); }}
              style={{ paddingLeft: `${String((h.level - 1) * 10 + 6)}px` }}
              className={cx(
                'truncate rounded-xs py-1 pr-1.5 text-left text-2xs transition-colors hover:bg-raised hover:text-ink-hi',
                h.level === 1 ? 'font-medium text-ink-hi' : 'text-ink-lo',
              )}
            >
              {h.text}
            </button>
          ))}
        </aside>
      )}
    </div>
  );
}
