/**
 * Pure LaTeX / Markdown math tokenizer utilities (no DOM / React dependencies).
 *
 * Supports:
 * - Display blocks: `$$ ... $$` (single-line or multi-line), `\[ ... \]` (single-line or multi-line)
 * - Fenced math blocks: ```math, ```latex, ```tex, ```katex
 * - Inline math: `$ ... $` (Pandoc/GitHub currency-safe rules), `\( ... \)`, inline `$$ ... $$`, `\[ ... \]`
 * - Protects inline code (`` `...` ``) and escaped `\$` so code & currency never trigger math.
 */

export interface BlockMathMatch {
  tex: string;
  nextIndex: number;
}

export type InlineSegment =
  | { kind: 'text'; value: string }
  | { kind: 'code'; value: string }
  | { kind: 'math'; tex: string; display: boolean };

const MATH_FENCE_LANGS = new Set(['math', 'latex', 'tex', 'katex']);

export function isMathFenceLanguage(rawLang: string): boolean {
  return MATH_FENCE_LANGS.has(rawLang.trim().toLowerCase());
}

/**
 * Checks whether `lines[startIndex]` begins a standalone display-math block
 * (`$$ ... $$` or `\[ ... \]`). Returns the extracted TeX and the next line index.
 */
export function matchBlockMath(lines: readonly string[], startIndex: number): BlockMathMatch | null {
  const firstRaw = lines[startIndex] ?? '';
  const first = firstRaw.trim();

  // Case 1: $$ ... $$
  if (first.startsWith('$$')) {
    const afterOpen = first.slice(2);
    // Single-line $$ expr $$
    if (afterOpen.length >= 2 && afterOpen.endsWith('$$')) {
      const inner = afterOpen.slice(0, -2).trim();
      if (inner.length > 0) {
        return { tex: inner, nextIndex: startIndex + 1 };
      }
    }
    // Multi-line $$ ... $$
    const body: string[] = [];
    if (afterOpen.trim()) body.push(afterOpen);
    let i = startIndex + 1;
    while (i < lines.length) {
      const raw = lines[i] ?? '';
      const trimmed = raw.trim();
      if (trimmed === '$$') {
        return { tex: body.join('\n').trim(), nextIndex: i + 1 };
      }
      if (trimmed.endsWith('$$')) {
        const beforeClose = raw.replace(/\$\$\s*$/, '');
        if (beforeClose.trim()) body.push(beforeClose);
        return { tex: body.join('\n').trim(), nextIndex: i + 1 };
      }
      body.push(raw);
      i++;
    }
    // Unclosed $$ (e.g. while live-typing in split preview) — render gracefully if non-empty.
    const fallback = body.join('\n').trim();
    return fallback ? { tex: fallback, nextIndex: i } : null;
  }

  // Case 2: \[ ... \]
  if (first.startsWith('\\[')) {
    const afterOpen = first.slice(2);
    if (afterOpen.endsWith('\\]')) {
      const inner = afterOpen.slice(0, -2).trim();
      if (inner.length > 0) {
        return { tex: inner, nextIndex: startIndex + 1 };
      }
    }
    const body: string[] = [];
    if (afterOpen.trim()) body.push(afterOpen);
    let i = startIndex + 1;
    while (i < lines.length) {
      const raw = lines[i] ?? '';
      const trimmed = raw.trim();
      if (trimmed === '\\]') {
        return { tex: body.join('\n').trim(), nextIndex: i + 1 };
      }
      if (trimmed.endsWith('\\]')) {
        const beforeClose = raw.replace(/\\\]\s*$/, '');
        if (beforeClose.trim()) body.push(beforeClose);
        return { tex: body.join('\n').trim(), nextIndex: i + 1 };
      }
      body.push(raw);
      i++;
    }
    const fallback = body.join('\n').trim();
    return fallback ? { tex: fallback, nextIndex: i } : null;
  }

  return null;
}

export function isBlockMathStart(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith('$$') || trimmed.startsWith('\\[');
}

function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= '0' && ch <= '9';
}

function isWhitespace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function isEscaped(text: string, idx: number): boolean {
  let slashes = 0;
  let pos = idx - 1;
  while (pos >= 0 && text[pos] === '\\') {
    slashes++;
    pos--;
  }
  return slashes % 2 === 1;
}

