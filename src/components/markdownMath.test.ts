import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import temml from 'temml';

import { Markdown } from './Markdown';
import {
  isBlockMathStart,
  isMathFenceLanguage,
  matchBlockMath,
  splitInlineCodeAndMath,
} from './markdownMath';

describe('markdownMath (LaTeX block/inline parsing and Temml MathML rendering)', () => {
  it('parses single-line and multi-line $$...$$ and \\[...\\] display math blocks', () => {
    const single = matchBlockMath(['$$ E = mc^2 $$', 'after'], 0);
    expect(single).toEqual({ tex: 'E = mc^2', nextIndex: 1 });

    const multi = matchBlockMath(
      ['$$', '\\begin{aligned}', 'a &= b + c \\\\', 'd &= e + f', '\\end{aligned}', '$$', 'next'],
      0,
    );
    expect(multi).toEqual({
      tex: '\\begin{aligned}\na &= b + c \\\\\nd &= e + f\n\\end{aligned}',
      nextIndex: 6,
    });

    const bracketSingle = matchBlockMath(['\\[ \\int_0^1 x^2 \\, dx = \\frac{1}{3} \\]'], 0);
    expect(bracketSingle).toEqual({
      tex: '\\int_0^1 x^2 \\, dx = \\frac{1}{3}',
      nextIndex: 1,
    });

    const bracketMulti = matchBlockMath(['\\[', '\\sum_{i=1}^n i', '\\]', 'done'], 0);
    expect(bracketMulti).toEqual({ tex: '\\sum_{i=1}^n i', nextIndex: 3 });

    expect(isBlockMathStart('  $$x^2$$')).toBe(true);
    expect(isBlockMathStart('\\[x\\]')).toBe(true);
    expect(isBlockMathStart('plain paragraph')).toBe(false);
    expect(isMathFenceLanguage('latex')).toBe(true);
    expect(isMathFenceLanguage('MATH')).toBe(true);
    expect(isMathFenceLanguage('typescript')).toBe(false);
  });

  it('splits inline math ($...$, \\(...\\), $$...$$) while protecting inline code and currency amounts', () => {
    expect(splitInlineCodeAndMath('Energy is $E = mc^2$ and angle is \\(\\theta + \\alpha\\).')).toEqual([
      { kind: 'text', value: 'Energy is ' },
      { kind: 'math', tex: 'E = mc^2', display: false },
      { kind: 'text', value: ' and angle is ' },
      { kind: 'math', tex: '\\theta + \\alpha', display: false },
      { kind: 'text', value: '.' },
    ]);

    // Currency amounts must NEVER trigger inline math.
    expect(splitInlineCodeAndMath('It costs $5 and $10, or $5-$10 total.')).toEqual([
      { kind: 'text', value: 'It costs $5 and $10, or $5-$10 total.' },
    ]);

    // Escaped dollars render literally as $.
    expect(splitInlineCodeAndMath('Use \\$x\\$ to escape math.')).toEqual([
      { kind: 'text', value: 'Use $x$ to escape math.' },
    ]);

    // Inline code takes precedence over math delimiters, and asterisks inside math stay intact.
    expect(splitInlineCodeAndMath('Compare `$a * b$` with $a_1 * b_2$ and $$x^2$$.')).toEqual([
      { kind: 'text', value: 'Compare ' },
      { kind: 'code', value: '$a * b$' },
      { kind: 'text', value: ' with ' },
      { kind: 'math', tex: 'a_1 * b_2', display: false },
      { kind: 'text', value: ' and ' },
      { kind: 'math', tex: 'x^2', display: true },
      { kind: 'text', value: '.' },
    ]);
  });

  it('renders complex LaTeX equations into native MathML Core via temml', () => {
    const frac = temml.renderToString('\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}', {
      displayMode: true,
      throwOnError: false,
      trust: false,
    });
    expect(frac).toContain('<math');
    expect(frac).toContain('<mfrac>');
    expect(frac).toContain('<msqrt>');

    const matrix = temml.renderToString('\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}', {
      displayMode: true,
      throwOnError: false,
      trust: false,
    });
    expect(matrix).toContain('<mtable');
  });

  it('renders nested bold/italic around inline code and math without leaking raw ** markers', () => {
    const html = renderToStaticMarkup(
      createElement(Markdown, {
        variant: 'claude',
        source:
          '- **`workspace/my-project`**: the app (`brain/`)\n- **Filled in from `projects.md`:** see *$x \\perp y$*',
      }),
    );
    expect(html).not.toContain('**');
    expect(html).toContain('<strong');
    expect(html).toContain('<code');
    expect(html).toContain('workspace/my-project');
    expect(html).toContain('projects.md');
    expect(html).toContain('md-math-inline');
    expect(html).toContain('title="x \\perp y"');
  });
});
