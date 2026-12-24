/** The assistant bridge's contract, shared by the main process and the renderer. */
export const AI_PROVIDERS = ['anthropic', 'openai', 'gemini', 'kimi'] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export const AI_PROVIDER_LABEL: Record<AiProvider, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  gemini: 'Gemini',
  kimi: 'Kimi Code (local)',
};

export function isAiProvider(value: unknown): value is AiProvider {
  return AI_PROVIDERS.some((provider) => provider === value);
}

/** How hard the model should think. `default` sends nothing and leaves it to the model. */
export const AI_THINKING = ['default', 'low', 'medium', 'high'] as const;
export type AiThinking = (typeof AI_THINKING)[number];

export function isAiThinking(value: unknown): value is AiThinking {
  return AI_THINKING.some((level) => level === value);
}

/** The newest plain Flash model in a provider's list: `gemini-3.8-flash` over `gemini-3.6-flash`,
 *  never a lite, live, TTS or preview variant. Empty when the list has none. */
export function latestFlash(ids: readonly string[]): string {
  const versions = ids.flatMap((id) => {
    const match = /^gemini-(\d+(?:\.\d+)?)-flash$/.exec(id);
    return match ? [{ id, version: Number(match[1]) }] : [];
  });
  return versions.sort((a, b) => b.version - a.version)[0]?.id ?? '';
}

const GEMINI_NOISE = /embedding|aqa|bison|gecko|imagen|veo|tts|native-audio|robotics|computer-use/i;

/** Ranks dynamic provider models so newest flagship/flash models surface first. */
export function rankModels(provider: AiProvider, ids: readonly string[]): string[] {
  const clean = [...new Set(ids.filter(Boolean))];
  if (provider === 'gemini') {
    const score = (id: string): number => {
      const ver = /^gemini-(\d+(?:\.\d+)?)/.exec(id)?.[1];
      const v = ver ? Number(ver) * 100 : 0;
      const tier = id.includes('-pro') ? 30 : id.includes('-flash-lite') ? 10 : id.includes('-flash') ? 20 : 5;
      const penalty = id.includes('preview') || id.includes('exp') ? -4 : id.includes('-001') || id.includes('-002') ? -2 : 0;
      return v + tier + penalty;
    };
    return clean
      .filter((id) => !GEMINI_NOISE.test(id))
      .sort((a, b) => score(b) - score(a) || a.localeCompare(b));
  }
  if (provider === 'anthropic') {
    const score = (id: string): number => {
      const tier = id.includes('opus') ? 300 : id.includes('sonnet') ? 200 : id.includes('haiku') ? 100 : 0;
      const ver = /(\d+)[-.](\d+)/.exec(id);
      const v = ver ? Number(ver[1]) * 10 + Number(ver[2]) : 0;
      return tier + v;
    };
    return clean.sort((a, b) => score(b) - score(a) || b.localeCompare(a));
  }
  if (provider === 'openai') {
    const score = (id: string): number => {
      if (/^gpt-5/.test(id)) return 500;
      if (/^o[34]/.test(id)) return 400;
      if (/^gpt-4\.1/.test(id)) return 350;
      if (/^gpt-4o/.test(id)) return 300;
      return 100;
    };
    return clean.sort((a, b) => score(b) - score(a) || b.localeCompare(a));
  }
  return clean;
}

/**
 * What to try when a Gemini model is overloaded: the next plain Flash down, then the
 * newest Flash-Lite, which runs on separate capacity and is rarely busy.
 */
export function geminiFallbacks(model: string, ids: readonly string[]): string[] {
  const version = (id: string, suffix: string): number =>
    Number(new RegExp(`^gemini-(\\d+(?:\\.\\d+)?)-${suffix}$`).exec(id)?.[1] ?? NaN);
  const newest = (suffix: string, below: number): string | undefined =>
    ids
      .filter((id) => version(id, suffix) < below)
      .sort((a, b) => version(b, suffix) - version(a, suffix))[0];
  const current = version(model, 'flash');
  const chain = [
    newest('flash', Number.isNaN(current) ? Infinity : current),
    newest('flash-lite', Infinity),
  ];
  return chain.filter((id): id is string => id !== undefined && id !== model);
}

