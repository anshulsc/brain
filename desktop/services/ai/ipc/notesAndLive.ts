import { app, ipcMain, shell, type WebContents } from 'electron';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { NotebookEditorState } from '../notes/editorState.js';
import {
  isNoteName,
  listNotes,
  MAX_NOTE_CHARS,
  NoteError,
  readNote,
  removeNote,
  renameNote,
  writeNote,
} from '../notes/notes.js';
import { exportNote } from '../media/export.js';
import {
  latestGeminiLive,
  liveAudio,
  liveHistory,
  liveText,
  liveToolResponse,
  readGeminiLiveModels,
} from '../live/live.js';
import { openLive, type LiveConnection } from '../live/liveSession.js';
import { ADAPTERS } from '../providers/providers.js';
import {
  AI_CHANNELS,
  AI_NOTE_EXPORT_FORMATS,
  isGeminiVoice,
  type AiNoteExportFormat,
  type AiNoteResponse,
  type AiToolResult,
  type LiveClientMessage,
  type LiveStartRequest,
} from '../../../../shared/ipc/ai.js';
import { fromApp, handle, keyFor } from './context.js';
import { send } from './http.js';

const writeNoteFolder = (dir: string): void => {
  mkdirSync(dir, { recursive: true });
};
const notebook = (): string => join(app.getPath('userData'), 'assistant-notes');
const editorState = new NotebookEditorState();

function isExportFormat(value: unknown): value is AiNoteExportFormat {
  return AI_NOTE_EXPORT_FORMATS.some((format) => format === value);
}

function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function assertDraft(content: unknown): asserts content is string {
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new NoteError('NOTE_EMPTY', 'A note cannot be empty; delete it instead.');
  }
  if (content.length > MAX_NOTE_CHARS) {
    throw new NoteError(
      'NOTE_TOO_LARGE',
      `A note holds at most ${String(MAX_NOTE_CHARS)} characters. Split it.`,
    );
  }
}

async function notes(owner: WebContents, request: unknown): Promise<AiNoteResponse> {
  const item = (typeof request === 'object' && request !== null ? request : {}) as Record<
    string,
    unknown
  >;
  const { op } = item;
  const name = typeof item.name === 'string' ? item.name : '';
  const dir = notebook();
  if (op === 'read') {
    const text = readNote(dir, name);
    const index = listNotes(dir);
    return {
      notes: index,
      text,
      updatedAt: index.find((note) => note.name === name)?.updatedAt ?? 0,
    };
  }
  if (op === 'write') {
    if (!isNoteName(name)) {
      throw new NoteError('NOTE_INVALID_NAME', 'A note name is lowercase letters, digits and hyphens.');
    }
    editorState.assertAssistantMayChange(name);
    writeNote(dir, name, typeof item.content === 'string' ? item.content : '');
  } else if (op === 'save') {
    if (item.expectedUpdatedAt !== null && !isRevision(item.expectedUpdatedAt)) {
      throw new Error('Bad save revision.');
    }
    writeNote(dir, name, typeof item.content === 'string' ? item.content : '', {
      expectedUpdatedAt: item.expectedUpdatedAt,
    });
    editorState.saved(name);
  } else if (op === 'rename') {
    if (!isRevision(item.expectedUpdatedAt)) throw new Error('Bad rename revision.');
    const nextName = typeof item.nextName === 'string' ? item.nextName : '';
    renameNote(dir, name, nextName, item.expectedUpdatedAt);
    editorState.rename(name, nextName);
  } else if (op === 'remove') {
    if (item.expectedUpdatedAt !== undefined && !isRevision(item.expectedUpdatedAt)) {
      throw new Error('Bad remove revision.');
    }
    if (item.expectedUpdatedAt === undefined) editorState.assertAssistantMayChange(name);
    removeNote(dir, name, item.expectedUpdatedAt);
    editorState.saved(name);
  } else if (op === 'dirty') {
    if (!isNoteName(name) || typeof item.dirty !== 'boolean') {
      throw new Error('Bad notebook dirty state.');
    }
    editorState.mark(name, item.dirty);
  } else if (op === 'export') {
    if (!isNoteName(name)) {
      throw new NoteError('NOTE_INVALID_NAME', 'A note name is lowercase letters, digits and hyphens.');
    }
    if (!isExportFormat(item.format)) throw new Error('Unknown notebook export format.');
    if (item.content !== undefined) assertDraft(item.content);
    else if (editorState.isDirty(name)) {
      throw new NoteError('NOTE_DIRTY', 'Save your edits before exporting, or export the current draft.');
    }
    const content = item.content ?? readNote(dir, name);
    const result = await exportNote(owner, name, content, item.format);
    return { notes: listNotes(dir), ...result };
  } else if (op === 'reveal') {
    writeNoteFolder(dir);
    void shell.openPath(dir);
  } else if (op !== 'list') {
    throw new Error('Unknown notebook operation.');
  }
  const index = listNotes(dir);
  const updatedAt = index.find((note) => note.name === name)?.updatedAt;
  return { notes: index, ...(updatedAt !== undefined ? { updatedAt } : {}) };
}

