import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DESKTOP_CSP } from './security.js';
import {
  MAX_VISUAL_BYTES,
  pruneOrphanVisualDirs,
  resolveVisualAsset,
  VISUAL_CSP,
} from './visualProtocol.js';

describe('brain-visual sandboxed protocol', () => {
  it('serves valid HTML visual wrapped with host theme/resize shim and zero-network CSP', () => {
    const root = mkdtempSync(join(tmpdir(), 'brain-visual-test-'));
    const dir = join(root, 'disp_abc123');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'chart.html'),
      '<html><head><title>C</title></head><body><svg></svg></body></html>',
      'utf8',
    );
    try {
      const res = resolveVisualAsset(root, 'brain-visual://asset/disp_abc123/chart.html?fid=1');
      expect(res.status).toBe(200);
      expect(res.contentType).toContain('text/html');
      expect(res.body).toContain('brain-visual-theme');
      expect(res.body).toContain('brain-visual:resize');
      expect(res.body).toContain('<svg></svg>');
      expect(VISUAL_CSP).toContain("connect-src 'none'");
      expect(VISUAL_CSP).toContain("media-src 'none'");
      expect(DESKTOP_CSP).toContain('frame-src brain-visual:');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('blocks path traversal, non-html files, symlinks outside root, and >512 KB visuals', () => {
    const root = mkdtempSync(join(tmpdir(), 'brain-visual-sec-'));
    const outside = mkdtempSync(join(tmpdir(), 'brain-visual-out-'));
    const dir = join(root, 'disp_1234');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(outside, 'secret.html'), '<h1>secret</h1>', 'utf8');
    symlinkSync(join(outside, 'secret.html'), join(dir, 'link.html'));
    writeFileSync(join(dir, 'huge.html'), 'x'.repeat(MAX_VISUAL_BYTES + 16), 'utf8');
    try {
      expect(
        resolveVisualAsset(root, 'brain-visual://asset/disp_1234/..%2Fsecret.html').status,
      ).toBe(403);
      expect(resolveVisualAsset(root, 'brain-visual://asset/disp_1234/script.js').status).toBe(403);
      expect(resolveVisualAsset(root, 'brain-visual://asset/disp_1234/link.html').status).toBe(403);
      expect(resolveVisualAsset(root, 'brain-visual://asset/disp_1234/huge.html').status).toBe(413);
      expect(resolveVisualAsset(root, 'brain-visual://other/disp_1234/chart.html').status).toBe(
        404,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('returns 404 instead of throwing when a visual target has disappeared', () => {
    const root = mkdtempSync(join(tmpdir(), 'brain-visual-missing-'));
    const dir = join(root, 'disp_gone');
    mkdirSync(dir, { recursive: true });
    symlinkSync(join(dir, 'deleted.html'), join(dir, 'gone.html'));
    try {
      expect(() =>
        resolveVisualAsset(root, 'brain-visual://asset/disp_gone/gone.html'),
      ).not.toThrow();
      expect(resolveVisualAsset(root, 'brain-visual://asset/disp_gone/gone.html').status).toBe(404);
      expect(
        resolveVisualAsset(join(root, 'missing-root'), 'brain-visual://asset/disp_gone/gone.html')
          .status,
      ).toBe(404);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('prunes only inactive dispatch directories', () => {
    const root = mkdtempSync(join(tmpdir(), 'brain-visual-prune-'));
    mkdirSync(join(root, 'disp_active'));
    mkdirSync(join(root, 'disp_stale'));
    mkdirSync(join(root, '.keep'));
    writeFileSync(join(root, 'disp_file'), 'keep');
    try {
      expect(pruneOrphanVisualDirs(root, new Set(['disp_active']))).toBe(1);
      expect(existsSync(join(root, 'disp_active'))).toBe(true);
      expect(existsSync(join(root, 'disp_stale'))).toBe(false);
      expect(existsSync(join(root, '.keep'))).toBe(true);
      expect(existsSync(join(root, 'disp_file'))).toBe(true);
      expect(pruneOrphanVisualDirs(join(root, 'missing'), new Set())).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
