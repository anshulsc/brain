import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { extname } from 'node:path';
import { promisify } from 'node:util';
import type { OrchPdfInfo, OrchPdfOutlineItem, OrchPdfPageRender } from '../../../shared/ipc/orchestration.js';
import { resolveJailedExistingPath } from './worktree.js';

const execFileAsync = promisify(execFile);
const MAX_CONCURRENT_PDF_RENDERS = 2;

let activePdfRenders = 0;
const pdfRenderWaiters: Array<() => void> = [];

async function withPdfRenderSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activePdfRenders >= MAX_CONCURRENT_PDF_RENDERS) {
    await new Promise<void>((resolve) => {
      pdfRenderWaiters.push(resolve);
    });
  }
  activePdfRenders += 1;
  try {
    return await task();
  } finally {
    activePdfRenders = Math.max(0, activePdfRenders - 1);
    const next = pdfRenderWaiters.shift();
    if (next) next();
  }
}

function parseHelperJson(stdout: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(stdout.trim());
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('Unexpected PDF helper response shape.');
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new Error('Native PDF helper returned malformed JSON.');
  }
}

function assertPdfExtension(relPath: string): void {
  if (extname(relPath).toLowerCase() !== '.pdf') {
    throw new Error('File is not a PDF document.');
  }
}

export async function readWorkspacePdfInfo(
  workspacePath: string,
  relPath: string,
  helperPath: string,
): Promise<OrchPdfInfo | null> {
  assertPdfExtension(relPath);
  if (!existsSync(helperPath)) {
    throw new Error('Native PDF helper is unavailable on this platform.');
  }
  const { cleaned, full } = resolveJailedExistingPath(workspacePath, relPath);
  const { stdout } = await execFileAsync(helperPath, ['pdf-info', full], {
    timeout: 15_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  const parsed = parseHelperJson(stdout);
  const pageCount = typeof parsed.pageCount === 'number' && parsed.pageCount >= 0 ? parsed.pageCount : 0;
  const outline: OrchPdfOutlineItem[] = Array.isArray(parsed.outline)
    ? parsed.outline
        .map((entry): OrchPdfOutlineItem | null => {
          if (typeof entry !== 'object' || entry === null) return null;
          const rec = entry as Record<string, unknown>;
          if (typeof rec.title !== 'string' || typeof rec.pageIndex !== 'number') return null;
          return {
            title: rec.title,
            pageIndex: rec.pageIndex,
            level: typeof rec.level === 'number' ? rec.level : 0,
          };
        })
        .filter((item): item is OrchPdfOutlineItem => item !== null)
    : [];
  return {
    path: cleaned,
    pageCount,
    title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : null,
    author: typeof parsed.author === 'string' && parsed.author.trim() ? parsed.author.trim() : null,
    size: typeof parsed.size === 'number' ? parsed.size : 0,
    outline,
  };
}

export async function renderWorkspacePdfPage(
  workspacePath: string,
  relPath: string,
  pageIndex: number,
  scale: number,
  helperPath: string,
): Promise<OrchPdfPageRender | null> {
  assertPdfExtension(relPath);
  if (!existsSync(helperPath)) {
    throw new Error('Native PDF helper is unavailable on this platform.');
  }
  if (!Number.isInteger(pageIndex) || pageIndex < 0) {
    throw new Error('Invalid PDF page index.');
  }
  const safeScale = Number.isFinite(scale) ? Math.min(3, Math.max(0.75, scale)) : 2;
  const { full } = resolveJailedExistingPath(workspacePath, relPath);
  return withPdfRenderSlot(async () => {
    const { stdout } = await execFileAsync(
      helperPath,
      ['pdf-render', full, String(pageIndex), String(safeScale)],
      {
        timeout: 25_000,
        maxBuffer: 24 * 1024 * 1024,
      },
    );
    const parsed = parseHelperJson(stdout);
    if (typeof parsed.imageBase64 !== 'string' || !parsed.imageBase64) return null;
    return {
      pageIndex: typeof parsed.pageIndex === 'number' ? parsed.pageIndex : pageIndex,
      pageCount: typeof parsed.pageCount === 'number' ? parsed.pageCount : 0,
      width: typeof parsed.width === 'number' ? parsed.width : 0,
      height: typeof parsed.height === 'number' ? parsed.height : 0,
      mimeType: typeof parsed.mimeType === 'string' ? parsed.mimeType : 'image/png',
      imageBase64: parsed.imageBase64,
      text: typeof parsed.text === 'string' ? parsed.text : '',
    };
  });
}