function isToolResult(value: unknown): value is AiToolResult {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as Record<string, unknown>;
  return (
    typeof result.id === 'string' &&
    result.id.length <= 128 &&
    typeof result.name === 'string' &&
    result.name.length <= 128 &&
    typeof result.content === 'string' &&
    result.content.length <= 100_000 &&
    (result.isError === undefined || typeof result.isError === 'boolean')
  );
}

function isLiveStart(value: unknown): value is LiveStartRequest {
  if (typeof value !== 'object' || value === null) return false;
  const request = value as Record<string, unknown>;
  return (
    isGeminiVoice(request.voice) &&
    typeof request.system === 'string' &&
    Array.isArray(request.tools) &&
    request.tools.every((tool) => {
      if (typeof tool !== 'object' || tool === null) return false;
      const item = tool as Record<string, unknown>;
      return (
        typeof item.name === 'string' &&
        typeof item.description === 'string' &&
        typeof item.parameters === 'object'
      );
    }) &&
    Array.isArray(request.history) &&
    request.history.length <= 100 &&
    request.history.every((turn) => {
      if (typeof turn !== 'object' || turn === null) return false;
      const item = turn as Record<string, unknown>;
      return (
        (item.role === 'user' || item.role === 'model') &&
        typeof item.text === 'string' &&
        item.text.length <= 100_000
      );
    })
  );
}

function isLiveMessage(value: unknown): value is LiveClientMessage {
  if (typeof value !== 'object' || value === null) return false;
  const message = value as Record<string, unknown>;
  if (message.kind === 'audio') {
    return (
      typeof message.data === 'string' &&
      message.data.length > 0 &&
      message.data.length <= 500_000 &&
      /^[A-Za-z0-9+/=]+$/.test(message.data)
    );
  }
  if (message.kind === 'text') {
    return (
      typeof message.text === 'string' &&
      message.text.trim().length > 0 &&
      message.text.length <= 20_000
    );
  }
  if (message.kind === 'tools') {
    return (
      Array.isArray(message.results) &&
      message.results.length <= 100 &&
      message.results.every(isToolResult)
    );
  }
  return false;
}

let activeLive: { owner: WebContents; connection: LiveConnection; onDestroyed: () => void } | null = null;
let liveAbort: AbortController | null = null;
let liveGeneration = 0;

export function stopLive(): void {
  liveGeneration += 1;
  liveAbort?.abort();
  liveAbort = null;
  const current = activeLive;
  activeLive = null;
  if (current) {
    if (!current.owner.isDestroyed()) {
      current.owner.removeListener('destroyed', current.onDestroyed);
    }
    current.connection.close();
  }
}

export async function startLive(owner: WebContents, request: LiveStartRequest): Promise<void> {
  stopLive();
  if (owner.isDestroyed()) return;
  const generation = liveGeneration;
  const controller = new AbortController();
  liveAbort = controller;
  const key = await keyFor('gemini');
  if (generation !== liveGeneration || owner.isDestroyed()) return;
  const gemini = ADAPTERS.gemini;
  const models = await send(gemini.models(key), 15_000, controller.signal);
  if (generation !== liveGeneration || owner.isDestroyed()) return;
  const model = latestGeminiLive(readGeminiLiveModels(models));
  if (!model) throw new Error('Google lists no Gemini Live model for this key.');
  const connection = await openLive(
    key,
    model,
    request,
    liveHistory(request.history),
    (message) => {
      if (!owner.isDestroyed()) owner.send(AI_CHANNELS.liveEvent, message);
    },
    controller.signal,
  );
  if (liveAbort === controller) liveAbort = null;
  if (generation !== liveGeneration || owner.isDestroyed()) {
    connection.close();
    return;
  }
  const onDestroyed = (): void => {
    if (activeLive?.connection === connection) stopLive();
  };
  activeLive = { owner, connection, onDestroyed };
  owner.once('destroyed', onDestroyed);
}

function sendLive(message: LiveClientMessage): void {
  const connection = activeLive?.connection;
  if (!connection) {
    if (message.kind === 'audio') return;
    throw new Error('Talk mode is not connected.');
  }
  if (message.kind === 'audio') connection.send(liveAudio(message.data));
  else if (message.kind === 'text') connection.send(liveText(message.text));
  else connection.send(liveToolResponse(message.results));
}

export function registerNotesAndLiveIpc(): void {
  ipcMain.handle(AI_CHANNELS.notes, (event, request: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    return notes(event.sender, request);
  });
  ipcMain.handle(AI_CHANNELS.liveStart, (event, request: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    if (!isLiveStart(request)) throw new Error('Bad live request.');
    return startLive(event.sender, request);
  });
  handle(AI_CHANNELS.liveSend, (message) => {
    if (!isLiveMessage(message)) throw new Error('Bad live message.');
    sendLive(message);
  });
  handle(AI_CHANNELS.liveStop, stopLive);
}
