import { describe, expect, it } from 'vitest';
import {
  ADAPTERS,
  errorMessage,
  geminiChunkText,
  geminiStreamRequest,
  mergeGeminiChunks,
  pdfRequest,
  readSpeech,
  speechRequest,
} from './providers.js';
import { GEMINI_VOICES, geminiFallbacks, isGeminiVoice, latestFlash, latestGeminiTts, type AiChatRequest } from '../../../../shared/ipc/ai.js';

const tools = [{ name: 'search_nodes', description: 'Find', parameters: { type: 'object', properties: {} } }];
const request = (provider: keyof typeof ADAPTERS, model: string): AiChatRequest => ({
  provider,
  model,
  thinking: 'default',
  system: 'SYSTEM',
  tools,
  history: [],
  input: { text: 'hi' },
});
const results = { results: [{ id: 'c1', name: 'search_nodes', content: '[]' }] };
const body = (text: string | undefined): Record<string, unknown> => JSON.parse(text ?? '') as Record<string, unknown>;

describe('anthropic', () => {
  const adapter = ADAPTERS.anthropic;

  it('sends the key in a header and the tools as input_schema', () => {
    const req = request('anthropic', 'claude-opus-5-5');
    const http = adapter.chat('KEY', req, adapter.extend([], req.input));
    expect(http.headers['x-api-key']).toBe('KEY');
    expect(http.body).not.toContain('KEY');
    expect(body(http.body)).toMatchObject({
      model: 'claude-opus-5-5',
      system: 'SYSTEM',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [{ name: 'search_nodes', input_schema: { type: 'object' } }],
      fallbacks: 'default',
    });
  });

  it('asks for a refusal fallback only on models that take one', () => {
    const req = request('anthropic', 'claude-haiku-5-5');
    const http = adapter.chat('KEY', req, []);
    expect(http.headers['anthropic-beta']).toBeUndefined();
    expect(body(http.body).fallbacks).toBeUndefined();
  });

  it('replays the assistant turn whole and returns every result in one message', () => {
    const content = [
      { type: 'thinking', thinking: '', signature: 'sig' },
      { type: 'text', text: 'Looking.' },
      { type: 'tool_use', id: 'c1', name: 'search_nodes', input: { query: 'x' } },
    ];
    const reply = adapter.read({ content, stop_reason: 'tool_use' }, ['prior']);
    expect(reply).toMatchObject({ text: 'Looking.', stop: 'tools', calls: [{ id: 'c1', input: { query: 'x' } }] });
    expect(reply.history).toEqual(['prior', { role: 'assistant', content }]);
    expect(adapter.extend([], results)).toEqual([
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: '[]' }] },
    ]);
  });

  it('reports a refusal without appending an empty turn', () => {
    expect(adapter.read({ content: [], stop_reason: 'refusal' }, ['prior'])).toMatchObject({
      stop: 'refusal',
      history: ['prior'],
    });
  });
});

describe('openai', () => {
  const adapter = ADAPTERS.openai;

  it('puts the system prompt first and wraps tools as functions', () => {
    const req = request('openai', 'some-model');
    const sent = body(adapter.chat('KEY', req, adapter.extend([], req.input)).body);
    expect(sent.messages).toEqual([{ role: 'system', content: 'SYSTEM' }, { role: 'user', content: 'hi' }]);
    expect(sent.tools).toEqual([{ type: 'function', function: tools[0] }]);
  });

  it('parses stringified arguments and answers each call with a tool message', () => {
    const tool_calls = [{ id: 'c1', type: 'function', function: { name: 'search_nodes', arguments: '{"query":"x"}' } }];
    const reply = adapter.read({ choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls } }] }, []);
    expect(reply.calls).toEqual([{ id: 'c1', name: 'search_nodes', input: { query: 'x' } }]);
    expect(reply.stop).toBe('tools');
    expect(reply.history).toEqual([{ role: 'assistant', content: null, tool_calls }]);
    expect(adapter.extend([], results)).toEqual([{ role: 'tool', tool_call_id: 'c1', content: '[]' }]);
  });

  it('survives malformed arguments and hides non-chat models', () => {
    const tool_calls = [{ id: 'c1', function: { name: 'x', arguments: '{oops' } }];
    expect(adapter.read({ choices: [{ message: { tool_calls } }] }, []).calls[0]?.input).toEqual({});
    expect(adapter.readModels({ data: [{ id: 'chat-a' }, { id: 'text-embedding-3' }] })).toEqual(['chat-a']);
  });
});