/** The newest Flash-Lite: small, quick and on separate capacity — right for transcription. */
export function latestFlashLite(ids: readonly string[]): string {
  return geminiFallbacks('', ids).at(-1) ?? '';
}

export const GEMINI_VOICES = [
  { id: 'Zephyr', style: 'Bright' },
  { id: 'Puck', style: 'Upbeat' },
  { id: 'Charon', style: 'Informative' },
  { id: 'Kore', style: 'Firm' },
  { id: 'Fenrir', style: 'Excitable' },
  { id: 'Leda', style: 'Youthful' },
  { id: 'Orus', style: 'Firm' },
  { id: 'Aoede', style: 'Breezy' },
  { id: 'Callirrhoe', style: 'Easy-going' },
  { id: 'Autonoe', style: 'Bright' },
  { id: 'Enceladus', style: 'Breathy' },
  { id: 'Iapetus', style: 'Clear' },
  { id: 'Umbriel', style: 'Easy-going' },
  { id: 'Algieba', style: 'Smooth' },
  { id: 'Despina', style: 'Smooth' },
  { id: 'Erinome', style: 'Clear' },
  { id: 'Algenib', style: 'Gravelly' },
  { id: 'Rasalgethi', style: 'Informative' },
  { id: 'Laomedeia', style: 'Upbeat' },
  { id: 'Achernar', style: 'Soft' },
  { id: 'Alnilam', style: 'Firm' },
  { id: 'Schedar', style: 'Even' },
  { id: 'Gacrux', style: 'Mature' },
  { id: 'Pulcherrima', style: 'Forward' },
  { id: 'Achird', style: 'Friendly' },
  { id: 'Zubenelgenubi', style: 'Casual' },
  { id: 'Vindemiatrix', style: 'Gentle' },
  { id: 'Sadachbia', style: 'Lively' },
  { id: 'Sadaltager', style: 'Knowledgeable' },
  { id: 'Sulafat', style: 'Warm' },
] as const;
export type GeminiVoice = (typeof GEMINI_VOICES)[number]['id'];

export function isGeminiVoice(value: unknown): value is GeminiVoice {
  return GEMINI_VOICES.some((voice) => voice.id === value);
}

/** The fast TTS line Google recommends for conversational voice agents. */
export function latestGeminiTts(ids: readonly string[]): string {
  const versions = ids.flatMap((id) => {
    const match = /^gemini-(\d+(?:\.\d+)?)-flash-lite-tts$/.exec(id);
    return match ? [{ id, version: Number(match[1]) }] : [];
  });
  return versions.sort((a, b) => b.version - a.version)[0]?.id ?? '';
}

export interface AiTool {
  name: string;
  description: string;
  /** JSON Schema, kept to the subset all three cloud providers accept. */
  parameters: Record<string, unknown>;
}

export interface AiToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface AiToolResult {
  id: string;
  name: string;
  content: string;
  isError?: boolean;
}

export type AiInput = { text: string } | { results: AiToolResult[] };

export interface AiChatRequest {
  provider: AiProvider;
  model: string;
  thinking: AiThinking;
  system: string;
  tools: AiTool[];
  /** The provider's own message format, opaque to the renderer: it carries reasoning
   *  blocks and signatures that must be replayed byte for byte. */
  history: unknown[];
  input: AiInput;
  /** All requests in one typed-chat run share this identity for cancellation. */
  runId?: string;
}

export interface AiChatResponse {
  history: unknown[];
  text: string;
  calls: AiToolCall[];
  stop: 'end' | 'tools' | 'limit' | 'refusal';
  /** Something the owner should know about how this reply was produced. */
  notice?: string;
}

export interface LiveHistoryItem {
  role: 'user' | 'model';
  text: string;
}

export interface LiveStartRequest {
  voice: GeminiVoice;
  system: string;
  tools: AiTool[];
  history: LiveHistoryItem[];
}

export type LiveClientMessage =
  | { kind: 'audio'; data: string }
  | { kind: 'text'; text: string }
  | { kind: 'tools'; results: AiToolResult[] };

export type LiveEvent =
  | { kind: 'audio'; data: string }
  | { kind: 'transcript'; role: 'user' | 'model'; text: string }
  | { kind: 'turn'; input: string; output: string; interrupted: boolean }
  | { kind: 'tools'; calls: AiToolCall[] }
  | { kind: 'error'; message: string };

