import { app, BrowserWindow, dialog, type WebContents } from 'electron';
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { createExportArtifact } from '../notes/artifacts.js';
import type { AiNoteExportFormat } from '../../../../shared/ipc/ai.js';

const FORMAT: Record<AiNoteExportFormat, { extension: string; label: string }> = {
  markdown: { extension: 'md', label: 'Markdown' },
  html: { extension: 'html', label: 'HTML' },
  text: { extension: 'txt', label: 'Plain text' },
  pdf: { extension: 'pdf', label: 'PDF' },
  docx: { extension: 'docx', label: 'Word document' },
};

export async function printPdf(html: string): Promise<Buffer> {
  const page = new BrowserWindow({
    show: false,
    width: 900,
    height: 1200,
    webPreferences: {
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      javascript: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });
  try {
    page.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    page.webContents.on('will-navigate', (event) => {
      event.preventDefault();
    });
    const encoded = Buffer.from(html, 'utf8').toString('base64');
    await page.loadURL(`data:text/html;charset=utf-8;base64,${encoded}`);
    const data = await page.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: true,
      generateTaggedPDF: true,
      generateDocumentOutline: true,
      margins: { top: 0.55, bottom: 0.55, left: 0.65, right: 0.65 },
    });
    if (data.subarray(0, 5).toString('latin1') !== '%PDF-')
      throw new Error('Electron returned an invalid PDF.');
    return data;
  } finally {
    if (!page.isDestroyed()) page.destroy();
  }
}

function saveArtifact(path: string, data: Buffer, replace: boolean): void {
  const temporary = join(dirname(path), `.brain-export-${String(process.pid)}-${randomUUID()}.tmp`);
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temporary, 'wx', 0o600);
    writeFileSync(descriptor, data);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    if (replace) renameSync(temporary, path);
    else {
      linkSync(temporary, path);
      rmSync(temporary);
    }
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
    rmSync(temporary, { force: true });
  }
}

export async function exportNote(
  owner: WebContents,
  name: string,
  markdown: string,
  format: AiNoteExportFormat,
): Promise<{ exportedTo: string } | { canceled: true }> {
  const window = BrowserWindow.fromWebContents(owner);
  const saveWindow = window && !window.isDestroyed() ? window : null;
  const selected = await (saveWindow
    ? dialog.showSaveDialog(saveWindow, {
        title: `Export ${name}`,
        defaultPath: join(app.getPath('documents'), `${name}.${FORMAT[format].extension}`),
        buttonLabel: 'Export',
        nameFieldLabel: 'Export as',
        filters: [{ name: FORMAT[format].label, extensions: [FORMAT[format].extension] }],
      })
    : dialog.showSaveDialog({
        title: `Export ${name}`,
        defaultPath: join(app.getPath('documents'), `${name}.${FORMAT[format].extension}`),
        buttonLabel: 'Export',
        nameFieldLabel: 'Export as',
        filters: [{ name: FORMAT[format].label, extensions: [FORMAT[format].extension] }],
      }));
  if (selected.canceled || !selected.filePath) return { canceled: true };
  const path = selected.filePath;
  const replace = existsSync(path);
  if (replace) {
    const confirmWindow = window && !window.isDestroyed() ? window : null;
    const confirmed = await (confirmWindow
      ? dialog.showMessageBox(confirmWindow, {
          type: 'warning',
          title: 'Replace existing export?',
          message: `${path} already exists.`,
          detail: 'Exporting will replace that file.',
          buttons: ['Cancel', 'Replace'],
          defaultId: 0,
          cancelId: 0,
        })
      : dialog.showMessageBox({
          type: 'warning',
          title: 'Replace existing export?',
          message: `${path} already exists.`,
          detail: 'Exporting will replace that file.',
          buttons: ['Cancel', 'Replace'],
          defaultId: 0,
          cancelId: 0,
        }));
    if (confirmed.response !== 1) return { canceled: true };
  }
  const data = await createExportArtifact(format, markdown, printPdf);
  try {
    saveArtifact(path, data, replace);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not save the export: ${reason}`, { cause: error });
  }
  return { exportedTo: path };
}