describe('gemini', () => {
  const adapter = ADAPTERS.gemini;

  it('addresses the model in the URL and keeps the key out of it', () => {
    const req = request('gemini', 'gem-1');
    const http = adapter.chat('KEY', req, adapter.extend([], req.input));
    expect(http.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gem-1:generateContent');
    expect(http.headers['x-goog-api-key']).toBe('KEY');
    expect(body(http.body)).toMatchObject({
      systemInstruction: { parts: [{ text: 'SYSTEM' }] },
      contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      tools: [{ functionDeclarations: tools }],
    });
  });

  it('keeps thought signatures, skips thoughts in the text, and invents ids it never sends back', () => {
    const parts = [
      { text: 'private reasoning', thought: true },
      { functionCall: { name: 'search_nodes', args: { query: 'x' } }, thoughtSignature: 'sig' },
    ];
    const reply = adapter.read({ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }] }, []);
    expect(reply.text).toBe('');
    expect(reply.stop).toBe('tools');
    expect(reply.history).toEqual([{ role: 'model', parts }]);
    const call = reply.calls[0];
    expect(call?.input).toEqual({ query: 'x' });
    expect(adapter.extend([], { results: [{ id: call?.id ?? '', name: 'search_nodes', content: '[]' }] })).toEqual([
      { role: 'user', parts: [{ functionResponse: { name: 'search_nodes', response: { result: '[]' } } }] },
    ]);
  });

  it('lists only models that can generate content', () => {
    expect(
      adapter.readModels({
        models: [
          { name: 'models/gem-1', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/embed-1', supportedGenerationMethods: ['embedContent'] },
        ],
      }),
    ).toEqual(['gem-1']);
  });
});