export interface AiPage {
  url: string;
  title: string;
  description: string;
  text: string;
  /** True when the page was longer than what is returned. */
  truncated: boolean;
}

/** One file in the assistant's notebook, as the index shows it. */
export interface AiNote {
  name: string;
  title: string;
  chars: number;
  updatedAt: number;
}

export const AI_NOTE_ERROR_CODES = [
  'NOTE_INVALID_NAME',
  'NOTE_NOT_FOUND',
  'NOTE_EXISTS',
  'NOTE_EMPTY',
  'NOTE_TOO_LARGE',
  'NOTE_LIMIT',
  'NOTE_REVISION_CONFLICT',
  'NOTE_DIRTY',
] as const;
export type AiNoteErrorCode = (typeof AI_NOTE_ERROR_CODES)[number];

export const AI_NOTE_EXPORT_FORMATS = ['markdown', 'html', 'text', 'pdf', 'docx'] as const;
export type AiNoteExportFormat = (typeof AI_NOTE_EXPORT_FORMATS)[number];

export type AiNoteRequest =
  | { op: 'list' }
  | { op: 'read'; name: string }
  /** Legacy assistant write. The main process rejects it while the editor is dirty. */
  | { op: 'write'; name: string; content: string }
  /** Editor autosave. Null creates a new note; a number must match the latest mtime. */
  | { op: 'save'; name: string; content: string; expectedUpdatedAt: number | null }
  | { op: 'rename'; name: string; nextName: string; expectedUpdatedAt: number }
  | { op: 'remove'; name: string; expectedUpdatedAt?: number }
  /** Dirty state is main-process state, so model writes cannot race an open editor. */
  | { op: 'dirty'; name: string; dirty: boolean }
  /** Exports the saved note, or an explicitly supplied current draft, through a save dialog. */
  | { op: 'export'; name: string; format: AiNoteExportFormat; content?: string }
  /** Show the notebook folder in Finder. */
  | { op: 'reveal' };

export interface AiNoteResponse {
  notes: AiNote[];
  text?: string;
  updatedAt?: number;
  exportedTo?: string;
  canceled?: boolean;
}

/** Live search output. Keyless engines have an empty answer and carry snippets; Google (through Gemini) writes an answer. */
export interface AiSearch {
  /** Which engine answered, once the search has run. */
  engine?: string;
  answer: string;
  sources: { title: string; url: string; description?: string }[];
}

export interface AiComputerResult {
  text: string;
  note: string;
  isError?: boolean;
}

export interface AiComputerPermissions {
  screen: string;
  accessibility: boolean;
}

export interface AiCliModelOption {
  id: string;
  label: string;
  tag?: string;
}

export interface AiCliAgentInfo {
  id: 'kimi' | 'claude' | 'antigravity' | 'codex' | 'gemini' | 'opencode';
  label: string;
  binary: string;
  installed: boolean;
  executable: string | null;
  version: string | null;
  models: AiCliModelOption[];
  supportsEffort: boolean;
  authHint: string;
}

export type AiAttachmentKind =
  | 'markdown'
  | 'pdf'
  | 'code'
  | 'text'
  | 'document'
  | 'image'
  | 'binary';

export interface AiAttachment {
  id: string;
  name: string;
  ext: string;
  kind: AiAttachmentKind;
  sizeBytes: number;
  text: string;
  truncated: boolean;
  pageCount?: number;
  note?: string;
}

export type AiAccountProvider = Exclude<AiProvider, 'kimi'>;
export type AiAccountKind = 'api-key' | 'cli-profile';
export type AiAccountStatus = 'ready' | 'rate-limited' | 'invalid' | 'needs-login' | 'cli-profile';

export interface AiQuotaWindow {
  limit: number | null;
  remaining: number | null;
  usedPercent: number | null;
  resetsAt: number | null;
}

export interface AiAccountUsageSummary {
  requestsToday: number;
  inputTokensToday: number;
  outputTokensToday: number;
  cachedTokensToday: number;
  costTodayUsd: number;
  requests5h: number;
  tokens5h: number;
  requests7d: number;
  tokens7d: number;
  cost7dUsd: number;
  totalRequests: number;
  totalTokens: number;
  totalCostUsd: number;
  dailyTokenLimit: number | null;
  dailyPercent: number | null;
  rateLimitRequests: AiQuotaWindow | null;
  rateLimitTokens: AiQuotaWindow | null;
  oauthSession: AiQuotaWindow | null;
  oauthWeekly: AiQuotaWindow | null;
  cooldownUntil: number | null;
  lastUsedAt: number | null;
  lastModel: string | null;
}

