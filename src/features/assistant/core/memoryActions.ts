import { asksToRemember, withMemory, type Memory, type MemoryDraft, type MemorySourceConversation } from './memory';

export interface MemoryActionSource extends MemorySourceConversation {
  text: string;
}
export type CapturedMemory =
  | { ok: true; memories: Memory[]; memory: Memory; content: string; note: string }
  | { ok: false; error: string };

/** The latest owner utterance is app evidence; a model-selected basis cannot upgrade it. */
export function captureMemory(
  memories: readonly Memory[],
  draft: MemoryDraft,
  basis: 'observed' | 'inferred',
  source: MemoryActionSource,
  now = Date.now(),
  id?: string,
): CapturedMemory {
  const ownerRequested = asksToRemember(source.text);
  const result = withMemory(memories, draft, {
    origin: ownerRequested ? 'owner' : basis,
    source: { kind: 'conversation', conversationId: source.conversationId },
  }, now, id);
  if (!result.ok) return result;
  return {
    ...result,
    content: ownerRequested || basis === 'observed'
      ? 'Remembered.'
      : 'Saved as an inferred-memory suggestion. It will not be recalled until the owner accepts it in Memory settings.',
    note: ownerRequested || basis === 'observed'
      ? `Remembered: ${draft.text}`
      : `Suggested for review: ${draft.text}`,
  };
}
