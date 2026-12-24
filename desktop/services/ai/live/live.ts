import type { AiTool, AiToolCall, AiToolResult, GeminiVoice } from '../../../../shared/ipc/ai.js';

type Json = Record<string, unknown>;
const obj = (value: unknown): Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

export function liveSetup(model: string, voice: GeminiVoice, system: string, tools: readonly AiTool[]) {
  return {
    setup: {
      model: `models/${model}`,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
      },
      systemInstruction: { parts: [{ text: system }] },
      ...(tools.length > 0 ? { tools: [{ functionDeclarations: tools.map((tool) => ({ ...tool, behavior: 'BLOCKING' })) }] } : {}),
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      historyConfig: { initialHistoryInClientContent: true },
    },
  };
}

/** The newest stable Live model, excluding previews and extended-thinking variants. */
export function latestGeminiLive(ids: readonly string[]): string {
  const versions = ids.flatMap((id) => {
    const match = /^gemini-(\d+(?:\.\d+)?)-live$/.exec(id);
    return match ? [{ id, version: Number(match[1]) }] : [];
  });
  return versions.sort((a, b) => b.version - a.version)[0]?.id ?? '';
}

export function readGeminiLiveModels(json: unknown): string[] {
  return list(obj(json).models)
    .map(obj)
    .filter((model) => list(model.supportedGenerationMethods).includes('bidiGenerateContent'))
    .map((model) => str(model.name).replace(/^models\//, ''))
    .filter(Boolean);
}

export function liveHistory(items: readonly { role: 'user' | 'model'; text: string }[]) {
  if (items.length === 0) return null;
  return {
    clientContent: {
      turns: items.map((item) => ({ role: item.role, parts: [{ text: item.text }] })),
      turnComplete: false,
    },
  };
}

export function liveText(text: string) {
  return { realtimeInput: { text } };
}

export function liveAudio(base64: string) {
  return { realtimeInput: { audio: { data: base64, mimeType: 'audio/pcm;rate=16000' } } };
}

export function liveToolResponse(results: readonly AiToolResult[]) {
  return {
    toolResponse: {
      functionResponses: results.map((result) => ({
        id: result.id,
        name: result.name,
        response: result.isError ? { error: result.content } : { result: result.content },
      })),
    },
  };
}

export interface LiveMessage {
  audio: string[];
  input: string;
  output: string;
  calls: AiToolCall[];
  interrupted: boolean;
  turnComplete: boolean;
  goAway: boolean;
}

export function parseLiveMessage(json: unknown): LiveMessage {
  const body = obj(json);
  const content = obj(body.serverContent);
  const parts = list(obj(content.modelTurn).parts).map(obj);
  const goAway = body.goAway;
  return {
    audio: parts.map((part) => str(obj(part.inlineData).data)).filter(Boolean),
    input: str(obj(content.inputTranscription).text),
    output: str(obj(content.outputTranscription).text),
    calls: list(obj(body.toolCall).functionCalls)
      .map(obj)
      .map((call) => ({ id: str(call.id), name: str(call.name), input: obj(call.args) })),
    interrupted: content.interrupted === true,
    turnComplete: content.turnComplete === true,
    goAway:
      goAway === true ||
      (typeof goAway === 'object' && goAway !== null && !Array.isArray(goAway)),
  };
}

// There is no Live client error-close message: the socket owner uses WebSocket.close().
