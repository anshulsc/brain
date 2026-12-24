import type { AiAttachment } from '@/core/desktop/aiBridge';
import type { ChatAttachmentMeta } from './store';

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${String(Math.max(1, Math.round(kb)))} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

export function toAttachmentMeta(attachment: AiAttachment): ChatAttachmentMeta {
  return {
    name: attachment.name,
    kind: attachment.kind,
    sizeBytes: attachment.sizeBytes,
    ...(attachment.pageCount !== undefined ? { pageCount: attachment.pageCount } : {}),
  };
}

function sanitizeAttr(value: string): string {
  return value.replace(/["<>\\\r\n]/g, '_');
}

/** Composes the hidden model prompt with clean structured file blocks while keeping the visible message concise. */
export function buildPromptWithAttachments(
  userPrompt: string,
  attachments: readonly AiAttachment[],
): string {
  if (attachments.length === 0) return userPrompt;
  const blocks = attachments.map((file) => {
    const attrs = [
      `name="${sanitizeAttr(file.name)}"`,
      `kind="${file.kind}"`,
      `size="${formatFileSize(file.sizeBytes)}"`,
      ...(file.pageCount !== undefined ? [`pages="${String(file.pageCount)}"`] : []),
      ...(file.truncated ? ['truncated="true"'] : []),
    ].join(' ');
    const rawBody = file.text.trim()
      ? file.text
      : (file.note ?? 'Binary file attached (no plain text extracted).');
    // Neutralize literal closing tags inside untrusted file contents so they cannot escape the delimiter.
    const body = rawBody.replace(/<\/attached_file>/gi, '<\\/attached_file>');
    return `<attached_file ${attrs}>\n${body}\n</attached_file>`;
  });
  const intro = userPrompt.trim() || 'Please read and analyze the attached file(s).';
  return `${intro}\n\n${blocks.join('\n\n')}`;
}

export function readBrowserFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => {
      reject(new Error(`Could not read ${file.name}.`));
    };
    reader.readAsDataURL(file);
  });
}
