import { describe, expect, it } from 'vitest';
import { createExportArtifact } from './artifacts.js';

const source = '# Exported note\n\n- [x] Checked\n\n| A & B | C |\n|---|---|\n| <unsafe> | **bold** |';
const unusedPrinter = (): Promise<Buffer> => Promise.reject(new Error('PDF printer was not expected'));

describe('notebook export artifacts', () => {
  it('keeps Markdown byte-for-byte and emits UTF-8 text and standalone HTML', async () => {
    expect((await createExportArtifact('markdown', source, unusedPrinter)).toString('utf8')).toBe(source);
    const text = await createExportArtifact('text', source, unusedPrinter);
    expect(text.toString('utf8')).toContain('[x] Checked');
    expect(text.toString('utf8')).toContain('A & B | C\n<unsafe> | bold');
    const html = (await createExportArtifact('html', source, unusedPrinter)).toString('utf8');
    expect(html).toMatch(/^<!doctype html>/);
    expect(html).toContain('<title>Exported note</title>');
    expect(html).toContain("default-src 'none'; script-src 'none'");
    expect(html).toContain('<td>&lt;unsafe&gt;</td><td><strong>bold</strong></td>');
  });

  it('uses the native PDF adapter with sanitized standalone HTML and preserves its signature', async () => {
    let printed = '';
    const pdf = Buffer.from('%PDF-1.7\nnative output\n%%EOF', 'latin1');
    const result = await createExportArtifact('pdf', source, (html) => {
      printed = html;
      return Promise.resolve(pdf);
    });
    expect(printed).toContain("script-src 'none'");
    expect(printed).not.toContain('<unsafe>');
    expect(result.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(result).toBe(pdf);
  });

  it('builds a DOCX Open XML ZIP with document, style and relationship parts', async () => {
    const result = await createExportArtifact('docx', source, unusedPrinter);
    expect(result.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    expect(result.includes(Buffer.from('PK\u0001\u0002', 'latin1'))).toBe(true);
    expect(result.subarray(-22, -18).toString('latin1')).toBe('PK\u0005\u0006');
    for (const entry of ['[Content_Types].xml', '_rels/.rels', 'word/_rels/document.xml.rels', 'word/document.xml', 'word/styles.xml']) {
      expect(result.includes(Buffer.from(entry))).toBe(true);
    }
    expect(result.includes(Buffer.from('Exported note'))).toBe(true);
    expect(result.includes(Buffer.from('☑ Checked'))).toBe(true);
    expect(result.includes(Buffer.from('&lt;unsafe&gt;'))).toBe(true);
    expect(result.includes(Buffer.from('<unsafe>'))).toBe(false);
  });
});
