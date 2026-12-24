import { create } from 'zustand';
import { nanoid } from 'nanoid';

import type {
  AiAttachmentKind,
  AiProvider,
  AiThinking,
  AiToolCall,
  AiToolResult,
  GeminiVoice,
} from '@/core/desktop/aiBridge';
import { isAiProvider, isAiThinking, isGeminiVoice } from '@/core/desktop/aiBridge';
import type { Change, ChangeCard } from './tools';
import { readRun, type AgentRun } from './runs';

export interface ChatAttachmentMeta {
  name: string;
  kind: AiAttachmentKind;
  sizeBytes: number;
  pageCount?: number;
}

/** One line of the visible conversation. The model's own history is separate and opaque. */
export type Item =
  | { kind: 'user'; text: string; attachments?: readonly ChatAttachmentMeta[] }
  /** `live` while the reply is still being written. */
  | { kind: 'assistant'; text: string; live?: boolean }
  | { kind: 'activity'; note: string; isError: boolean; nodeId?: string }
  | {
      kind: 'change';
      call: AiToolCall;
      change: Change;
      card: ChangeCard;
      state: 'pending' | 'applying' | 'uncertain' | 'approved' | 'declined' | 'failed';
      detail?: string | undefined;
      /** The node an approved change made or touched, so the card can open it. */
      nodeId?: string;
    };

/** A saved conversation. `history` is in its provider's own format, so it resumes only there. */
export interface Conversation {
  id: string;
  title: string;
  provider: AiProvider;
  updatedAt: number;
  items: Item[];
  history: unknown[];
  waiting: AiToolResult[] | null;
  /** The latest run for this conversation, if this version has saved one. */
  run?: AgentRun | null;
}

const PREFS_KEY = 'brain_assistant';
const CHATS_KEY = 'brain_assistant_chats';
/** Conversations kept on this Mac. Older ones fall off the end. */
export const MAX_CONVERSATIONS = 40;
/** Cap visible items and provider history per saved conversation to bound RAM/localStorage. */
export const MAX_ITEMS_PER_CONVERSATION = 200;
export const MAX_HISTORY_ENTRIES = 160;
export const MAX_ITEMS_BYTES = 512 * 1024;
export const MAX_HISTORY_BYTES = 512 * 1024;
export const CHAT_PERSIST_DEBOUNCE_MS = 500;
// Gemini's is the newest Flash in Google's own list, picked when the list first loads;
// OpenAI's is chosen by hand. Kimi uses the model configured in the local CLI.
const DEFAULT_MODELS: Record<AiProvider, string> = { anthropic: 'claude-opus-5-5', openai: '', gemini: '', kimi: 'kimi-code' };

interface Prefs {
  provider: AiProvider;
  models: Record<AiProvider, string>;
  thinking: AiThinking;
  voice: GeminiVoice;
}

function loadPrefs(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<Prefs>;
    return {
      provider: isAiProvider(raw.provider) ? raw.provider : 'gemini',
      models: { ...DEFAULT_MODELS, ...raw.models },
      thinking: isAiThinking(raw.thinking) ? raw.thinking : 'default',
      voice: isGeminiVoice(raw.voice) ? raw.voice : 'Kore',
    };
  } catch {
    return { provider: 'gemini', models: DEFAULT_MODELS, thinking: 'default', voice: 'Kore' };
  }
}

