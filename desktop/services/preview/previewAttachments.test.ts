import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { savePreviewAttachment } from './previewAttachments.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

describe('preview attachments', () => {
  it('writes a real PNG under .brain/tmp and returns a workspace-relative chip', () => {
    const workspace = mkdtempSync(join(tmpdir(), 'brain-preview-attachment-'));
    try {
      const result = savePreviewAttachment(workspace, `data:image/png;base64,${PNG.toString('base64')}`);
      expect(result.path.startsWith(join(workspace, '.brain', 'tmp'))).toBe(true);
      expect(result.chip).toMatch(/^#file:\.brain\/tmp\/preview-.*\.png$/);
      expect(readFileSync(result.path)).toEqual(PNG);
      expect(existsSync(result.path)).toBe(true);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('rejects non-PNG data URLs', () => {
    expect(() => savePreviewAttachment('/tmp', 'data:text/plain;base64,aGVsbG8=')).toThrow('PNG');
    expect(() => savePreviewAttachment('/tmp', 'data:image/png;base64,aGVsbG8=')).toThrow('valid PNG');
  });
});