describe('gemini speech', () => {
  it('asks the Interactions API for a single-speaker WAV without exposing the key in the URL', () => {
    const http = speechRequest('KEY', 'gemini-3.8-flash-lite-tts', 'A clear reply.', 'Kore');
    expect(http.url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
    expect(http.headers['x-goog-api-key']).toBe('KEY');
    expect(body(http.body)).toMatchObject({
      model: 'gemini-3.8-flash-lite-tts',
      input: [{ type: 'user_input', content: [{ type: 'text', text: 'A clear reply.' }] }],
      response_format: { type: 'audio', mime_type: 'audio/wav' },
      generation_config: { speech_config: [{ voice: 'Kore' }] },
    });
  });

  it('reads the last audio block and rejects an empty response', () => {
    expect(readSpeech({
      steps: [
        { type: 'model_output', content: [{ type: 'audio', data: 'FIRST' }] },
        { type: 'model_output', content: [{ type: 'text', text: 'ignored' }, { type: 'audio', data: 'SECOND' }] },
      ],
    })).toBe('SECOND');
    expect(() => readSpeech({ steps: [{ type: 'model_output', content: [] }] })).toThrow('Gemini returned no audio.');
  });
});

describe('gemini streaming', () => {
  const piece = (parts: unknown[], finishReason?: string) => ({ candidates: [{ content: { parts }, ...(finishReason ? { finishReason } : {}) }] });

  it('asks the streaming endpoint for the same request', () => {
    const http = ADAPTERS.gemini.chat('KEY', request('gemini', 'gem-1'), []);
    expect(geminiStreamRequest(http)).toEqual({ ...http, url: 'https://generativelanguage.googleapis.com/v1beta/models/gem-1:streamGenerateContent?alt=sse' });
  });

  it('shows only the visible words of a piece', () => {
    expect(geminiChunkText(piece([{ text: 'hmm', thought: true }, { text: 'Hel' }, { functionCall: { name: 'x' } }]))).toBe('Hel');
  });

  it('folds the pieces into one response, joining text and keeping signed parts whole', () => {
    const call = { functionCall: { name: 'search_nodes', args: { query: 'x' } }, thoughtSignature: 'sig' };
    const merged = mergeGeminiChunks([piece([{ text: 'Hel' }]), piece([{ text: 'lo.' }]), piece([call], 'STOP')]);
    const reply = ADAPTERS.gemini.read(merged, []);
    expect(reply.text).toBe('Hello.');
    expect(reply.stop).toBe('tools');
    expect(reply.history).toEqual([{ role: 'model', parts: [{ text: 'Hello.' }, call] }]);
  });
});

describe('reading a PDF', () => {
  it('sends the document itself, not a link to it', () => {
    const parts = (body(pdfRequest('KEY', 'lite', 'QUJD').body).contents as { parts: Record<string, unknown>[] }[])[0]?.parts;
    expect(parts?.[0]).toEqual({ inlineData: { mimeType: 'application/pdf', data: 'QUJD' } });
  });
});

describe('thinking level', () => {
  it('is sent in each provider’s own field, and not at all by default', () => {
    const sent = (provider: keyof typeof ADAPTERS, thinking: AiChatRequest['thinking']) =>
      body(ADAPTERS[provider].chat('KEY', { ...request(provider, 'm'), thinking }, []).body);
    expect(sent('gemini', 'high').generationConfig).toEqual({ thinkingConfig: { thinkingLevel: 'high' } });
    expect(sent('anthropic', 'low').output_config).toEqual({ effort: 'low' });
    expect(sent('openai', 'medium').reasoning_effort).toBe('medium');
    expect(sent('gemini', 'default').generationConfig).toBeUndefined();
    expect(sent('anthropic', 'default').output_config).toBeUndefined();
    expect(sent('openai', 'default').reasoning_effort).toBeUndefined();
  });
});

describe('latestFlash', () => {
  it('picks the highest plain Flash and ignores variants', () => {
    expect(
      latestFlash(['gemini-2.5-flash', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.8-flash-tts', 'gemini-3.5-flash-lite', 'gemini-3-flash-preview', 'gemini-4-hydrogen']),
    ).toBe('gemini-3.8-flash');
    expect(latestFlash(['gemini-4-hydrogen'])).toBe('');
  });
});

describe('GEMINI_VOICES', () => {
  it('offers the 30 documented voices and only accepts a listed voice', () => {
    expect(new Set(GEMINI_VOICES.map((voice) => voice.id)).size).toBe(30);
    expect(isGeminiVoice('Kore')).toBe(true);
    expect(isGeminiVoice('Sulafat')).toBe(true);
    expect(isGeminiVoice('unknown')).toBe(false);
  });
});

describe('latestGeminiTts', () => {
  it('picks the newest stable Flash-Lite TTS model', () => {
    expect(latestGeminiTts([
      'gemini-3.8-flash-lite-tts',
      'gemini-3.6-flash-lite-tts',
      'gemini-3.8-flash-tts',
      'gemini-3.1-flash-tts-preview',
      'gemini-3.8-flash-lite',
    ])).toBe('gemini-3.8-flash-lite-tts');
    expect(latestGeminiTts(['gemini-3.8-flash-tts'])).toBe('');
  });
});

describe('geminiFallbacks', () => {
  const ids = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.8-flash-tts'];

  it('steps down one Flash, then to the newest Flash-Lite', () => {
    expect(geminiFallbacks('gemini-3.8-flash', ids)).toEqual(['gemini-3.6-flash', 'gemini-3.5-flash-lite']);
    expect(geminiFallbacks('gemini-3.5-flash', ids)).toEqual(['gemini-3.5-flash-lite']);
  });

  it('offers the newest Flash for a model outside the Flash line, and never the model itself', () => {
    expect(geminiFallbacks('gemini-4-hydrogen', ids)).toEqual(['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
    expect(geminiFallbacks('gemini-3.5-flash-lite', ids)).toEqual(['gemini-3.8-flash']);
  });
});

describe('errorMessage', () => {
  it('names a rejected key and passes the provider’s reason through', () => {
    expect(errorMessage(401, { error: { message: 'invalid x-api-key' } })).toBe('The key was rejected (401). invalid x-api-key');
    expect(errorMessage(500, { error: 'boom' })).toBe('Request failed (500). boom');
  });
});
