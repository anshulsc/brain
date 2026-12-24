import { describe, expect, it } from 'vitest';

import { classifyAttachment, extractAttachmentFromBase64 } from './attachments.js';
import { rankModels } from '../../../../shared/ipc/ai.js';

describe('chat attachments', () => {
  it('classifies markdown, pdf, code, documents, images, and binaries cleanly', () => {
    expect(classifyAttachment('notes.md')).toEqual({ ext: '.md', kind: 'markdown' });
    expect(classifyAttachment('paper.PDF')).toEqual({ ext: '.pdf', kind: 'pdf' });
    expect(classifyAttachment('index.tsx')).toEqual({ ext: '.tsx', kind: 'code' });
    expect(classifyAttachment('spec.docx')).toEqual({ ext: '.docx', kind: 'document' });
    expect(classifyAttachment('diagram.png')).toEqual({ ext: '.png', kind: 'image' });
    expect(classifyAttachment('archive.zip')).toEqual({ ext: '.zip', kind: 'binary' });
  });

  it('extracts markdown and text attachments from base64', async () => {
    const md = '# Architecture\n\nHello Brain.';
    const result = await extractAttachmentFromBase64(
      'plan.md',
      Buffer.from(md, 'utf8').toString('base64'),
    );
    expect(result.name).toBe('plan.md');
    expect(result.kind).toBe('markdown');
    expect(result.text).toBe(md);
    expect(result.truncated).toBe(false);
  });

  it('falls back to pdfFallback for scanned PDFs and returns metadata for binaries', async () => {
    const fakePdf = Buffer.from('%PDF-1.4\n%binary', 'latin1').toString('base64');
    const pdf = await extractAttachmentFromBase64('scan.pdf', fakePdf, {
      helperPath: null,
      pdfFallback: () => Promise.resolve('Extracted PDF summary'),
    });
    expect(pdf.kind).toBe('pdf');
    expect(pdf.text).toBe('Extracted PDF summary');

    const bin = Buffer.from([0x00, 0x01, 0x02, 0xff]).toString('base64');
    const binaryResult = await extractAttachmentFromBase64('blob.bin', bin);
    expect(binaryResult.kind).toBe('binary');
    expect(binaryResult.text).toBe('');
    expect(binaryResult.note).toContain('Binary');
  });

  it('ranks live dynamic Gemini, Claude, and OpenAI models with newest capably first', () => {
    const rankedGemini = rankModels('gemini', [
      'gemini-1.5-flash',
      'text-embedding-004',
      'gemini-3.8-flash',
      'gemini-3.5-pro',
      'gemini-3.5-flash-tts',
      'gemini-2.5-pro',
    ]);
    expect(rankedGemini).toEqual([
      'gemini-3.8-flash',
      'gemini-3.5-pro',
      'gemini-2.5-pro',
      'gemini-1.5-flash',
    ]);

    const rankedClaude = rankModels('anthropic', [
      'claude-haiku-4-5',
      'claude-opus-5-5',
      'claude-sonnet-4-6',
    ]);
    expect(rankedClaude[0]).toBe('claude-opus-5-5');
    expect(rankedClaude[1]).toBe('claude-sonnet-4-6');
  });
});
