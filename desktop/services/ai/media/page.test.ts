import { describe, expect, it } from 'vitest';
import { isPublicHost, PAGE_TEXT_LIMIT, readPage } from './page.js';

describe('readPage', () => {
  it('takes the title, description and visible text, and drops scripts', () => {
    const page = readPage(
      'https://example.com/a',
      `<html><head><title>Plain &amp; Simple</title>
       <meta name="description" content="A short piece.">
       <script>var hidden = 1;</script><style>p{}</style></head>
       <body><h1>Heading</h1><p>First&nbsp;line.</p><p>Second &#8212; line.</p></body></html>`,
    );
    expect(page).toEqual({
      url: 'https://example.com/a',
      title: 'Plain & Simple',
      description: 'A short piece.',
      text: 'Heading\nFirst line.\nSecond — line.',
      truncated: false,
    });
  });

  it('prefers Open Graph and says when the text was cut', () => {
    const page = readPage('https://example.com', `<meta property="og:title" content="OG"><title>T</title><p>${'x'.repeat(PAGE_TEXT_LIMIT + 5)}</p>`);
    expect(page.title).toBe('OG');
    expect(page.text).toHaveLength(PAGE_TEXT_LIMIT);
    expect(page.truncated).toBe(true);
  });
});

describe('isPublicHost', () => {
  it.each(['example.com', 'arxiv.org', '8.8.8.8', '172.32.0.1'])('allows %s', (host) => {
    expect(isPublicHost(host)).toBe(true);
  });

  it.each(['localhost', 'printer.local', 'intranet', '127.0.0.1', '10.0.0.5', '192.168.1.1', '172.16.0.1', '169.254.169.254', '[::1]', 'fe80::1'])(
    'refuses %s',
    (host) => {
      expect(isPublicHost(host)).toBe(false);
    },
  );
});
