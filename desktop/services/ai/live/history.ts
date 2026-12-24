import type { AiProvider } from '../../../../shared/ipc/ai.js';

export const RECENT_TOOL_MESSAGES = 6;
const OLD_RESULT_LIMIT = 1600;
const PREVIEW_LENGTH = 400;

type Json = Record<string, unknown>;
const obj = (value: unknown): Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function isToolMessage(provider: Exclude<AiProvider, 'kimi'>, message: Json): boolean {
  if (provider === 'openai') return message.role === 'tool';
  if (provider === 'anthropic')
    return list(message.content).some((block) => obj(block).type === 'tool_result');
  return list(message.parts).some((part) => obj(part).functionResponse !== undefined);
}

function clip(value: unknown): unknown {
  if (typeof value !== 'string' || value.length <= OLD_RESULT_LIMIT) return value;
  return `${value.slice(0, PREVIEW_LENGTH)}\n[… ${String(value.length - PREVIEW_LENGTH)} characters of older tool output trimmed. Run the tool again if those details are needed.]`;
}

function trimMessage(provider: Exclude<AiProvider, 'kimi'>, message: Json): Json {
  if (provider === 'openai') return { ...message, content: clip(message.content) };
  if (provider === 'anthropic') {
    return {
      ...message,
      content: list(message.content).map((block) => {
        const item = obj(block);
        return item.type === 'tool_result' ? { ...item, content: clip(item.content) } : block;
      }),
    };
  }
  return {
    ...message,
    parts: list(message.parts).map((part) => {
      const item = obj(part);
      if (item.functionResponse === undefined) return part;
      const call = obj(item.functionResponse);
      const response = obj(call.response);
      return {
        ...item,
        functionResponse: {
          ...call,
          response: {
            ...response,
            ...(response.result !== undefined ? { result: clip(response.result) } : {}),
            ...(response.error !== undefined ? { error: clip(response.error) } : {}),
          },
        },
      };
    }),
  };
}

/** Keep recent evidence byte-for-byte; trim only bulky results well behind the working context. */
export function compactHistory(
  provider: Exclude<AiProvider, 'kimi'>,
  history: readonly unknown[],
): unknown[] {
  const messages = history.map(obj);
  const toolMessages = messages.flatMap((message, index) =>
    isToolMessage(provider, message) ? [index] : [],
  );
  const old = new Set(toolMessages.slice(0, -RECENT_TOOL_MESSAGES));
  return history.map((message, index) =>
    old.has(index) ? trimMessage(provider, messages[index] ?? {}) : message,
  );
}
