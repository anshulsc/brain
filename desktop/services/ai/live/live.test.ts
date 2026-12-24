import { describe, expect, it } from 'vitest';
import {
  latestGeminiLive,
  liveAudio,
  liveHistory,
  liveSetup,
  liveText,
  liveToolResponse,
  parseLiveMessage,
  readGeminiLiveModels,
} from './live.js';
import type { AiTool } from '../../../../shared/ipc/ai.js';

const tools: AiTool[] = [{ name: 'search_nodes', description: 'Find', parameters: { type: 'object' } }];
const emptyMessage = {
  audio: [],
  input: '',
  output: '',
  calls: [],
  interrupted: false,
  turnComplete: false,
  goAway: false,
};

describe('liveSetup', () => {
  it('configures audio, the voice, tools, transcription and client history', () => {
    expect(liveSetup('gemini-3.8-live', 'Kore', 'SYSTEM', tools)).toEqual({
      setup: {
        model: 'models/gemini-3.8-live',
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } },
        },
        systemInstruction: { parts: [{ text: 'SYSTEM' }] },
        tools: [{ functionDeclarations: tools.map((tool) => ({ ...tool, behavior: 'BLOCKING' })) }],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        historyConfig: { initialHistoryInClientContent: true },
      },
    });
  });

  it('omits an empty tools declaration', () => {
    expect(liveSetup('gemini-3.8-live', 'Kore', 'SYSTEM', []).setup).not.toHaveProperty('tools');
  });
});

describe('Gemini Live models', () => {
  it('picks the highest stable numeric version and excludes other variants', () => {
    expect(
      latestGeminiLive([
        'gemini-3.6-live',
        'gemini-3.8-live-extended-thinking',
        'gemini-10-live',
        'gemini-3.8-live',
        'gemini-11-live-preview',
        'gemini-12-flash-live',
        'models/gemini-13-live',
      ]),
    ).toBe('gemini-10-live');
    expect(latestGeminiLive(['gemini-3.8-live-preview', 'gemini-3.8-flash'])).toBe('');
  });

  it('lists only bidirectional models and removes the resource prefix', () => {
    expect(
      readGeminiLiveModels({
        models: [
          { name: 'models/gemini-3.8-live', supportedGenerationMethods: ['generateContent', 'bidiGenerateContent'] },
          { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-3.6-live', supportedGenerationMethods: ['bidiGenerateContent'] },
          { name: 'models/gemini-bad-method', supportedGenerationMethods: 'bidiGenerateContent' },
          { supportedGenerationMethods: ['bidiGenerateContent'] },
          null,
        ],
      }),
    ).toEqual(['gemini-3.8-live', 'gemini-3.6-live']);
    expect(readGeminiLiveModels(null)).toEqual([]);
  });
});

describe('Live client messages', () => {
  it('builds initial text history and omits an empty history message', () => {
    expect(liveHistory([{ role: 'user', text: 'Earlier question' }, { role: 'model', text: 'Earlier answer' }])).toEqual({
      clientContent: {
        turns: [
          { role: 'user', parts: [{ text: 'Earlier question' }] },
          { role: 'model', parts: [{ text: 'Earlier answer' }] },
        ],
        turnComplete: false,
      },
    });
    expect(liveHistory([])).toBeNull();
  });

  it('sends current text through the low-latency realtime input channel', () => {
    expect(liveText('Question')).toEqual({ realtimeInput: { text: 'Question' } });
  });

  it('frames PCM input audio', () => {
    expect(liveAudio('BASE64')).toEqual({
      realtimeInput: { audio: { data: 'BASE64', mimeType: 'audio/pcm;rate=16000' } },
    });
  });

  it('returns successful and failed tool results in their respective response fields', () => {
    expect(
      liveToolResponse([
        { id: 'c1', name: 'search_nodes', content: '[]' },
        { id: 'c2', name: 'read_node', content: 'Not found', isError: true },
      ]),
    ).toEqual({
      toolResponse: {
        functionResponses: [
          { id: 'c1', name: 'search_nodes', response: { result: '[]' } },
          { id: 'c2', name: 'read_node', response: { error: 'Not found' } },
        ],
      },
    });
    expect(liveToolResponse([])).toEqual({ toolResponse: { functionResponses: [] } });
  });
});

describe('parseLiveMessage', () => {
  it('collects audio, transcripts, calls and turn signals', () => {
    expect(
      parseLiveMessage({
        serverContent: {
          modelTurn: {
            parts: [
              { inlineData: { data: 'AUDIO-1', mimeType: 'audio/pcm;rate=24000' } },
              { text: 'not returned separately' },
              { inlineData: { data: 'AUDIO-2' } },
            ],
          },
          inputTranscription: { text: 'Question?' },
          outputTranscription: { text: 'Answer.' },
          interrupted: true,
          turnComplete: true,
        },
        toolCall: {
          functionCalls: [
            { id: 'c1', name: 'search_nodes', args: { query: 'ascal' } },
            { id: 'c2', name: 'read_node' },
          ],
        },
        goAway: { timeLeft: '10s' },
      }),
    ).toEqual({
      audio: ['AUDIO-1', 'AUDIO-2'],
      input: 'Question?',
      output: 'Answer.',
      calls: [
        { id: 'c1', name: 'search_nodes', input: { query: 'ascal' } },
        { id: 'c2', name: 'read_node', input: {} },
      ],
      interrupted: true,
      turnComplete: true,
      goAway: true,
    });
  });

  it('preserves transcript chunks verbatim for direct concatenation', () => {
    const first = parseLiveMessage({ serverContent: { inputTranscription: { text: 'How ' } } });
    const second = parseLiveMessage({ serverContent: { inputTranscription: { text: 'are you?' } } });
    expect(first.input + second.input).toBe('How are you?');
  });

  it('returns an empty aggregate for empty and malformed messages', () => {
    expect(parseLiveMessage(null)).toEqual(emptyMessage);
    expect(parseLiveMessage({ serverContent: null, toolCall: [] })).toEqual(emptyMessage);
    expect(
      parseLiveMessage({
        serverContent: {
          modelTurn: { parts: [null, { inlineData: null }, { inlineData: { data: 42 } }] },
          inputTranscription: { text: 42 },
          outputTranscription: { text: null },
          interrupted: 'yes',
          turnComplete: 1,
        },
        toolCall: { functionCalls: null },
        goAway: 'soon',
      }),
    ).toEqual(emptyMessage);
  });
});
