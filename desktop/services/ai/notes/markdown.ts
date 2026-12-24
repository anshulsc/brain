export type MarkdownBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'code'; text: string; language: string }
  | { kind: 'quote'; children: MarkdownBlock[] }
  | {
      kind: 'list';
      ordered: boolean;
      start: number;
      items: { text: string; checked: boolean | null }[];
    }
  | {
      kind: 'table';
      header: string[];
      rows: string[][];
      align: ('left' | 'center' | 'right' | null)[];
    }
  | { kind: 'rule' };

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const escaped: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return escaped[character] ?? character;
  });
}

const fence = (line: string): { marker: string; language: string } | null => {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[^\r\n]*$/.exec(line);
  return match?.[1] === undefined ? null : { marker: match[1], language: match[2] ?? '' };
};

const heading = (line: string): { level: number; text: string } | null => {
  const match = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/.exec(line);
  if (!match) return null;
  return { level: match[1]?.length ?? 1, text: (match[2] ?? '').replace(/[ \t]+#+[ \t]*$/, '') };
};

const isRule = (line: string): boolean =>
  /^ {0,3}(?:\*[ \t]*){3,}$/.test(line) ||
  /^ {0,3}(?:-[ \t]*){3,}$/.test(line) ||
  /^ {0,3}(?:_[ \t]*){3,}$/.test(line);

const listItem = (
  line: string,
): { ordered: boolean; start: number; text: string; checked: boolean | null } | null => {
  const match = /^ {0,3}([-+*]|(\d{1,9})[.)])[ \t]+(.*)$/.exec(line);
  if (!match?.[1] || match[3] === undefined) return null;
  const task = /^\[([ xX])][ \t]+([\s\S]*)$/.exec(match[3]);
  return {
    ordered: /^\d/.test(match[1]),
    start: Number(match[2] ?? 1),
    text: task?.[2] ?? match[3],
    checked: task ? task[1]?.toLowerCase() === 'x' : null,
  };
};

function tableCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let cell = '';
  let escaped = false;
  let code = false;
  for (const character of trimmed) {
    if (escaped) {
      cell += character === '|' ? '|' : `\\${character}`;
      escaped = false;
    } else if (character === '\\') escaped = true;
    else if (character === '`') {
      code = !code;
      cell += character;
    } else if (character === '|' && !code) {
      cells.push(cell.trim());
      cell = '';
    } else cell += character;
  }
  if (escaped) cell += '\\';
  cells.push(cell.trim());
  return cells;
}

function tableAlignment(line: string): ('left' | 'center' | 'right' | null)[] | null {
  const cells = tableCells(line);
  if (cells.length === 0 || !cells.every((cell) => /^:?-{3,}:?$/.test(cell))) return null;
  return cells.map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    return left && right ? 'center' : right ? 'right' : left ? 'left' : null;
  });
}

function startsBlock(lines: readonly string[], index: number): boolean {
  const line = lines[index] ?? '';
  const next = lines[index + 1] ?? '';
  return (
    fence(line) !== null ||
    heading(line) !== null ||
    isRule(line) ||
    /^ {0,3}>/.test(line) ||
    listItem(line) !== null ||
    (line.includes('|') && tableAlignment(next) !== null)
  );
}

