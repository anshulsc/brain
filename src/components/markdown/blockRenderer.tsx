import type { ReactNode } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  Check,
  Info,
  Lightbulb,
  Sparkles,
} from 'lucide-react';

import { slugifyHeading } from '@/features/agents/editor/syntaxHighlight';
import { cx } from '@/core/utils/cx';
import { LatexMath } from '../LatexMath';
import { isBlockMathStart, isMathFenceLanguage, matchBlockMath } from '../markdownMath';
import { CodeFenceBlock } from './CodeFenceBlock';
import { renderInlineMarkdown } from './inlineRenderer';
import type { MarkdownWikilinkOptions } from './wikilinks';

export type MarkdownVariant = 'chat' | 'document' | 'claude';

type CalloutKind = 'NOTE' | 'TIP' | 'IMPORTANT' | 'WARNING' | 'CAUTION';

const CALLOUT_STYLE: Record<
  CalloutKind,
  { border: string; bg: string; title: string; label: string; Icon: typeof Info }
> = {
  NOTE: {
    border: 'border-area-career/60',
    bg: 'bg-area-career/8',
    title: 'text-area-career',
    label: 'Note',
    Icon: Info,
  },
  TIP: {
    border: 'border-positive/60',
    bg: 'bg-positive/8',
    title: 'text-positive',
    label: 'Tip',
    Icon: Lightbulb,
  },
  IMPORTANT: {
    border: 'border-area-research/60',
    bg: 'bg-area-research/8',
    title: 'text-area-research',
    label: 'Important',
    Icon: Sparkles,
  },
  WARNING: {
    border: 'border-warning/60',
    bg: 'bg-warning/10',
    title: 'text-warning',
    label: 'Warning',
    Icon: AlertTriangle,
  },
  CAUTION: {
    border: 'border-negative/60',
    bg: 'bg-negative/10',
    title: 'text-negative',
    label: 'Caution',
    Icon: AlertOctagon,
  },
};

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  return /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(trimmed);
}