function save(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function loadConversations(): Conversation[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(CHATS_KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((value): value is Conversation => typeof value === 'object' && value !== null)
      .map((conversation) => trimConversation({
        ...conversation,
        run: readRun(conversation.run),
        // An applying state was necessarily interrupted: its outcome cannot be inferred.
        items: conversation.items.map((item): Item =>
          item.kind === 'change' && item.state === 'applying'
            ? { ...item, state: 'uncertain', detail: 'Approval was interrupted. Check this item before retrying.' }
            : item,
        ),
      }))
      .slice(0, MAX_CONVERSATIONS);
  } catch {
    return [];
  }
}

const encoder = new TextEncoder();

function trimSerializedSuffix<T>(values: T[], maxEntries: number, maxBytes: number): T[] {
  const bounded = values.length > maxEntries ? values.slice(-maxEntries) : values;
  let bytes = 0;
  let start = bounded.length;
  for (let index = bounded.length - 1; index >= 0; index -= 1) {
    const size = encoder.encode(JSON.stringify(bounded[index])).byteLength;
    if (bytes + size > maxBytes) break;
    bytes += size;
    start = index;
  }
  return start === 0 ? bounded : bounded.slice(start);
}

/** Bounds items and raw provider history on a single conversation before caching/persisting. */
export function trimConversation(conversation: Conversation): Conversation {
  const items = trimSerializedSuffix(conversation.items, MAX_ITEMS_PER_CONVERSATION, MAX_ITEMS_BYTES);
  const history = trimSerializedSuffix(conversation.history, MAX_HISTORY_ENTRIES, MAX_HISTORY_BYTES);
  if (items.length === conversation.items.length && history.length === conversation.history.length) {
    return conversation;
  }
  return { ...conversation, items, history };
}

/** The conversation list with the current one folded in: newest first, capped. */
export function withConversation(saved: readonly Conversation[], current: Conversation): Conversation[] {
  const others = saved.filter((conversation) => conversation.id !== current.id);
  const bounded = trimConversation(current);
  return bounded.items.length === 0
    ? others.slice(0, MAX_CONVERSATIONS)
    : [bounded, ...others].slice(0, MAX_CONVERSATIONS);
}

export const conversationTitle = (items: readonly Item[]): string => {
  const first = items.find((item) => item.kind === 'user');
  const text = first?.kind === 'user' ? first.text.replace(/\s+/g, ' ').trim() : '';
  return text.length > 60 ? `${text.slice(0, 59)}…` : text || 'New conversation';
};

interface AssistantStore extends Prefs {
  id: string;
  items: Item[];
  history: unknown[];
  /** Set while changes wait for the owner: the results that go back with their decisions. */
  waiting: AiToolResult[] | null;
  run: AgentRun | null;
  busy: boolean;
  error: string | null;
  conversations: Conversation[];
  add: (item: Item) => void;
  /** Reply text arriving: `more` appends a piece, `whole` settles it with the final text. */
  write: (text: string, how: 'more' | 'whole') => void;
  settle: (
    callId: string,
    state: 'approved' | 'declined' | 'failed',
    result: AiToolResult,
    extra?: { detail?: string; nodeId?: string },
  ) => void;
  begin: (callId: string) => void;
  patch: (state: Partial<Pick<AssistantStore, 'history' | 'waiting' | 'busy' | 'error' | 'run'>>) => void;
  choose: (provider: AiProvider, model?: string) => void;
  setThinking: (thinking: AiThinking) => void;
  setVoice: (voice: GeminiVoice) => void;
  open: (id: string) => void;
  remove: (id: string) => void;
  reset: () => void;
}

const fresh = () => ({ id: nanoid(10), items: [] as Item[], history: [] as unknown[], waiting: null, run: null, busy: false, error: null });

function snapshotConversations(state: AssistantStore): Conversation[] {
  const current: Conversation = {
    id: state.id,
    title: conversationTitle(state.items),
    provider: state.provider,
    updatedAt: Date.now(),
    items: state.items,
    history: state.history,
    waiting: state.waiting,
    run: state.run,
  };
  return withConversation(state.conversations, current);
}

/**
 * The assistant's state. Conversations are kept in this Mac's local storage and nowhere
 * else: they are a working log of the tool, not Brain data, and they hold whatever the
 * model was shown, so they do not belong in the synced database (ADR 0004).
 */
export const useAssistantStore = create<AssistantStore>((set, get) => ({
  ...loadPrefs(),
  ...fresh(),
  conversations: loadConversations(),
  add: (item) => {
    set((state) => {
      const items = trimSerializedSuffix([...state.items, item], MAX_ITEMS_PER_CONVERSATION, MAX_ITEMS_BYTES);
      const next = { ...state, items };
      return state.busy ? { items } : { items, conversations: snapshotConversations(next) };
    });
  },
  write: (text, how) => {
    set((state) => {
      const last = state.items.at(-1);
      const open = last?.kind === 'assistant' && last.live === true;
      const item: Item =
        how === 'whole' ? { kind: 'assistant', text } : { kind: 'assistant', text: (open ? last.text : '') + text, live: true };
      const nextItems = open ? [...state.items.slice(0, -1), item] : [...state.items, item];
      const items = how === 'more'
        ? nextItems.slice(-MAX_ITEMS_PER_CONVERSATION)
        : trimSerializedSuffix(nextItems, MAX_ITEMS_PER_CONVERSATION, MAX_ITEMS_BYTES);
      if (how === 'more' || state.busy) return { items };
      return { items, conversations: snapshotConversations({ ...state, items }) };
    });
  },
  settle: (callId, state, result, extra) => {
    set((store) => {
      const waiting = [...(store.waiting ?? []), result];
      const items = store.items.map((item) =>
        item.kind === 'change' && item.call.id === callId && item.state === 'pending'
          ? { ...item, state, ...extra }
          : item,
      );
      const next = { ...store, waiting, items };
      return store.busy ? { waiting, items } : { waiting, items, conversations: snapshotConversations(next) };
    });
  },
  begin: (callId) => {
    set((store) => ({
      items: store.items.map((item) =>
        item.kind === 'change' && item.call.id === callId && (item.state === 'pending' || item.state === 'uncertain')
          ? { ...item, state: 'applying', detail: undefined }
          : item,
      ),
    }));
  },
  patch: (partial) => {
    set((state) => {
      const history = partial.history
        ? trimSerializedSuffix(partial.history, MAX_HISTORY_ENTRIES, MAX_HISTORY_BYTES)
        : partial.history;
      const nextPatch = history !== undefined ? { ...partial, history } : partial;
      const nextState = { ...state, ...nextPatch };
      const shouldSnapshot = !nextState.busy || nextState.run !== state.run;
      return shouldSnapshot
        ? { ...nextPatch, conversations: snapshotConversations(nextState) }
        : nextPatch;
    });
  },
  choose: (provider, model) => {
    const models = model === undefined ? get().models : { ...get().models, [provider]: model };
    // A conversation's history is in one provider's format and cannot follow a switch.
    set({ provider, models, ...(provider !== get().provider ? fresh() : {}) });
    save(PREFS_KEY, { provider, models, thinking: get().thinking, voice: get().voice });
  },
  setThinking: (thinking) => {
    set({ thinking });
    save(PREFS_KEY, { provider: get().provider, models: get().models, thinking, voice: get().voice });
  },
  setVoice: (voice) => {
    set({ voice });
    save(PREFS_KEY, { provider: get().provider, models: get().models, thinking: get().thinking, voice });
  },
  open: (id) => {
    const found = get().conversations.find((conversation) => conversation.id === id);
    if (!found) return;
    set({
      id: found.id,
      items: found.items,
      history: found.history,
      waiting: found.waiting,
      run: found.run ?? null,
      provider: found.provider,
      busy: false,
      error: null,
    });
  },
  remove: (id) => {
    const conversations = get().conversations.filter((conversation) => conversation.id !== id);
    set({ conversations, ...(id === get().id ? fresh() : {}) });
    scheduleChatPersist(conversations);
  },
  reset: () => {
    set(fresh());
  },
}));

let persistTimer: ReturnType<typeof setTimeout> | null = null;
let pendingConversations: Conversation[] | null = null;

function persistNow(conversations: Conversation[]): void {
  let list = conversations;
  // Storage is finite and a fetched page is long: drop the oldest until it fits.
  while (!save(CHATS_KEY, list) && list.length > 1) list = list.slice(0, -1);
}

/** Flushes any debounced conversation persistence immediately (called on unload and in tests). */
export function flushAssistantStorePersistence(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (pendingConversations !== null) {
    const toWrite = pendingConversations;
    pendingConversations = null;
    persistNow(toWrite);
  }
}

function scheduleChatPersist(conversations: Conversation[]): void {
  pendingConversations = conversations;
  if (persistTimer !== null) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    const toWrite = pendingConversations;
    pendingConversations = null;
    if (toWrite !== null) persistNow(toWrite);
  }, CHAT_PERSIST_DEBOUNCE_MS);
}

// Debounced persistence without ever mutating Zustand state inside subscribe (OPT-13).
useAssistantStore.subscribe((state, previous) => {
  if (state.conversations === previous.conversations) return;
  scheduleChatPersist(state.conversations);
});

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', flushAssistantStorePersistence);
  window.addEventListener('pagehide', flushAssistantStorePersistence);
}