export function parseMarkdown(markdown: string): MarkdownBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').replace(/\0/g, '').split('\n');
  const blocks: MarkdownBlock[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (!line.trim()) {
      index += 1;
      continue;
    }
    const openFence = fence(line);
    if (openFence) {
      const content: string[] = [];
      index += 1;
      while (index < lines.length) {
        const candidate = lines[index] ?? '';
        const close = fence(candidate);
        const marker = close?.marker[0];
        if (
          close &&
          marker &&
          marker === openFence.marker[0] &&
          close.marker.length >= openFence.marker.length &&
          !candidate.slice(candidate.indexOf(marker) + close.marker.length).trim()
        ) {
          index += 1;
          break;
        }
        content.push(candidate);
        index += 1;
      }
      blocks.push({ kind: 'code', text: content.join('\n'), language: openFence.language });
      continue;
    }
    const atx = heading(line);
    if (atx) {
      blocks.push({ kind: 'heading', ...atx });
      index += 1;
      continue;
    }
    if (isRule(line)) {
      blocks.push({ kind: 'rule' });
      index += 1;
      continue;
    }
    if (/^ {0,3}>/.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length) {
        const candidate = lines[index] ?? '';
        if (!/^ {0,3}>/.test(candidate)) break;
        quoted.push(candidate.replace(/^ {0,3}> ?/, ''));
        index += 1;
      }
      blocks.push({ kind: 'quote', children: parseMarkdown(quoted.join('\n')) });
      continue;
    }
    const align = line.includes('|') ? tableAlignment(lines[index + 1] ?? '') : null;
    if (align) {
      const header = tableCells(line);
      const rows: string[][] = [];
      index += 2;
      while (
        index < lines.length &&
        (lines[index] ?? '').trim() &&
        (lines[index] ?? '').includes('|')
      ) {
        rows.push(tableCells(lines[index] ?? ''));
        index += 1;
      }
      blocks.push({ kind: 'table', header, rows, align });
      continue;
    }
    const item = listItem(line);
    if (item) {
      const items: { text: string; checked: boolean | null }[] = [];
      const ordered = item.ordered;
      const start = item.start;
      while (index < lines.length) {
        const current = listItem(lines[index] ?? '');
        if (!current || current.ordered !== ordered) break;
        let text = current.text;
        index += 1;
        while (
          index < lines.length &&
          /^ {2,}\S/.test(lines[index] ?? '') &&
          !listItem(lines[index] ?? '')
        ) {
          text += `\n${(lines[index] ?? '').trim()}`;
          index += 1;
        }
        items.push({ text, checked: current.checked });
      }
      blocks.push({ kind: 'list', ordered, start, items });
      continue;
    }
    const paragraph = [line.trimStart()];
    index += 1;
    while (index < lines.length && (lines[index] ?? '').trim() && !startsBlock(lines, index)) {
      paragraph.push((lines[index] ?? '').trimStart());
      index += 1;
    }
    blocks.push({ kind: 'paragraph', text: paragraph.join('\n') });
  }
  return blocks;
}

function safeLink(destination: string, allowRelative = false): string | null {
  if (destination.startsWith('#')) return destination;
  try {
    const url = new URL(destination);
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.toString() : null;
  } catch {
    if (/\p{Cc}/u.test(destination) || /^[a-z][a-z\d+.-]*:/i.test(destination)) return null;
    return allowRelative ? destination : null;
  }
}

const ESCAPABLE_CHAR_RE = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;
const BACKTICK_RUN_RE = /`+/y;
const LINK_RE = /(!?)\[([^\]]*)]\((\S+?)(?:[ \t]+(?:"[^"]*"|'[^']*'))?\)/y;
const AUTOLINK_RE = /<([^<>\s]+)>/y;
const PLAIN_TEXT_RUN_RE = /[^\\`![<*_~\0]+/y;

