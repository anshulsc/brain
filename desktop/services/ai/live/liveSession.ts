import { liveSetup, parseLiveMessage } from './live.js';
import type { LiveEvent, LiveStartRequest } from '../../../../shared/ipc/ai.js';

export interface LiveConnection {
  send: (message: Record<string, unknown>) => void;
  close: () => void;
}

const MAX_TRANSCRIPT_CHARS = 65_536;
const TEXT_DECODER = new TextDecoder();

function appendBoundedTranscript(current: string, delta: string): string {
  const combined = current + delta;
  return combined.length > MAX_TRANSCRIPT_CHARS
    ? combined.slice(-MAX_TRANSCRIPT_CHARS)
    : combined;
}

/** One Gemini Live session. The key stays in this main-process WebSocket URL. */
export async function openLive(
  key: string,
  model: string,
  request: LiveStartRequest,
  history: Record<string, unknown> | null,
  emit: (event: LiveEvent) => void,
  signal?: AbortSignal,
): Promise<LiveConnection> {
  if (signal?.aborted) {
    throw new Error('Gemini Live connection was cancelled.');
  }
  const endpoint = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(key)}`;
  const socket = new WebSocket(endpoint);
  socket.binaryType = 'arraybuffer';
  let connected = false;
  let opened = false;
  let lastMessage = 'none';
  let deliberate = false;
  let input = '';
  let output = '';
  const send = (message: Record<string, unknown>): void => {
    if (socket.readyState !== WebSocket.OPEN) throw new Error('Gemini Live is not connected.');
    socket.send(JSON.stringify(message));
  };

  const ready = new Promise<void>((resolve, reject) => {
    let settled = false;
    const finishResolve = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
      resolve();
    };
    const finishReject = (error: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
      reject(error);
    };
    const onAbort = (): void => {
      deliberate = true;
      socket.close();
      finishReject(new Error('Gemini Live connection was cancelled.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const timeout = setTimeout(() => {
      deliberate = true;
      socket.close();
      finishReject(new Error(`Gemini Live did not connect in time (${opened ? 'socket open' : 'socket not open'}; last message: ${lastMessage}).`));
    }, 30_000);
    timeout.unref();
    socket.addEventListener('open', () => {
      opened = true;
      send(liveSetup(model, request.voice, request.system, request.tools));
      if (history) send(history);
    });
    socket.addEventListener('message', (message) => {
      lastMessage = 'unparsed';
      let json: unknown;
      try {
        const text = typeof message.data === 'string'
          ? message.data
          : message.data instanceof ArrayBuffer
            ? TEXT_DECODER.decode(message.data)
            : ArrayBuffer.isView(message.data)
              ? TEXT_DECODER.decode(message.data)
              : null;
        if (text === null) throw new Error('Unsupported frame');
        json = JSON.parse(text);
      } catch {
        emit({ kind: 'error', message: 'Gemini Live sent an unreadable message.' });
        return;
      }
      lastMessage = typeof json === 'object' && json !== null ? Object.keys(json).join(',').slice(0, 100) : typeof json;
      if (typeof json === 'object' && json !== null && 'setupComplete' in json) {
        connected = true;
        finishResolve();
        return;
      }
      if (typeof json === 'object' && json !== null && 'error' in json && !connected) {
        const detail = JSON.stringify((json as Record<string, unknown>).error).slice(0, 500);
        finishReject(new Error(`Gemini Live refused the session setup: ${detail}`));
        return;
      }
      const event = parseLiveMessage(json);
      for (const data of event.audio) emit({ kind: 'audio', data });
      if (event.input) {
        input = appendBoundedTranscript(input, event.input);
        emit({ kind: 'transcript', role: 'user', text: input });
      }
      if (event.output) {
        output = appendBoundedTranscript(output, event.output);
        emit({ kind: 'transcript', role: 'model', text: output });
      }
      if (event.calls.length > 0) emit({ kind: 'tools', calls: event.calls });
      if (event.turnComplete || event.interrupted) {
        emit({ kind: 'turn', input, output, interrupted: event.interrupted });
        input = '';
        output = '';
      }
      if (event.goAway) emit({ kind: 'error', message: 'Gemini Live needs to reconnect. Leave and re-enter talk mode.' });
    });
    socket.addEventListener('error', () => {
      if (!connected) {
        finishReject(new Error('Could not connect to Gemini Live.'));
      } else if (!deliberate) {
        emit({ kind: 'error', message: 'The Gemini Live connection failed.' });
      }
    });
    socket.addEventListener('close', (event: CloseEvent) => {
      const detail = `${String(event.code)}${event.reason ? ` · ${event.reason}` : ''}`;
      if (!connected) finishReject(new Error(`Gemini Live closed before the session was ready (${detail}).`));
      else if (!deliberate) emit({ kind: 'error', message: 'Gemini Live disconnected. Re-enter talk mode to reconnect.' });
    });
  });
  await ready;
  return {
    send,
    close: () => {
      deliberate = true;
      socket.close();
    },
  };
}