export interface AntigravityQuotaBucket {
  id: string;
  name: string;
  group: string;
  windowMinutes: number;
  usedPercent: number;
  resetsAt: number | null;
}

export interface AntigravityAccountUsage {
  session: AiQuotaWindow | null;
  weekly: AiQuotaWindow | null;
  buckets: AntigravityQuotaBucket[];
  updatedAt: number;
  error: string | null;
}

export interface AntigravityAccountEntry {
  id: string;
  email: string | null;
  subject: string | null;
  authMethod: string;
  active: boolean;
  usage: AntigravityAccountUsage | null;
  createdAt: number;
  updatedAt: number;
}

export interface AntigravityAccountState {
  cliInstalled: boolean;
  accounts: AntigravityAccountEntry[];
  activeAccountId: string | null;
  selectedAccountId: string | null;
  currentAccount: {
    email: string | null;
    subject: string | null;
    authMethod: string;
  } | null;
  error: string | null;
}

export type CliLoginProvider = AiAccountProvider | 'antigravity';
export type CliLoginPhase =
  | 'starting'
  | 'waiting'
  | 'verifying'
  | 'signedIn'
  | 'failed'
  | 'cancelled';

export interface CliLoginSessionState {
  flowId: string;
  provider: CliLoginProvider;
  accountId: string | null;
  phase: CliLoginPhase;
  url: string | null;
  needsCode: boolean;
  error: string | null;
  command: string | null;
}

export type AiAntigravityAction =
  | 'signIn'
  | 'addAccount'
  | 'saveCurrent'
  | 'select'
  | 'remove'
  | 'usage';

export interface AiAccountSummary {
  id: string;
  provider: AiAccountProvider;
  label: string;
  kind: AiAccountKind;
  keyHint: string | null;
  cliConfigDir: string | null;
  email: string | null;
  planLabel: string | null;
  signedIn: boolean;
  active: boolean;
  status: AiAccountStatus;
  lastError: string | null;
  lastCheckedAt: number | null;
  modelCount: number | null;
  usage: AiAccountUsageSummary;
  createdAt: number;
}

export interface AiAccountInput {
  id?: string;
  provider: AiAccountProvider;
  label: string;
  kind?: AiAccountKind;
  apiKey?: string;
  dailyTokenLimit?: number | null;
  setActive?: boolean;
}

export interface AiAccountsSnapshot {
  accounts: AiAccountSummary[];
  activeByProvider: Partial<Record<AiAccountProvider, string>>;
  autoFailover: boolean;
  systemCliLogins: {
    claude: string | null;
    gemini: string | null;
    openai: string | null;
    antigravity: string | null;
  };
  antigravity: AntigravityAccountState;
  activeLogin: CliLoginSessionState | null;
}

export interface AiAccountSignInResult {
  launched: boolean;
  command: string;
  login: CliLoginSessionState | null;
  snapshot: AiAccountsSnapshot;
}

export interface AiLoginActionResult {
  login: CliLoginSessionState | null;
  snapshot: AiAccountsSnapshot;
}

