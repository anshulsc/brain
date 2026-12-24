import { markdownToDocx } from '../media/docx.js';
import { markdownTitle, markdownToStandaloneHtml, markdownToText } from './markdown.js';
import type { AiNoteExportFormat } from '../../../../shared/ipc/ai.js';

export type PdfPrinter = (html: string, title: string) => Promise<Buffer>;

/** Pure serialization is kept apart from the native save dialog and Electron PDF printer. */
export async function createExportArtifact(
  format: AiNoteExportFormat,
  markdown: string,
  printPdf: PdfPrinter,
): Promise<Buffer> {
  if (format === 'markdown') return Buffer.from(markdown, 'utf8');
  if (format === 'text') return Buffer.from(markdownToText(markdown), 'utf8');
  if (format === 'docx') return markdownToDocx(markdown);
  const title = markdownTitle(markdown);
  const html = markdownToStandaloneHtml(markdown, title);
  if (format === 'html') return Buffer.from(html, 'utf8');
  return printPdf(html, title);
}
