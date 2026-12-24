import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { promisify } from 'node:util';
import type { AiAttachment, AiAttachmentKind } from '../../../../shared/ipc/ai.js';

const execFileAsync = promisify(execFile);

export const MAX_ATTACHMENT_BYTES = 15_000_000;
export const MAX_ATTACHMENT_CHARS = 120_000;

const CODE_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.rb', '.go', '.rs', '.swift',
  '.java', '.kt', '.c', '.cc', '.cpp', '.h', '.hpp', '.cs', '.php', '.sh', '.zsh',
  '.bash', '.sql', '.json', '.jsonc', '.yaml', '.yml', '.toml', '.ini', '.env',
  '.xml', '.html', '.htm', '.css', '.scss', '.less', '.graphql', '.proto', '.vue', '.svelte',
]);
const TEXT_EXTS = new Set(['.txt', '.csv', '.tsv', '.log', '.org', '.rst', '.tex', '.diff', '.patch']);
const OFFICE_EXTS = new Set(['.docx', '.doc', '.rtf', '.rtfd', '.odt', '.webarchive']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.heic', '.tiff', '.svg']);

export function classifyAttachment(fileName: string): { ext: string; kind: AiAttachmentKind } {
  const ext = extname(fileName).toLowerCase();
  if (ext === '.md' || ext === '.mdx' || ext === '.markdown') return { ext, kind: 'markdown' };
  if (ext === '.pdf') return { ext, kind: 'pdf' };
  if (OFFICE_EXTS.has(ext)) return { ext, kind: 'document' };
  if (IMAGE_EXTS.has(ext)) return { ext, kind: 'image' };
  if (CODE_EXTS.has(ext)) return { ext, kind: 'code' };
  if (TEXT_EXTS.has(ext)) return { ext, kind: 'text' };
  return { ext, kind: 'binary' };
}

function clampText(raw: string): { text: string; truncated: boolean } {
  if (raw.length <= MAX_ATTACHMENT_CHARS) return { text: raw, truncated: false };
  return { text: raw.slice(0, MAX_ATTACHMENT_CHARS), truncated: true };
}

function looksBinary(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
  for (const byte of sample) {
    if (byte === 0) return true;
  }
  return false;
}

export interface AttachmentExtractOptions {
  helperPath?: string | null;
  pdfFallback?: (pdfBase64: string) => Promise<string>;
}

async function extractPdfViaHelper(
  filePath: string,
  helperPath: string | null | undefined,
): Promise<{ text: string; pageCount?: number; truncated: boolean } | null> {
  if (!helperPath || !existsSync(helperPath)) return null;
  try {
    const { stdout } = await execFileAsync(helperPath, ['pdf-text', filePath], {
      timeout: 20_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const parsed = JSON.parse(stdout.trim()) as { pageCount?: unknown; text?: unknown; truncated?: unknown };
    const text = typeof parsed.text === 'string' ? parsed.text : '';
    const pageCount = typeof parsed.pageCount === 'number' ? parsed.pageCount : undefined;
    const truncated = parsed.truncated === true;
    return { text, truncated, ...(pageCount !== undefined ? { pageCount } : {}) };
  } catch {
    return null;
  }
}

async function extractViaTextutil(filePath: string): Promise<string | null> {
  if (process.platform !== 'darwin' || !existsSync('/usr/bin/textutil')) return null;
  try {
    const { stdout } = await execFileAsync(
      '/usr/bin/textutil',
      ['-convert', 'txt', '-stdout', filePath],
      { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 },
    );
    return stdout;
  } catch {
    return null;
  }
}

export async function extractAttachmentFromPath(
  filePath: string,
  options: AttachmentExtractOptions = {},
): Promise<AiAttachment> {
  const stats = statSync(filePath);
  if (stats.size > MAX_ATTACHMENT_BYTES) {
    throw new Error(`${basename(filePath)} is larger than 15 MB.`);
  }
  const buffer = readFileSync(filePath);
  return extractAttachmentFromBuffer(basename(filePath), buffer, filePath, options);
}

export async function extractAttachmentFromBase64(
  name: string,
  base64: string,
  options: AttachmentExtractOptions = {},
): Promise<AiAttachment> {
  const cleanName = basename(name || 'attachment');
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length > MAX_ATTACHMENT_BYTES) {
    throw new Error(`${cleanName} is larger than 15 MB.`);
  }
  const { kind } = classifyAttachment(cleanName);
  if (kind === 'pdf' || kind === 'document') {
    const dir = mkdtempSync(join(tmpdir(), 'brain-attach-'));
    const tempFile = join(dir, cleanName.replace(/[^\w.-]/g, '_'));
    try {
      writeFileSync(tempFile, buffer);
      return await extractAttachmentFromBuffer(cleanName, buffer, tempFile, options);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return extractAttachmentFromBuffer(cleanName, buffer, null, options);
}

async function extractAttachmentFromBuffer(
  name: string,
  buffer: Buffer,
  diskPath: string | null,
  options: AttachmentExtractOptions,
): Promise<AiAttachment> {
  const { ext, kind } = classifyAttachment(name);
  const id = `att-${randomUUID().slice(0, 8)}`;

  if (kind === 'pdf') {
    const native = diskPath ? await extractPdfViaHelper(diskPath, options.helperPath) : null;
    if (native && native.text.trim().length > 0) {
      const clamped = clampText(native.text);
      return {
        id,
        name,
        ext,
        kind,
        sizeBytes: buffer.length,
        text: clamped.text,
        truncated: native.truncated || clamped.truncated,
        ...(native.pageCount !== undefined ? { pageCount: native.pageCount } : {}),
      };
    }
    if (options.pdfFallback) {
      try {
        const extracted = await options.pdfFallback(buffer.toString('base64'));
        const clamped = clampText(extracted);
        return {
          id,
          name,
          ext,
          kind,
          sizeBytes: buffer.length,
          text: clamped.text,
          truncated: clamped.truncated,
          ...(native?.pageCount !== undefined ? { pageCount: native.pageCount } : {}),
          note: 'Extracted with Gemini PDF reader',
        };
      } catch {
        // Fall through to helpful notice below.
      }
    }
    return {
      id,
      name,
      ext,
      kind,
      sizeBytes: buffer.length,
      text: '',
      truncated: false,
      ...(native?.pageCount !== undefined ? { pageCount: native.pageCount } : {}),
      note: 'No selectable text found (scanned PDF). Add a Gemini key for OCR.',
    };
  }

  if (kind === 'document' && diskPath) {
    const converted = await extractViaTextutil(diskPath);
    if (converted && converted.trim().length > 0) {
      const clamped = clampText(converted);
      return { id, name, ext, kind, sizeBytes: buffer.length, text: clamped.text, truncated: clamped.truncated };
    }
  }

  if (ext === '.svg' || kind === 'markdown' || kind === 'code' || kind === 'text' || (!looksBinary(buffer) && kind === 'binary')) {
    const clamped = clampText(buffer.toString('utf8'));
    return {
      id,
      name,
      ext,
      kind: kind === 'binary' ? 'text' : kind,
      sizeBytes: buffer.length,
      text: clamped.text,
      truncated: clamped.truncated,
    };
  }

  return {
    id,
    name,
    ext,
    kind,
    sizeBytes: buffer.length,
    text: '',
    truncated: false,
    note: `Binary ${ext || 'file'} attached (${String(Math.max(1, Math.round(buffer.length / 1024)))} KB metadata only).`,
  };
}
