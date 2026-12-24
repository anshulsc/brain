import { app, ipcMain, type WebContents } from 'electron';
import { COMPUTER_SYSTEM, COMPUTER_TOOL } from '../../computer/gemini.js';
import { compactHistory } from '../live/history.js';
import {
  ADAPTERS,
  geminiChunkText,
  geminiStreamRequest,
  mergeGeminiChunks,
} from '../providers/providers.js';
import { chatKimi } from '../providers/kimi.js';
import { extractResponseUsage } from '../accounts/accounts.js';
import {
  AI_CHANNELS,
  geminiFallbacks,
  isAiProvider,
  isAiThinking,
  latestFlash,
  latestFlashLite,
  type AiAccountProvider,
  type AiChatRequest,
  type AiChatResponse,
} from '../../../../shared/ipc/ai.js';
import { accountStore, fromApp, keyFor } from './context.js';
import { RateLimited, send, sendStream, sendWithMeta, Unavailable } from './http.js';

const DETOUR_MS = 10 * 60_000;
let detour: { from: string; to: string; until: number } | null = null;
let computerModel: { id: string; until: number } | null = null;

function isChatRequest(value: unknown): value is AiChatRequest {
  if (typeof value !== 'object' || value === null) return false;
  const request = value as Record<string, unknown>;
  return (
    isAiProvider(request.provider) &&
    typeof request.model === 'string' &&
    /^[A-Za-z0-9][\w.:/@-]{0,127}$/.test(request.model) &&
    isAiThinking(request.thinking) &&
    typeof request.system === 'string' &&
    (request.runId === undefined ||
      (typeof request.runId === 'string' && request.runId.length > 0 && request.runId.length <= 128)) &&
    Array.isArray(request.tools) &&
    Array.isArray(request.history) &&
    typeof request.input === 'object' &&
    request.input !== null
  );
}

async function chatWithAccount(
  request: AiChatRequest & { provider: AiAccountProvider },
  account: { accountId: string; label: string; apiKey: string },
  onDelta: (text: string) => void,
  signal?: AbortSignal,
): Promise<AiChatResponse> {
  const adapter = ADAPTERS[request.provider];
  const history = adapter.extend(compactHistory(request.provider, request.history), request.input);
  const ask = async (model: string, timeoutMs: number): Promise<AiChatResponse> => {
    const http = adapter.chat(account.apiKey, { ...request, model }, history);
    if (request.provider !== 'gemini') {
      const { json, rateLimits } = await sendWithMeta(http, timeoutMs, signal, request.provider);
      accountStore().recordUsage({
        accountId: account.accountId,
        provider: request.provider,
        model,
        usage: extractResponseUsage(request.provider, json),
        rateLimits,
      });
      return adapter.read(json, history);
    }
    const { chunks, rateLimits } = await sendStream(
      geminiStreamRequest(http),
      timeoutMs,
      (chunk) => {
        const text = geminiChunkText(chunk);
        if (text) onDelta(text);
      },
      signal,
      request.provider,
    );
    const merged = mergeGeminiChunks(chunks);
    accountStore().recordUsage({
      accountId: account.accountId,
      provider: request.provider,
      model,
      usage: extractResponseUsage('gemini', merged),
      rateLimits,
    });
    return adapter.read(merged, history);
  };

  if (request.provider !== 'gemini') return ask(request.model, 120_000);
  const detoured = (reply: AiChatResponse, model: string): AiChatResponse => ({
    ...reply,
    notice: `${request.model} is overloaded at Google right now; ${model} is answering instead.`,
  });
  if (detour?.from === request.model && Date.now() < detour.until) {
    try {
      return detoured(await ask(detour.to, 45_000), detour.to);
    } catch (error) {
      if (signal?.aborted || !(error instanceof Unavailable)) throw error;
      detour = null;
    }
  }
  try {
    return await ask(request.model, 15_000);
  } catch (error) {
    if (signal?.aborted || !(error instanceof Unavailable)) throw error;
    const ids = adapter.readModels(await send(adapter.models(account.apiKey), 15_000, signal));
    for (const model of geminiFallbacks(request.model, ids)) {
      try {
        const reply = await ask(model, 15_000);
        detour = { from: request.model, to: model, until: Date.now() + DETOUR_MS };
        return detoured(reply, model);
      } catch (inner) {
        if (signal?.aborted || !(inner instanceof Unavailable)) throw inner;
      }
    }
    throw error;
  }
}