export function renderMarkdownBlocks(
  source: string,
  variant: MarkdownVariant,
  onOpenFile?: (relPath: string, jumpLine?: number) => void,
  wikilinks?: MarkdownWikilinkOptions,
): ReactNode[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const out: ReactNode[] = [];
  const seenSlugs = new Map<string, number>();
  const isClaude = variant === 'claude';
  const isDoc = variant === 'document';
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';

    if (!line.trim()) {
      i++;
      continue;
    }

    const fenceMatch = /^```([^\s`]*)/.exec(line.trimStart());
    if (fenceMatch) {
      const rawLang = fenceMatch[1] ?? '';
      const body: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? '').trimStart().startsWith('```')) {
        body.push(lines[i] ?? '');
        i++;
      }
      i++;
      const content = body.join('\n');
      if (isMathFenceLanguage(rawLang) && content.trim()) {
        out.push(<LatexMath key={key++} tex={content.trim()} display fenced />);
      } else {
        out.push(<CodeFenceBlock key={key++} rawLang={rawLang} code={content} claudeStyle={isClaude} />);
      }
      continue;
    }

    const mathBlock = matchBlockMath(lines, i);
    if (mathBlock) {
      out.push(<LatexMath key={key++} tex={mathBlock.tex} display />);
      i = mathBlock.nextIndex;
      continue;
    }

    if (/^---+$/.test(line.trim())) {
      out.push(<hr key={key++} className={cx('my-1', isClaude ? 'border-hair/60' : 'border-hair')} />);
      i++;
      continue;
    }

    const heading = /^(#{1,4})\s+(.*?)\s*#*$/.exec(line);
    if (heading?.[1] && heading[2] !== undefined) {
      const level = heading[1].length;
      const headingText = heading[2].trim();
      const baseSlug = slugifyHeading(headingText);
      const count = seenSlugs.get(baseSlug) ?? 0;
      seenSlugs.set(baseSlug, count + 1);
      const slug = count === 0 ? baseSlug : `${baseSlug}-${String(count)}`;
      out.push(
        <p
          key={key++}
          data-heading-id={slug}
          className={cx(
            'scroll-mt-4 text-ink-hi',
            isClaude
              ? level === 1
                ? 'mt-3 first:mt-0 font-display text-[1.35rem] font-semibold tracking-[-0.02em] leading-snug'
                : level === 2
                  ? 'mt-3 first:mt-0 font-display text-[1.15rem] font-semibold tracking-[-0.015em] leading-snug'
                  : level === 3
                    ? 'mt-2.5 first:mt-0 font-display text-[1.02rem] font-semibold leading-snug'
                    : 'mt-2 first:mt-0 font-sans text-xs font-semibold uppercase tracking-wider text-ink-lo'
              : level === 1
                ? isDoc
                  ? 'mt-2 border-b border-hair pb-2 font-display text-2xl tracking-tight'
                  : 'mt-1.5 border-b border-hair pb-1 font-display text-lg'
                : level === 2
                  ? isDoc
                    ? 'mt-3 border-b border-hair/60 pb-1 font-display text-lg'
                    : 'mt-1.5 font-display text-md'
                  : level === 3
                    ? 'mt-1.5 flex items-center gap-1.5 text-sm font-semibold'
                    : 'mt-1 text-xs font-semibold uppercase tracking-wide text-ink-lo',
          )}
        >
          {!isClaude && level === 3 && <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-hidden />}
          <span>{renderInlineMarkdown(headingText, isClaude, onOpenFile, wikilinks)}</span>
        </p>,
      );
      i++;
      continue;
    }

    const nextLine = lines[i + 1] ?? '';
    if (line.includes('|') && isTableSeparator(nextLine)) {
      const headers = splitTableRow(line);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && (lines[i] ?? '').includes('|') && (lines[i] ?? '').trim()) {
        bodyRows.push(splitTableRow(lines[i] ?? ''));
        i++;
      }
      if (isClaude) {
        out.push(
          <div key={key++} className="my-1 overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-soft/75 text-ink-hi">
                  {headers.map((h, hi) => (
                    <th key={hi} className="py-2 pr-5 font-display text-[14px] font-semibold">
                      {renderInlineMarkdown(h, true, onOpenFile, wikilinks)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-hair/55">
                {bodyRows.map((row, ri) => (
                  <tr key={ri}>
                    {headers.map((_, ci) => (
                      <td key={ci} className="py-2.5 pr-5 text-[14.5px] text-ink">
                        {renderInlineMarkdown(row[ci] ?? '', true, onOpenFile, wikilinks)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>,
        );
      } else {
        out.push(
          <div key={key++} className="overflow-x-auto rounded-sm border border-hair bg-inset/45">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-hair bg-raised/80 text-ink-hi">
                  {headers.map((h, hi) => (
                    <th key={hi} className="px-3 py-1.5 font-semibold">
                      {renderInlineMarkdown(h, false, onOpenFile, wikilinks)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-hair/70">
                {bodyRows.map((row, ri) => (
                  <tr key={ri} className={ri % 2 === 1 ? 'bg-base/35' : undefined}>
                    {headers.map((_, ci) => (
                      <td key={ci} className="px-3 py-1.5 text-ink">
                        {renderInlineMarkdown(row[ci] ?? '', false, onOpenFile, wikilinks)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>,
        );
      }
      continue;
    }

    if (line.trimStart().startsWith('>')) {
      const body: string[] = [];
      while (i < lines.length && (lines[i] ?? '').trimStart().startsWith('>')) {
        body.push((lines[i] ?? '').replace(/^\s*>\s?/, ''));
        i++;
      }
      const firstLine = body[0]?.trim() ?? '';
      const calloutMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(firstLine);
      if (calloutMatch?.[1]) {
        const kind = calloutMatch[1].toUpperCase() as CalloutKind;
        const style = CALLOUT_STYLE[kind];
        const Icon = style.Icon;
        const rest = [calloutMatch[2] ?? '', ...body.slice(1)].filter((s) => s.trim()).join(' ');
        out.push(
          <aside
            key={key++}
            className={cx('flex flex-col gap-1 rounded-sm border-l-2 px-3 py-2 font-sans text-xs', style.border, style.bg)}
          >
            <span className={cx('inline-flex items-center gap-1.5 font-semibold', style.title)}>
              <Icon size={12} aria-hidden />
              {style.label}
            </span>
            {rest && <p className="text-ink">{renderInlineMarkdown(rest, isClaude, onOpenFile, wikilinks)}</p>}
          </aside>,
        );
      } else {
        out.push(
          <blockquote
            key={key++}
            className={cx(
              'italic text-ink-lo',
              isClaude
                ? 'border-l-2 border-soft/80 py-0.5 pl-4'
                : 'rounded-r-xs border-l-2 border-accent/60 bg-inset/45 py-1.5 pl-3 pr-2.5',
            )}
          >
            {renderInlineMarkdown(body.join(' '), isClaude, onOpenFile, wikilinks)}
          </blockquote>,
        );
      }
      continue;
    }

    const bulletRe = /^\s*([-*•]|\d+[.)])\s+/;
    if (bulletRe.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items: string[] = [];
      while (i < lines.length && bulletRe.test(lines[i] ?? '')) {
        items.push((lines[i] ?? '').replace(bulletRe, ''));
        i++;
      }
      const hasCheckboxes = !ordered && items.every((it) => /^\[[ xX]\]\s+/.test(it));
      if (hasCheckboxes) {
        out.push(
          <ul key={key++} className="flex flex-col gap-1.5 pl-0.5">
            {items.map((item, n) => {
              const checked = /^\[[xX]\]\s+/.test(item);
              const label = item.replace(/^\[[ xX]\]\s+/, '');
              return (
                <li key={n} className="flex items-start gap-2">
                  <span
                    aria-hidden
                    className={cx(
                      'mt-1 grid size-4 shrink-0 place-items-center rounded-xs border',
                      checked ? 'border-positive/55 bg-positive/20 text-positive' : 'border-soft bg-inset',
                    )}
                  >
                    {checked && <Check size={10} strokeWidth={2.5} />}
                  </span>
                  <span className={cx(checked && 'text-ink-lo line-through decoration-ink-faint/60')}>
                    {renderInlineMarkdown(label, isClaude, onOpenFile, wikilinks)}
                  </span>
                </li>
              );
            })}
          </ul>,
        );
      } else {
        const List = ordered ? 'ol' : 'ul';
        out.push(
          <List
            key={key++}
            className={cx(
              'flex flex-col',
              isClaude
                ? ordered
                  ? 'list-decimal gap-1.5 pl-5 marker:text-ink-lo'
                  : 'list-disc gap-1.5 pl-5 marker:text-ink-faint'
                : ordered
                  ? 'list-decimal gap-1 pl-4 marker:font-mono marker:text-2xs marker:text-accent/80'
                  : 'list-disc gap-1 pl-4 marker:text-accent/75',
            )}
          >
            {items.map((t, n) => (
              <li key={n}>{renderInlineMarkdown(t, isClaude, onOpenFile, wikilinks)}</li>
            ))}
          </List>,
        );
      }
      continue;
    }

    const para: string[] = [];
    while (
      i < lines.length &&
      (lines[i] ?? '').trim() &&
      !bulletRe.test(lines[i] ?? '') &&
      !(lines[i] ?? '').trimStart().startsWith('```') &&
      !isBlockMathStart(lines[i] ?? '') &&
      !(lines[i] ?? '').trimStart().startsWith('>') &&
      !/^#{1,4}\s/.test(lines[i] ?? '') &&
      !((lines[i] ?? '').includes('|') && isTableSeparator(lines[i + 1] ?? ''))
    ) {
      para.push(lines[i] ?? '');
      i++;
    }
    out.push(<p key={key++}>{renderInlineMarkdown(para.join(' '), isClaude, onOpenFile, wikilinks)}</p>);
  }

  return out;
}
