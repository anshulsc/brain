import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { OrchPreviewAttachment } from '../../../shared/ipc/orchestration.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export function savePreviewAttachment(workspacePath: string, dataUrl: string): OrchPreviewAttachment {
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=\r\n]+)$/.exec(dataUrl);
  if (!match?.[1]) throw new Error('Preview attachment must be a PNG data URL.');
  const png = Buffer.from(match[1], 'base64');
  if (png.length === 0 || png.length > MAX_IMAGE_BYTES || !png.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Preview attachment is not a valid PNG within the 10 MiB limit.');
  }
  const tmpDir = join(resolve(workspacePath), '.brain', 'tmp');
  mkdirSync(tmpDir, { recursive: true });
  const name = `preview-${String(Date.now())}-${randomUUID().slice(0, 8)}.png`;
  const path = join(tmpDir, name);
  writeFileSync(path, png, { mode: 0o600 });
  return { path, chip: `#file:.brain/tmp/${name}` };
}
