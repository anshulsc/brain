import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { join } from 'node:path';
import { safeExternalUrl } from '../../../main/security.js';
import {
  extractAttachmentFromBase64,
  extractAttachmentFromPath,
} from '../media/attachments.js';
import { isPublicHost, readPage } from '../media/page.js';
import {
  BING,
  BRAVE,
  DUCKDUCKGO,
  readEngine,
  searchInTurn,
  type SearchAttempt,
  type WebEngine,
} from '../media/search.js';
import { readPlaylist, readVideo, youtubeTarget } from '../media/youtube.js';
import {
  ADAPTERS,
  pdfRequest,
  readSearch,
  readSpeech,
  searchRequest,
  speechRequest,
  transcriptionRequest,
} from '../providers/providers.js';
import {
  AI_CHANNELS,
  isGeminiVoice,
  latestFlash,
  latestFlashLite,
  latestGeminiTts,
  type AiPage,
  type AiSearch,
  type GeminiVoice,
} from '../../../../shared/ipc/ai.js';
import { fromApp, handle, hasKeyFor, keyFor } from './context.js';
import { geminiLite, send, Unavailable } from './http.js';

const PAGE_BYTES_LIMIT = 2_000_000;
const AUDIO_BASE64_LIMIT = 8_000_000;
const PDF_BYTES_LIMIT = 15_000_000;

const BROWSER =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

export async function readResponseBounded(
  response: Response,
  maxBytes: number,
  mode: 'truncate' | 'reject',
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (mode === 'reject') {
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`Response exceeds the ${String(maxBytes)} byte limit.`);
    }
  }
  if (!response.body) return { bytes: new Uint8Array(), truncated: false };

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (total + value.byteLength > maxBytes) {
        if (mode === 'truncate') {
          const remaining = Math.max(0, maxBytes - total);
          if (remaining > 0) chunks.push(value.subarray(0, remaining));
        }
        total += value.byteLength;
        truncated = true;
        await reader.cancel().catch(() => undefined);
        if (mode === 'reject') throw new Error(`Response exceeds the ${String(maxBytes)} byte limit.`);
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
    const length = mode === 'truncate' ? Math.min(total, maxBytes) : total;
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { bytes, truncated };
  } finally {
    reader.releaseLock();
  }
}

async function download(
  url: string,
  limit: number,
  headers: Record<string, string>,
  timeoutMs = 20_000,
): Promise<{ url: string; html: string; cut: boolean }> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`The page answered ${String(response.status)}.`);
  const type = response.headers.get('content-type') ?? '';
  if (!/text\/|json|xml/.test(type)) {
    throw new Error(`Not a readable page (${type || 'unknown type'}).`);
  }
  const { bytes, truncated } = await readResponseBounded(response, limit, 'truncate');
  return {
    url: response.url || url,
    html: new TextDecoder().decode(bytes),
    cut: truncated,
  };
}

async function fetchPage(value: string): Promise<AiPage> {
  const url = safeExternalUrl(value);
  if (!url || !isPublicHost(new URL(url).hostname)) {
    throw new Error('Only public web pages can be fetched.');
  }
  const youtube = youtubeTarget(url);
  if (youtube) {
    const { html } = await download(youtube.url, PAGE_BYTES_LIMIT * 4, {
      'user-agent': BROWSER,
      'accept-language': 'en',
    });
    const read = youtube.kind === 'playlist' ? readPlaylist(url, html) : readVideo(url, html);
    if (read) return read;
  }
  const page = await download(url, PAGE_BYTES_LIMIT, { accept: 'text/html,text/plain;q=0.9' });
  const read = readPage(page.url, page.html);
  return { ...read, truncated: read.truncated || page.cut };
}

async function googleSearch(query: string): Promise<AiSearch> {
  const key = await keyFor('gemini');
  const gemini = ADAPTERS.gemini;
  const ids = gemini.readModels(await send(gemini.models(key), 15_000));
  const models = [...new Set([latestFlashLite(ids), latestFlash(ids)])].filter(Boolean);
  let failure: unknown = new Error('Google lists no Gemini model to search with.');
  for (const model of models) {
    try {
      return readSearch(await send(searchRequest(key, model, query), 20_000));
    } catch (error) {
      if (!(error instanceof Unavailable)) throw error;
      failure = error;
    }
  }
  throw failure;
}

function search(query: string): Promise<AiSearch> {
  const keyless = (engine: WebEngine): SearchAttempt => ({
    name: engine.name,
    run: async () => {
      const { html } = await download(
        engine.url(query),
        PAGE_BYTES_LIMIT,
        { accept: engine.accept, 'accept-language': 'en-US,en;q=0.9', 'user-agent': BROWSER },
        8_000,
      );
      return { answer: '', sources: readEngine(engine, html) };
    },
  });
  return searchInTurn(query, [
    keyless(BRAVE),
    ...(hasKeyFor('gemini') ? [{ name: 'Google', run: () => googleSearch(query) }] : []),
    keyless(DUCKDUCKGO),
    keyless(BING),
  ]);
}

