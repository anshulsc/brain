import { describe, expect, it } from 'vitest';

import {
  conversationTitle,
  MAX_CONVERSATIONS,
  MAX_HISTORY_BYTES,
  MAX_ITEMS_BYTES,
  trimConversation,
  withConversation,
  type Conversation,
} from './store';

const chat = (id: string, asked = 'hello'): Conversation => ({
  id,
  title: asked,
  provider: 'gemini',
  updatedAt: 0,
  items: asked ? [{ kind: 'user', text: asked }] : [],
  history: [],
  waiting: null,
});

describe('saved conversations', () => {
  it('puts the current one first and replaces its older copy', () => {
    expect(withConversation([chat('a'), chat('b')], chat('b', 'again')).map((c) => [c.id, c.title])).toEqual([
      ['b', 'again'],
      ['a', 'hello'],
    ]);
  });

  it('does not save an empty conversation, and forgets the oldest past the cap', () => {
    expect(withConversation([chat('a')], chat('new', ''))).toHaveLength(1);
    const many = Array.from({ length: MAX_CONVERSATIONS }, (_, i) => chat(String(i)));
    const next = withConversation(many, chat('new'));
    expect(next).toHaveLength(MAX_CONVERSATIONS);
    expect(next.at(-1)?.id).toBe(String(MAX_CONVERSATIONS - 2));
    expect(withConversation([...many, chat('oldest')], chat('empty', ''))).toHaveLength(MAX_CONVERSATIONS);
  });

  it('bounds serialized items and provider history while retaining the newest entries', () => {
    const trimmed = trimConversation({
      ...chat('bytes'),
      items: [
        { kind: 'user', text: 'x'.repeat(MAX_ITEMS_BYTES) },
        { kind: 'assistant', text: 'latest reply' },
      ],
      history: [
        { text: 'x'.repeat(MAX_HISTORY_BYTES) },
        { text: 'latest history' },
      ],
    });
    expect(trimmed.items).toEqual([{ kind: 'assistant', text: 'latest reply' }]);
    expect(trimmed.history).toEqual([{ text: 'latest history' }]);
  });

  it('titles a conversation by its first question, shortened', () => {
    expect(conversationTitle([{ kind: 'user', text: '  What is\n due? ' }])).toBe('What is due?');
    expect(conversationTitle([{ kind: 'user', text: 'x'.repeat(80) }])).toHaveLength(60);
    expect(conversationTitle([])).toBe('New conversation');
  });
});