/**
 * Splits a Markdown inline string into ordered `text`, `code`, and `math` segments
 * before bold/italic/link parsing so symbols inside code or LaTeX (`*`, `_`, `~`, `[...]`)
 * are never corrupted by Markdown inline formatting.
 */
export function splitInlineCodeAndMath(text: string): InlineSegment[] {
  const out: InlineSegment[] = [];
  let buf = '';
  let i = 0;

  const flushText = (): void => {
    if (buf) {
      out.push({ kind: 'text', value: buf });
      buf = '';
    }
  };

  while (i < text.length) {
    const ch = text[i] ?? '';

    // 1. Inline code span (`...` or ``...``) takes top precedence.
    if (ch === '`' && !isEscaped(text, i)) {
      let ticks = 1;
      while (text[i + ticks] === '`') ticks++;
      const delim = '`'.repeat(ticks);
      const closeAt = text.indexOf(delim, i + ticks);
      if (closeAt !== -1) {
        const content = text.slice(i + ticks, closeAt);
        if (!content.includes('\n')) {
          flushText();
          out.push({ kind: 'code', value: content });
          i = closeAt + ticks;
          continue;
        }
      }
      buf += delim;
      i += ticks;
      continue;
    }

    // 2. Escaped dollar sign `\$` -> literal `$`.
    if (ch === '\\' && text[i + 1] === '$') {
      buf += '$';
      i += 2;
      continue;
    }

    // 3. Inline LaTeX `\(...\)` or `\[...\]`
    if (ch === '\\' && (text[i + 1] === '(' || text[i + 1] === '[') && !isEscaped(text, i)) {
      const display = text[i + 1] === '[';
      const closeSeq = display ? '\\]' : '\\)';
      let search = i + 2;
      let found = -1;
      while (search < text.length) {
        const idx = text.indexOf(closeSeq, search);
        if (idx === -1) break;
        if (!isEscaped(text, idx)) {
          found = idx;
          break;
        }
        search = idx + 2;
      }
      if (found !== -1) {
        const tex = text.slice(i + 2, found).trim();
        if (tex.length > 0) {
          flushText();
          out.push({ kind: 'math', tex, display });
          i = found + 2;
          continue;
        }
      }
    }

    // 4. Inline `$$ ... $$`
    if (ch === '$' && text[i + 1] === '$' && !isEscaped(text, i)) {
      let search = i + 2;
      let found = -1;
      while (search < text.length) {
        const idx = text.indexOf('$$', search);
        if (idx === -1) break;
        if (!isEscaped(text, idx)) {
          found = idx;
          break;
        }
        search = idx + 2;
      }
      if (found !== -1) {
        const tex = text.slice(i + 2, found).trim();
        if (tex.length > 0) {
          flushText();
          out.push({ kind: 'math', tex, display: true });
          i = found + 2;
          continue;
        }
      }
    }

    // 5. Inline `$ ... $` (Pandoc/GitHub currency-safe rules)
    if (ch === '$' && text[i + 1] !== '$' && !isEscaped(text, i)) {
      const next = text[i + 1];
      // Opening `$` cannot be followed by whitespace or end-of-string.
      if (next !== undefined && !isWhitespace(next)) {
        let search = i + 1;
        let found = -1;
        while (search < text.length) {
          const idx = text.indexOf('$', search);
          if (idx === -1) break;
          // Stop if it's an escaped `\$` or double `$$`.
          if (isEscaped(text, idx)) {
            search = idx + 1;
            continue;
          }
          if (text[idx + 1] === '$') {
            search = idx + 2;
            continue;
          }
          // Closing `$` cannot be preceded by whitespace and cannot be followed by a digit.
          const prevChar = text[idx - 1];
          const afterChar = text[idx + 1];
          if (!isWhitespace(prevChar) && !isDigit(afterChar)) {
            found = idx;
            break;
          }
          search = idx + 1;
        }

        if (found !== -1) {
          const tex = text.slice(i + 1, found);
          if (tex.trim().length > 0 && !tex.includes('\n')) {
            flushText();
            out.push({ kind: 'math', tex: tex.trim(), display: false });
            i = found + 1;
            continue;
          }
        }
      }
    }

    buf += ch;
    i++;
  }

  flushText();
  return out;
}
