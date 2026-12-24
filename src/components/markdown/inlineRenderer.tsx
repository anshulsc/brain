import { Fragment, type ReactNode } from 'react';

import { cx } from '@/core/utils/cx';
import { recogniseLink } from '@/core/domain/links';
import { LatexMath } from '../LatexMath';
import { splitInlineCodeAndMath, type InlineSegment } from '../markdownMath';
import { renderWikilink, type MarkdownWikilinkOptions } from './wikilinks';

const FILE_REF_RE =
  /^((?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|json|jsonc|md|mdx|css|scss|html|py|rs|go|swift|sh|yml|yaml|toml|sql|txt|pdf|svg|png|env))(?::(\d+))?$/;

const PLACEHOLDER_PREFIX = '\uE000SEG';
const PLACEHOLDER_SUFFIX = '\uE001';
const PLACEHOLDER_RE = /\uE000SEG(\d+)\uE001/g;

/** `**bold**`, `~~strike~~`, `*italic*`, `[text](url)`, and bare URLs across code/math placeholders. */
const INLINE_TEXT_RE =
  /(\[\[[^\]\n]+\]\])|(\*\*(?:(?!\*\*).)+\*\*)|(~~(?:(?!~~).)+~~)|(\*[^*\n]+\*)|(\[[^\]]+\]\([^)\s]+\))|(https?:\/\/[^\s<>"')]+)/g;

function renderExternalLink(
  key: string,
  href: string,
  label: ReactNode,
  claudeStyle: boolean,
): ReactNode {
  return (
    <a
      key={key}
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className={cx(
        'break-words underline underline-offset-4 transition-colors',
        claudeStyle
          ? 'text-ink-hi decoration-ink-faint/60 hover:decoration-ink-hi'
          : 'text-accent decoration-accent/35 hover:decoration-accent',
      )}
    >
      {label}
    </a>
  );
}

function renderAtomSegment(
  seg: InlineSegment,
  key: string,
  claudeStyle: boolean,
  onOpenFile?: (relPath: string, jumpLine?: number) => void,
): ReactNode {
  if (seg.kind === 'code') {
    const fileMatch = onOpenFile ? FILE_REF_RE.exec(seg.value.trim()) : null;
    if (fileMatch?.[1] && onOpenFile) {
      const relPath = fileMatch[1];
      const jumpLine = fileMatch[2] ? Number.parseInt(fileMatch[2], 10) : undefined;
      return (
        <button
          key={key}
          type="button"
          title={`Open ${relPath} in editor`}
          onClick={() => { onOpenFile(relPath, jumpLine); }}
          className={cx(
            'inline font-mono transition-colors',
            claudeStyle
              ? 'rounded-[5px] bg-raised/95 px-1.5 py-[1px] text-[0.84em] text-ink-hi/95 hover:bg-soft/75 hover:underline underline-offset-2'
              : 'rounded-xs border border-hair/85 bg-inset/90 px-1.25 py-0.25 text-[12px] text-area-career hover:border-accent/65 hover:bg-accent/10 hover:text-accent',
          )}
        >
          {seg.value}
        </button>
      );
    }
    return (
      <code
        key={key}
        className={cx(
          'font-mono',
          claudeStyle
            ? 'rounded-[5px] bg-raised/95 px-1.5 py-[1px] text-[0.84em] text-ink-hi/95'
            : 'rounded-xs border border-hair/80 bg-inset/90 px-1.25 py-0.5 text-[12.5px] text-area-career',
        )}
      >
        {seg.value}
      </code>
    );
  }
  if (seg.kind === 'math') {
    return <LatexMath key={key} tex={seg.tex} display={seg.display} inlineContainer />;
  }
  return seg.value;
}

function expandPlaceholders(
  raw: string,
  atoms: readonly InlineSegment[],
  keyPrefix: string,
  claudeStyle: boolean,
  onOpenFile?: (relPath: string, jumpLine?: number) => void,
): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  PLACEHOLDER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PLACEHOLDER_RE.exec(raw)) !== null) {
    if (match.index > last) out.push(raw.slice(last, match.index));
    const segIdx = Number.parseInt(match[1] ?? '-1', 10);
    const atom = atoms[segIdx];
    if (atom) {
      out.push(renderAtomSegment(atom, `${keyPrefix}-a${String(k++)}`, claudeStyle, onOpenFile));
    }
    last = match.index + match[0].length;
  }
  if (last < raw.length) out.push(raw.slice(last));
  return out;
}