async function readPdf(value: string): Promise<AiPage> {
  const url = safeExternalUrl(value);
  if (!url || !isPublicHost(new URL(url).hostname)) {
    throw new Error('Only public web addresses can be read.');
  }
  const response = await fetch(url, {
    headers: { 'user-agent': BROWSER, accept: 'application/pdf' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`The address answered ${String(response.status)}.`);
  const { bytes: pdfBytes } = await readResponseBounded(response, PDF_BYTES_LIMIT, 'reject');
  const bytes = Buffer.from(pdfBytes);
  if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new Error('That address is not a PDF. Use fetch_page for web pages.');
  }
  const { key, model } = await geminiLite();
  const text = ADAPTERS.gemini
    .read(await send(pdfRequest(key, model, bytes.toString('base64')), 90_000), [])
    .text.trim();
  return {
    url: response.url || url,
    title: /^Title[:;]?\s*(.+)$/m.exec(text)?.[1]?.trim() ?? '',
    description: '',
    text,
    truncated: false,
  };
}

async function transcribe(wavBase64: string): Promise<string> {
  if (!hasKeyFor('gemini')) {
    throw new Error('Voice needs a Gemini key: it is what turns speech into text.');
  }
  const key = await keyFor('gemini');
  const gemini = ADAPTERS.gemini;
  const model = latestFlashLite(gemini.readModels(await send(gemini.models(key), 15_000)));
  if (!model) throw new Error('Google lists no Flash-Lite model to transcribe with.');
  return gemini
    .read(await send(transcriptionRequest(key, model, wavBase64), 45_000), [])
    .text.trim();
}

async function synthesize(text: string, voice: GeminiVoice): Promise<string> {
  if (!hasKeyFor('gemini')) {
    throw new Error('Voice needs a Gemini key: it is what turns the reply into speech.');
  }
  const key = await keyFor('gemini');
  const gemini = ADAPTERS.gemini;
  const model = latestGeminiTts(gemini.readModels(await send(gemini.models(key), 15_000)));
  if (!model) throw new Error('Google lists no Flash-Lite TTS model for this key.');
  return readSpeech(await send(speechRequest(key, model, text, voice), 60_000));
}

function attachmentOptions() {
  return {
    helperPath: app.isPackaged
      ? join(process.resourcesPath, 'BrainComputerHelper')
      : join(app.getAppPath(), 'native', 'BrainComputerHelper'),
    ...(hasKeyFor('gemini')
      ? {
          pdfFallback: async (pdfBase64: string): Promise<string> => {
            const { key, model } = await geminiLite();
            return ADAPTERS.gemini
              .read(await send(pdfRequest(key, model, pdfBase64), 90_000), [])
              .text.trim();
          },
        }
      : {}),
  };
}

export function registerMediaIpc(): void {
  ipcMain.handle(AI_CHANNELS.pickFiles, async (event) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    const owner = BrowserWindow.fromWebContents(event.sender);
    const dialogOpts: Electron.OpenDialogOptions = {
      title: 'Attach files to chat',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'All Files', extensions: ['*'] },
        {
          name: 'Documents & Markdown',
          extensions: ['md', 'markdown', 'pdf', 'txt', 'docx', 'rtf', 'csv', 'json'],
        },
      ],
    };
    const result = owner
      ? await dialog.showOpenDialog(owner, dialogOpts)
      : await dialog.showOpenDialog(dialogOpts);
    if (result.canceled || result.filePaths.length === 0) return [];
    const opts = attachmentOptions();
    const out = [];
    for (const filePath of result.filePaths.slice(0, 8)) {
      out.push(await extractAttachmentFromPath(filePath, opts));
    }
    return out;
  });

  handle(AI_CHANNELS.readFile, (name, base64) => {
    if (typeof name !== 'string' || name.trim().length === 0 || name.length > 260) {
      throw new Error('Bad file name.');
    }
    if (
      typeof base64 !== 'string' ||
      base64.length === 0 ||
      base64.length > 21_000_000 ||
      !/^[A-Za-z0-9+/=\s]+$/.test(base64)
    ) {
      throw new Error('File must be valid base64 under 15 MB.');
    }
    return extractAttachmentFromBase64(name.trim(), base64, attachmentOptions());
  });

  handle(AI_CHANNELS.transcribe, (audio) => {
    if (
      typeof audio !== 'string' ||
      audio.length === 0 ||
      audio.length > AUDIO_BASE64_LIMIT ||
      !/^[A-Za-z0-9+/=]+$/.test(audio)
    ) {
      throw new Error('Bad recording.');
    }
    return transcribe(audio);
  });

  handle(AI_CHANNELS.synthesize, (text, voice) => {
    if (typeof text !== 'string' || text.trim().length === 0 || text.length > 20_000) {
      throw new Error('Bad speech text.');
    }
    if (!isGeminiVoice(voice)) throw new Error('Unknown Gemini voice.');
    return synthesize(text, voice);
  });

  handle(AI_CHANNELS.search, (query) => {
    if (typeof query !== 'string' || query.trim().length === 0 || query.length > 500) {
      throw new Error('Bad search.');
    }
    return search(query.trim());
  });

  handle(AI_CHANNELS.readPdf, (url) => {
    if (typeof url !== 'string') throw new Error('Bad address.');
    return readPdf(url);
  });

  handle(AI_CHANNELS.fetchPage, (url) => {
    if (typeof url !== 'string') throw new Error('Bad address.');
    return fetchPage(url);
  });
}
