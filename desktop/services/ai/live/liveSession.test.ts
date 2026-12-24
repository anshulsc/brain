import { afterEach, describe, expect, it, vi } from 'vitest';

import { openLive } from './liveSession.js';
import type { LiveEvent, LiveStartRequest } from '../../../../shared/ipc/ai.js';

interface FakeEvent {
  data?: string | ArrayBuffer;
}

type Listener = (event: FakeEvent) => void;

class FakeSocket {
  static OPEN = 1;
  static instances: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  listeners = new Map<string, Listener[]>();
  url: string;

  constructor(url: string) {
    this.url = url;
    FakeSocket.instances.push(this);
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  send(message: string): void {
    this.sent.push(message);
  }

  close(): void {
    this.readyState = 3;
    this.emit('close', {});
  }

  emit(type: string, event: FakeEvent): void {
    this.readyState = type === 'open' ? 1 : this.readyState;
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

afterEach(() => {
  FakeSocket.instances = [];
  vi.unstubAllGlobals();
});

const request: LiveStartRequest = {
  voice: 'Kore',
  system: 'SYSTEM',
  tools: [{ name: 'search_nodes', description: 'Find', parameters: { type: 'object' } }],
  history: [{ role: 'user', text: 'Earlier question' }],
};

async function connected(events: LiveEvent[] = []) {
  vi.stubGlobal('WebSocket', FakeSocket);
  const opening = openLive('A & B', 'gemini-3.8-live', request, { clientContent: { turns: [], turnComplete: false } }, (event) => { events.push(event); });
  const socket = FakeSocket.instances[0];
  if (!socket) throw new Error('No socket');
  socket.emit('open', {});
  socket.emit('message', { data: new TextEncoder().encode(JSON.stringify({ setupComplete: {} })).buffer });
  return { connection: await opening, socket };
}

describe('openLive', () => {
  it('keeps the key in the main-process socket, sends setup and completes only after Google is ready', async () => {
    const { socket } = await connected();
    expect(socket.url).toContain('key=A%20%26%20B');
    expect(JSON.parse(socket.sent[0] ?? '')).toMatchObject({ setup: { model: 'models/gemini-3.8-live' } });
    expect(JSON.parse(socket.sent[1] ?? '')).toEqual({ clientContent: { turns: [], turnComplete: false } });
  });

  it('streams audio and aggregates transcripts into one turn, clearing on an interruption', async () => {
    const events: LiveEvent[] = [];
    const { socket } = await connected(events);
    socket.emit('message', { data: JSON.stringify({ serverContent: { inputTranscription: { text: 'Hello ' } } }) });
    socket.emit('message', { data: JSON.stringify({ serverContent: { inputTranscription: { text: 'Brain.' } } }) });
    socket.emit('message', { data: JSON.stringify({ serverContent: { outputTranscription: { text: 'Hi.' }, modelTurn: { parts: [{ inlineData: { data: 'PCM' } }] } } }) });
    socket.emit('message', { data: JSON.stringify({ serverContent: { interrupted: true } }) });
    expect(events).toEqual([
      { kind: 'transcript', role: 'user', text: 'Hello ' },
      { kind: 'transcript', role: 'user', text: 'Hello Brain.' },
      { kind: 'audio', data: 'PCM' },
      { kind: 'transcript', role: 'model', text: 'Hi.' },
      { kind: 'turn', input: 'Hello Brain.', output: 'Hi.', interrupted: true },
    ]);
  });

  it('reports an unexpected disconnect but not a deliberate stop', async () => {
    const events: LiveEvent[] = [];
    const { connection, socket } = await connected(events);
    socket.close();
    expect(events).toEqual([{ kind: 'error', message: 'Gemini Live disconnected. Re-enter talk mode to reconnect.' }]);
    events.length = 0;
    connection.close();
    expect(events).toEqual([]);
  });
});
