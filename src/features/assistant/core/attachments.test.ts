import { describe, expect, it } from 'vitest';

import type { AiAttachment } from '@/core/desktop/aiBridge';
import { buildPromptWithAttachments, formatFileSize, toAttachmentMeta } from './attachments';

describe('renderer attachment helpers', () => {
  it('formats byte sizes cleanly', () => {
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(4096)).toBe('4 KB');
    expect(formatFileSize(2 * 1024 * 1024)).toBe('2.0 MB');
  });

  it('wraps extracted attachments in structured blocks for the model prompt', () => {
    const file: AiAttachment = {
      id: 'att-1',
      name: 'research.pdf',
      ext: '.pdf',
      kind: 'pdf',
      sizeBytes: 24_576,
      text: '--- Page 1 ---\nKey findings.',
      truncated: false,
      pageCount: 3,
    };
    const prompt = buildPromptWithAttachments('Summarize this paper', [file]);
    expect(prompt).toContain('Summarize this paper');
    expect(prompt).toContain('<attached_file name="research.pdf" kind="pdf" size="24 KB" pages="3">');
    expect(prompt).toContain('Key findings.');
    expect(toAttachmentMeta(file)).toEqual({
      name: 'research.pdf',
      kind: 'pdf',
      sizeBytes: 24_576,
      pageCount: 3,
    });
  });
});