export interface AiBridge {
  /** Which providers are ready: a saved cloud key, or the installed local Kimi CLI. */
  status: () => Promise<Record<AiProvider, boolean>>;
  listCliAgents: () => Promise<AiCliAgentInfo[]>;
  setKey: (provider: AiProvider, key: string | null) => Promise<void>;
  /** Multi-account inventory with per-account usage, cost, and live rate-limit quotas. */
  accounts: () => Promise<AiAccountsSnapshot>;
  saveAccount: (input: AiAccountInput) => Promise<AiAccountsSnapshot>;
  removeAccount: (accountId: string) => Promise<AiAccountsSnapshot>;
  selectAccount: (provider: AiAccountProvider, accountId: string) => Promise<AiAccountsSnapshot>;
  checkAccount: (accountId: string) => Promise<AiAccountsSnapshot>;
  signInAccount: (
    accountId: string,
    options?: { copyLink?: boolean },
  ) => Promise<AiAccountSignInResult>;
  loginState: () => Promise<AiLoginActionResult>;
  submitLoginCode: (flowId: string, code: string) => Promise<AiLoginActionResult>;
  cancelLogin: (flowId: string) => Promise<AiLoginActionResult>;
  antigravityAction: (
    action: AiAntigravityAction,
    arg?: string,
    options?: { copyLink?: boolean },
  ) => Promise<AiLoginActionResult>;
  setAutoFailover: (enabled: boolean) => Promise<AiAccountsSnapshot>;
  models: (provider: AiProvider) => Promise<string[]>;
  /** Pick one or more local files (.md, .pdf, code, docs, any file) to attach in chat. */
  pickFiles: () => Promise<AiAttachment[]>;
  /** Parse a dropped or pasted file from base64 bytes through the main-process extractor. */
  readFile: (name: string, base64: string) => Promise<AiAttachment>;
  /** `onDelta` receives the reply's text as it is written, where the provider streams. */
  chat: (request: AiChatRequest, onDelta?: (text: string) => void) => Promise<AiChatResponse>;
  cancelChat: (runId: string) => Promise<void>;
  fetchPage: (url: string) => Promise<AiPage>;
  /** Search the public web directly; no provider key is needed. */
  search: (query: string) => Promise<AiSearch>;
  /** The assistant's notebook of markdown files. Every operation answers with the current index;
   *  `read` also returns its text and mtime revision; `export` adds a path or canceled flag. */
  notes: (request: AiNoteRequest) => Promise<AiNoteResponse>;
  /** Read a PDF on the public web and return its substance as text; needs a Gemini key. */
  readPdf: (url: string) => Promise<AiPage>;
  /** Speech to text. Takes base64 WAV; needs a Gemini key. */
  transcribe: (wavBase64: string) => Promise<string>;
  /** Text to speech in the selected Gemini voice. Resolves with base64 WAV; needs a Gemini key. */
  synthesize: (text: string, voice: GeminiVoice) => Promise<string>;
  liveStart: (request: LiveStartRequest) => Promise<void>;
  liveSend: (message: LiveClientMessage) => Promise<void>;
  liveStop: () => Promise<void>;
  onLive: (listener: (event: LiveEvent) => void) => () => void;
  computerTask: (goal: string) => Promise<AiComputerResult>;
  computerCancel: () => Promise<void>;
  computerPermissions: () => Promise<AiComputerPermissions>;
  computerSetup: () => Promise<AiComputerPermissions>;
}

export const AI_CHANNELS = {
  status: 'brain:ai:status',
  listCliAgents: 'brain:ai:list-cli-agents',
  setKey: 'brain:ai:set-key',
  accounts: 'brain:ai:accounts',
  saveAccount: 'brain:ai:save-account',
  removeAccount: 'brain:ai:remove-account',
  selectAccount: 'brain:ai:select-account',
  checkAccount: 'brain:ai:check-account',
  signInAccount: 'brain:ai:sign-in-account',
  loginState: 'brain:ai:login-state',
  submitLoginCode: 'brain:ai:submit-login-code',
  cancelLogin: 'brain:ai:cancel-login',
  antigravityAction: 'brain:ai:antigravity-action',
  setAutoFailover: 'brain:ai:set-auto-failover',
  models: 'brain:ai:models',
  pickFiles: 'brain:ai:pick-files',
  readFile: 'brain:ai:read-file',
  chat: 'brain:ai:chat',
  cancelChat: 'brain:ai:cancel-chat',
  fetchPage: 'brain:ai:fetch-page',
  search: 'brain:ai:search',
  readPdf: 'brain:ai:read-pdf',
  notes: 'brain:ai:notes',
  transcribe: 'brain:ai:transcribe',
  /** Main to renderer: a piece of a reply in progress. */
  delta: 'brain:ai:delta',
  synthesize: 'brain:ai:synthesize',
  liveStart: 'brain:ai:live-start',
  liveSend: 'brain:ai:live-send',
  liveStop: 'brain:ai:live-stop',
  liveEvent: 'brain:ai:live-event',
  computerTask: 'brain:ai:computer-task',
  computerCancel: 'brain:ai:computer-cancel',
  computerPermissions: 'brain:ai:computer-permissions',
  computerSetup: 'brain:ai:computer-setup',
} as const;