function inlineText(source: string, html: boolean): string {
  const input = source.replace(/ {2,}\n/g, '\0').replace(/\n/g, ' ');
  const text = (value: string): string => (html ? escapeHtml(value) : value);
  let output = '';
  let index = 0;
  while (index < input.length) {
    const ch = input[index] ?? '';
    if (ch === '\0') {
      output += html ? '<br>\n' : '\n';
      index += 1;
      continue;
    }
    if (ch === '\\' && ESCAPABLE_CHAR_RE.test(input[index + 1] ?? '')) {
      output += text(input[index + 1] ?? '');
      index += 2;
      continue;
    }
    if (ch === '`') {
      BACKTICK_RUN_RE.lastIndex = index;
      const run = BACKTICK_RUN_RE.exec(input)?.[0] ?? '`';
      const end = input.indexOf(run, index + run.length);
      if (end >= 0) {
        let code = input.slice(index + run.length, end).replace(/\n/g, ' ');
        if (code.startsWith(' ') && code.endsWith(' ') && code.trim()) code = code.slice(1, -1);
        output += html ? `<code>${escapeHtml(code)}</code>` : code;
        index = end + run.length;
        continue;
      }
    }
    if (ch === '!' || ch === '[') {
      LINK_RE.lastIndex = index;
      const link = LINK_RE.exec(input);
      if (link) {
        const image = link[1] === '!';
        const label = link[2] ?? '';
        const rawDestination = link[3] ?? '';
        const consumed = link[0].length;
        const destination = safeLink(rawDestination, true);
        const renderedLabel = inlineText(label, html);
        if (image) output += renderedLabel;
        else if (!destination) output += renderedLabel;
        else if (html) output += `<a href="${escapeHtml(destination)}">${renderedLabel}</a>`;
        else
          output +=
            renderedLabel === destination ? renderedLabel : `${renderedLabel} <${destination}>`;
        index += consumed;
        continue;
      }
    }
    if (ch === '<') {
      AUTOLINK_RE.lastIndex = index;
      const automatic = AUTOLINK_RE.exec(input);
      const destination = automatic ? safeLink(automatic[1] ?? '') : null;
      if (automatic && destination) {
        output += html
          ? `<a href="${escapeHtml(destination)}">${escapeHtml(destination)}</a>`
          : destination;
        index += automatic[0].length;
        continue;
      }
    }
    if (ch === '*' || ch === '_' || ch === '~') {
      const delimiter =
        ch === '*'
          ? input.startsWith('**', index)
            ? '**'
            : '*'
          : ch === '_'
            ? input.startsWith('__', index)
              ? '__'
              : '_'
            : input.startsWith('~~', index)
              ? '~~'
              : null;
      if (delimiter) {
        const end = input.indexOf(delimiter, index + delimiter.length);
        if (end > index + delimiter.length) {
          const inside = inlineText(input.slice(index + delimiter.length, end), html);
          if (!html) output += inside;
          else if (delimiter === '**' || delimiter === '__') output += `<strong>${inside}</strong>`;
          else if (delimiter === '~~') output += `<del>${inside}</del>`;
          else output += `<em>${inside}</em>`;
          index = end + delimiter.length;
          continue;
        }
      }
    }
    PLAIN_TEXT_RUN_RE.lastIndex = index;
    const plain = PLAIN_TEXT_RUN_RE.exec(input);
    if (plain && plain[0].length > 0) {
      output += text(plain[0]);
      index += plain[0].length;
      continue;
    }
    output += text(ch);
    index += 1;
  }
  return output;
}

export function inlinePlainText(source: string): string {
  return inlineText(source, false);
}

function inlineHtml(source: string): string {
  return inlineText(source, true);
}

function htmlBlocks(blocks: readonly MarkdownBlock[]): string {
  return blocks
    .map((block) => {
      if (block.kind === 'heading')
        return `<h${String(block.level)}>${inlineHtml(block.text)}</h${String(block.level)}>`;
      if (block.kind === 'paragraph') return `<p>${inlineHtml(block.text)}</p>`;
      if (block.kind === 'code') {
        const language = block.language ? ` class="language-${escapeHtml(block.language)}"` : '';
        return `<pre><code${language}>${escapeHtml(block.text)}\n</code></pre>`;
      }
      if (block.kind === 'quote') return `<blockquote>${htmlBlocks(block.children)}</blockquote>`;
      if (block.kind === 'list') {
        const tag = block.ordered ? 'ol' : 'ul';
        const start = block.ordered && block.start !== 1 ? ` start="${String(block.start)}"` : '';
        const items = block.items
          .map((item) => {
            const checkbox =
              item.checked === null
                ? ''
                : `<input type="checkbox" disabled${item.checked ? ' checked' : ''}> `;
            return `<li>${checkbox}${inlineHtml(item.text)}</li>`;
          })
          .join('');
        return `<${tag}${start}>${items}</${tag}>`;
      }
      if (block.kind === 'table') {
        const headings = block.header
          .map(
            (cell, index) =>
              `<th${block.align[index] ? ` align="${block.align[index]}"` : ''}>${inlineHtml(cell)}</th>`,
          )
          .join('');
        const rows = block.rows
          .map(
            (row) =>
              `<tr>${block.header.map((_, index) => `<td${block.align[index] ? ` align="${block.align[index]}"` : ''}>${inlineHtml(row[index] ?? '')}</td>`).join('')}</tr>`,
          )
          .join('');
        return `<table><thead><tr>${headings}</tr></thead><tbody>${rows}</tbody></table>`;
      }
      return '<hr>';
    })
    .join('\n');
}