function renderFormattedInline(
  tokenized: string,
  atoms: readonly InlineSegment[],
  keyPrefix: string,
  claudeStyle: boolean,
  onOpenFile?: (relPath: string, jumpLine?: number) => void,
  wikilinks?: MarkdownWikilinkOptions,
  depth = 0,
): ReactNode[] {
  const parts: ReactNode[] = [];
  let last = 0;
  let key = 0;

  for (const m of tokenized.matchAll(INLINE_TEXT_RE)) {
    const at = m.index;
    if (at > last) {
      parts.push(
        ...expandPlaceholders(
          tokenized.slice(last, at),
          atoms,
          `${keyPrefix}-p${String(key++)}`,
          claudeStyle,
          onOpenFile,
        ),
      );
    }
    const token = m[0];

    if (token.startsWith('[[')) {
      parts.push(
        wikilinks
          ? renderWikilink(token, `${keyPrefix}-${String(key++)}`, wikilinks)
          : token,
      );
    } else if (token.startsWith('**')) {
      const inner = token.slice(2, -2);
      const children =
        depth < 2
          ? renderFormattedInline(inner, atoms, `${keyPrefix}-b${String(key)}`, claudeStyle, onOpenFile, wikilinks, depth + 1)
          : expandPlaceholders(inner, atoms, `${keyPrefix}-b${String(key)}`, claudeStyle, onOpenFile);
      parts.push(
        <strong key={`${keyPrefix}-${String(key++)}`} className="font-semibold text-ink-hi">
          {children}
        </strong>,
      );
    } else if (token.startsWith('~~')) {
      const inner = token.slice(2, -2);
      parts.push(
        <del key={`${keyPrefix}-${String(key++)}`} className="text-ink-faint line-through">
          {expandPlaceholders(inner, atoms, `${keyPrefix}-d${String(key)}`, claudeStyle, onOpenFile)}
        </del>,
      );
    } else if (token.startsWith('[')) {
      const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
      if (link?.[1] && link[2]) {
        const labelNodes = expandPlaceholders(link[1], atoms, `${keyPrefix}-l${String(key)}`, claudeStyle, onOpenFile);
        parts.push(renderExternalLink(`${keyPrefix}-${String(key++)}`, link[2], labelNodes, claudeStyle));
      } else {
        parts.push(
          ...expandPlaceholders(token, atoms, `${keyPrefix}-raw${String(key++)}`, claudeStyle, onOpenFile),
        );
      }
    } else if (token.startsWith('http')) {
      const known = recogniseLink(token);
      parts.push(
        renderExternalLink(
          `${keyPrefix}-${String(key++)}`,
          token,
          known?.source ? `${known.source.label}${known.detail ? ` · ${known.detail}` : ''}` : token,
          claudeStyle,
        ),
      );
    } else {
      const inner = token.slice(1, -1);
      parts.push(
        <em key={`${keyPrefix}-${String(key++)}`} className="italic text-ink">
          {expandPlaceholders(inner, atoms, `${keyPrefix}-i${String(key)}`, claudeStyle, onOpenFile)}
        </em>,
      );
    }
    last = at + token.length;
  }

  if (last < tokenized.length) {
    parts.push(...expandPlaceholders(tokenized.slice(last), atoms, `${keyPrefix}-end`, claudeStyle, onOpenFile));
  }
  return parts;
}

export function renderInlineMarkdown(
  text: string,
  claudeStyle: boolean,
  onOpenFile?: (relPath: string, jumpLine?: number) => void,
  wikilinks?: MarkdownWikilinkOptions,
): ReactNode {
  const segments = splitInlineCodeAndMath(text);
  const atoms: InlineSegment[] = [];
  let tokenized = '';

  for (const seg of segments) {
    if (seg.kind === 'text') {
      tokenized += seg.value;
    } else {
      const idx = atoms.length;
      atoms.push(seg);
      tokenized += `${PLACEHOLDER_PREFIX}${String(idx)}${PLACEHOLDER_SUFFIX}`;
    }
  }

  return <Fragment>{renderFormattedInline(tokenized, atoms, 'in', claudeStyle, onOpenFile, wikilinks)}</Fragment>;
}
