import {
  AI_NOTE_ERROR_CODES,
  type AiBridge,
  type AiNoteErrorCode,
} from '@shared/ipc/ai';

declare global {
  interface Window {
    /** Present only inside the Mac app (desktop/preload.cts). */
    brainAI?: AiBridge;
  }
}

export function assistantBridge(): AiBridge {
  const bridge = window.brainAI;
  if (!bridge) throw new Error('The assistant runs only in the Mac app.');
  return bridge;
}

/** Electron wraps a rejected call in its own preamble; the owner only needs the reason. */
export function bridgeError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/^Error invoking remote method '[^']+': ([A-Za-z]*Error: )?/, '');
}

export function noteErrorCode(error: unknown): AiNoteErrorCode | null {
  const message = bridgeError(error);
  return AI_NOTE_ERROR_CODES.find((code) => message.startsWith(`${code}:`)) ?? null;
}

export type {
  AiAccountInput,
  AiAccountKind,
  AiAccountProvider,
  AiAccountSignInResult,
  AiAccountsSnapshot,
  AiAccountStatus,
  AiAccountSummary,
  AiAccountUsageSummary,
  AiAntigravityAction,
  AiAttachment,
  AiAttachmentKind,
  AiBridge,
  AiChatRequest,
  AiChatResponse,
  AiCliAgentInfo,
  AiComputerPermissions,
  AiComputerResult,
  AiInput,
  AiLoginActionResult,
  AiNote,
  AiNoteErrorCode,
  AiNoteExportFormat,
  AiNoteRequest,
  AiNoteResponse,
  AiPage,
  AiProvider,
  AiQuotaWindow,
  AiSearch,
  AiThinking,
  AiTool,
  AiToolCall,
  AiToolResult,
  AntigravityAccountEntry,
  AntigravityAccountState,
  AntigravityAccountUsage,
  AntigravityQuotaBucket,
  CliLoginPhase,
  CliLoginProvider,
  CliLoginSessionState,
  GeminiVoice,
  LiveClientMessage,
  LiveEvent,
  LiveHistoryItem,
} from '@shared/ipc/ai';
export {
  AI_NOTE_ERROR_CODES,
  AI_NOTE_EXPORT_FORMATS,
  AI_PROVIDERS,
  AI_PROVIDER_LABEL,
  AI_THINKING,
  GEMINI_VOICES,
  isAiProvider,
  isAiThinking,
  isGeminiVoice,
  latestFlash,
  rankModels,
} from '@shared/ipc/ai';