export function markdownToHtml(markdown: string): string {
  return htmlBlocks(parseMarkdown(markdown));
}

export function markdownToStandaloneHtml(markdown: string, title: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; object-src 'none'; base-uri 'none'; form-action 'none'">
<title>${escapeHtml(title)}</title>
<style>
:root { color-scheme: light; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #202124; background: #fff; }
body { max-width: 46rem; margin: 3rem auto; padding: 0 1.5rem; line-height: 1.65; }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 1.7em 0 .6em; }
h1 { border-bottom: 1px solid #d8dadd; padding-bottom: .35em; }
p, li { overflow-wrap: anywhere; }
a { color: #245ca6; text-decoration-thickness: .08em; text-underline-offset: .15em; }
pre { padding: 1rem; overflow-wrap: anywhere; white-space: pre-wrap; background: #f4f5f6; border-radius: .4rem; }
code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .92em; }
p code, li code, td code { background: #f4f5f6; padding: .12em .3em; border-radius: .25rem; }
blockquote { margin-left: 0; padding-left: 1rem; border-left: .25rem solid #c5c9ce; color: #4c525a; }
table { border-collapse: collapse; width: 100%; margin: 1.2rem 0; }
th, td { border: 1px solid #c9cdd2; padding: .45rem .65rem; text-align: left; vertical-align: top; }
th { background: #f4f5f6; }
th[align="center"], td[align="center"] { text-align: center; }
th[align="right"], td[align="right"] { text-align: right; }
input[type="checkbox"] { margin: 0 .4rem 0 0; }
hr { border: 0; border-top: 1px solid #c9cdd2; margin: 2rem 0; }
@media print { body { margin: 0; max-width: none; } pre, table, blockquote { break-inside: avoid; } a { color: inherit; } }
</style>
</head>
<body><main>${markdownToHtml(markdown)}</main></body>
</html>
`;
}

function textBlocks(blocks: readonly MarkdownBlock[]): string[] {
  return blocks.map((block) => {
    if (block.kind === 'heading') return inlinePlainText(block.text);
    if (block.kind === 'paragraph') return inlinePlainText(block.text);
    if (block.kind === 'code') return block.text;
    if (block.kind === 'quote')
      return textBlocks(block.children)
        .map((child) =>
          child
            .split('\n')
            .map((line) => `> ${line}`)
            .join('\n'),
        )
        .join('\n\n');
    if (block.kind === 'list')
      return block.items
        .map((item, index) => {
          const marker =
            item.checked !== null
              ? `[${item.checked ? 'x' : ' '}] `
              : block.ordered
                ? `${String(block.start + index)}. `
                : '- ';
          return `${marker}${inlinePlainText(item.text)}`;
        })
        .join('\n');
    if (block.kind === 'table') {
      return [block.header, ...block.rows]
        .map((row) => row.map(inlinePlainText).join(' | '))
        .join('\n');
    }
    return '---';
  });
}

export function markdownToText(markdown: string): string {
  return `${textBlocks(parseMarkdown(markdown)).join('\n\n').trim()}\n`;
}

export function markdownTitle(markdown: string): string {
  const first = parseMarkdown(markdown)[0];
  if (!first) return 'Notebook export';
  if (first.kind === 'heading' || first.kind === 'paragraph')
    return inlinePlainText(first.text).trim().slice(0, 80) || 'Notebook export';
  if (first.kind === 'code')
    return first.text.split('\n')[0]?.trim().slice(0, 80) || 'Notebook export';
  return 'Notebook export';
}
