import { describe, expect, it } from 'vitest';
import {
  markdownToHtml,
  markdownToStandaloneHtml,
  markdownToText,
  markdownTitle,
} from './markdown.js';

const fixture = `# Project **Atlas**

A paragraph with *emphasis*, **strong text**, ~~old text~~, \`inline <code>\`, and a [safe link](https://example.org/?a=1&b=2).

> A quoted **thought**
> on two lines.

- A regular item
- [x] Finished task with <literal> text
- [ ] Open task

3. Third item
4. Fourth item
   continued here

| Name | Done | Score |
|:-----|:----:|------:|
| Alpha & Beta | [x] | 10 |
| \`a|b\` | [ ] | 20 |

\`\`\`ts
const html = "<script>not executed</script>";
\`\`\`

---
`;

describe('notebook Markdown rendering', () => {
  it('renders supported CommonMark and GFM blocks and inline syntax', () => {
    const html = markdownToHtml(fixture);
    expect(html).toContain('<h1>Project <strong>Atlas</strong></h1>');
    expect(html).toContain('<em>emphasis</em>');
    expect(html).toContain('<del>old text</del>');
    expect(html).toContain('<code>inline &lt;code&gt;</code>');
    expect(html).toContain('href="https://example.org/?a=1&amp;b=2"');
    expect(html).toContain(
      '<blockquote><p>A quoted <strong>thought</strong> on two lines.</p></blockquote>',
    );
    expect(html).toContain(
      '<input type="checkbox" disabled checked> Finished task with &lt;literal&gt; text',
    );
    expect(html).toContain('<input type="checkbox" disabled> Open task');
    expect(html).toContain(
      '<ol start="3"><li>Third item</li><li>Fourth item continued here</li></ol>',
    );
    expect(html).toContain(
      '<pre><code class="language-ts">const html = &quot;&lt;script&gt;not executed&lt;/script&gt;&quot;;\n</code></pre>',
    );
    expect(html).toContain('<hr>');
  });

  it('renders GFM tables, escaped pipes, code spans and column alignment', () => {
    const html = markdownToHtml(fixture);
    expect(html).toContain(
      '<th align="left">Name</th><th align="center">Done</th><th align="right">Score</th>',
    );
    expect(html).toContain('<td align="left">Alpha &amp; Beta</td>');
    expect(html).toContain('<td align="left"><code>a|b</code></td>');
    expect(markdownToHtml('| A | B |\n|---|---|\n| one \\| two | three |')).toContain('one | two');
  });

  it('escapes raw HTML, image syntax, and unsafe link destinations', () => {
    const source =
      '# <img src=x onerror=alert(1)>\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1)) [also bad](data:text/html,<script>)\n\n![<b>alt text</b>](https://tracker.example/pixel.png)';
    const html = markdownToStandaloneHtml(source, '<script>title</script>');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('href="data:');
    expect(html).not.toContain('https://tracker.example/pixel.png');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;b&gt;alt text&lt;/b&gt;');
    expect(html).toContain('<title>&lt;script&gt;title&lt;/script&gt;</title>');
    expect(html).toContain("default-src 'none'; script-src 'none'");
  });

  it('preserves relative links without treating raw angle-bracket text as a link', () => {
    const source =
      'Read [related](./related.md) or <literal> but not [custom](unknown:destination).';
    expect(markdownToHtml(source)).toContain('<a href="./related.md">related</a>');
    expect(markdownToText(source)).toContain('related <./related.md>');
    expect(markdownToHtml(source)).toContain('&lt;literal&gt;');
    expect(markdownToText(source)).not.toContain('<unknown:destination>');
  });

  it('supports code spans, backslash escapes, autolinks and hard line breaks', () => {
    const html = markdownToHtml(
      'Use \\*literal stars\\* and `` a ` tick ``.  \nNext <https://example.org/a?x=1&y=2>.',
    );
    expect(html).toBe(
      '<p>Use *literal stars* and <code>a ` tick</code>.<br>\nNext <a href="https://example.org/a?x=1&amp;y=2">https://example.org/a?x=1&amp;y=2</a>.</p>',
    );
  });

  it('exports readable plain text without losing task or table information', () => {
    const text = markdownToText(fixture);
    expect(text).toContain(
      'Project Atlas\n\nA paragraph with emphasis, strong text, old text, inline <code>, and a safe link <https://example.org/?a=1&b=2>.',
    );
    expect(text).toContain('> A quoted thought on two lines.');
    expect(text).toContain(
      '- A regular item\n[x] Finished task with <literal> text\n[ ] Open task',
    );
    expect(text).toContain('3. Third item\n4. Fourth item continued here');
    expect(text).toContain('Name | Done | Score\nAlpha & Beta | [x] | 10\na|b | [ ] | 20');
    expect(text).toContain('const html = "<script>not executed</script>";');
    expect(text).not.toContain('**strong**');
  });

  it('derives a title from the first heading', () => {
    expect(markdownTitle('# A **useful** title')).toBe('A useful title');
  });
});