async function chat(
  request: AiChatRequest,
  onDelta: (text: string) => void,
  signal?: AbortSignal,
): Promise<AiChatResponse> {
  if (request.provider === 'kimi') return chatKimi(request, app.getPath('userData'), signal);
  const cloudRequest = request as AiChatRequest & { provider: AiAccountProvider };
  const tried = new Set<string>();
  let failoverNote: string | undefined;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const account = await accountStore().resolveApiKey(cloudRequest.provider, tried);
    tried.add(account.accountId);
    if (account.failedOverFrom && !failoverNote) {
      failoverNote = `${account.failedOverFrom} is rate-limited — answered via ${account.label}.`;
    }
    try {
      const reply = await chatWithAccount(cloudRequest, account, onDelta, signal);
      if (failoverNote) {
        return {
          ...reply,
          notice: reply.notice ? `${failoverNote} ${reply.notice}` : failoverNote,
        };
      }
      return reply;
    } catch (error) {
      if (error instanceof RateLimited) {
        accountStore().recordRateLimit(
          account.accountId,
          error.cooldownMs,
          error.message,
          error.rateLimits,
        );
        if (!accountStore().isAutoFailoverEnabled() || signal?.aborted) throw error;
        failoverNote = `${account.label} hit quota — switched automatically to backup account.`;
        continue;
      }
      throw error;
    }
  }
  throw new Error('All accounts for this provider are rate-limited.');
}

/** One step of computer use: a screenshot in, one action out. */
export async function askComputer(
  history: unknown[],
  signal: AbortSignal,
): Promise<AiChatResponse> {
  const key = await keyFor('gemini');
  const gemini = ADAPTERS.gemini;
  const models = gemini.readModels(await send(gemini.models(key), 15_000, signal));
  const first = latestFlash(models) || latestFlashLite(models);
  if (!first) throw new Error('Google lists no Gemini model for computer use.');
  const chain = [first, ...geminiFallbacks(first, models)];
  const known = computerModel;
  if (known && Date.now() < known.until && chain.includes(known.id)) {
    chain.unshift(...chain.splice(chain.indexOf(known.id), 1));
  }
  let failure: unknown = new Error('Google lists no Gemini model for computer use.');
  for (const model of chain) {
    const request: AiChatRequest = {
      provider: 'gemini',
      model,
      thinking: 'low',
      system: COMPUTER_SYSTEM,
      tools: [COMPUTER_TOOL],
      history,
      input: { text: '' },
    };
    try {
      const { chunks } = await sendStream(
        geminiStreamRequest(gemini.chat(key, request, history)),
        12_000,
        () => undefined,
        signal,
      );
      computerModel = { id: model, until: Date.now() + DETOUR_MS };
      return gemini.read(mergeGeminiChunks(chunks), history);
    } catch (error) {
      if (signal.aborted || !(error instanceof Unavailable)) throw error;
      failure = error;
    }
  }
  throw failure;
}

const activeChats = new Map<string, { owner: WebContents; controller: AbortController }>();
const watchedChatOwners = new WeakSet<WebContents>();

export function abortAllActiveChats(): void {
  for (const [, entry] of activeChats) {
    entry.controller.abort();
  }
  activeChats.clear();
}

export function registerChatIpc(): void {
  ipcMain.handle(AI_CHANNELS.cancelChat, (event, runId: unknown) => {
    if (!fromApp(event) || typeof runId !== 'string' || runId.length > 128) return;
    const active = activeChats.get(runId);
    if (active?.owner === event.sender) active.controller.abort();
  });

  ipcMain.handle(AI_CHANNELS.chat, (event, request: unknown, id: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    if (!isChatRequest(request) || typeof id !== 'string' || id.length > 64) {
      throw new Error('Bad request.');
    }
    const sender = event.sender;
    if (!watchedChatOwners.has(sender)) {
      watchedChatOwners.add(sender);
      sender.once('destroyed', () => {
        for (const [key, entry] of activeChats) {
          if (entry.owner === sender) {
            entry.controller.abort();
            activeChats.delete(key);
          }
        }
      });
    }
    const runId = request.runId ?? id;
    const previous = activeChats.get(runId);
    previous?.controller.abort();
    const controller = new AbortController();
    activeChats.set(runId, { owner: sender, controller });
    return chat(
      request,
      (text) => {
        if (!sender.isDestroyed()) sender.send(AI_CHANNELS.delta, id, text);
      },
      controller.signal,
    ).finally(() => {
      if (activeChats.get(runId)?.controller === controller) activeChats.delete(runId);
    });
  });
}
