import type { AiAccountProvider, AiQuotaWindow } from '../../../../shared/ipc/ai.js';

export interface TokenUsageReading {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
}

export interface RateLimitReading {
  requests?: AiQuotaWindow;
  tokens?: AiQuotaWindow;
  retryAfterMs?: number;
}

export function maskApiKey(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= 10) return '••••';
  return `${trimmed.slice(0, 6)}…${trimmed.slice(-4)}`;
}

function asObj(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

/** Extracts real token counts from Anthropic, OpenAI, and Gemini responses. */
export function extractResponseUsage(
  provider: AiAccountProvider,
  json: unknown,
): TokenUsageReading | null {
  const body = asObj(json);
  if (provider === 'anthropic') {
    const usage = asObj(body.usage);
    const input = num(usage.input_tokens);
    const output = num(usage.output_tokens);
    const cached = num(usage.cache_read_input_tokens) + num(usage.cache_creation_input_tokens);
    if (input === 0 && output === 0 && cached === 0) return null;
    return { inputTokens: input, outputTokens: output, cachedTokens: cached };
  }
  if (provider === 'gemini') {
    const meta = asObj(body.usageMetadata);
    const input = num(meta.promptTokenCount);
    const output = num(meta.candidatesTokenCount) + num(meta.thoughtsTokenCount);
    const cached = num(meta.cachedContentTokenCount);
    if (input === 0 && output === 0 && cached === 0) return null;
    return { inputTokens: input, outputTokens: output, cachedTokens: cached };
  }
  const usage = asObj(body.usage);
  const input = num(usage.prompt_tokens);
  const output = num(usage.completion_tokens);
  const details = asObj(usage.prompt_tokens_details);
  const cached = num(details.cached_tokens);
  if (input === 0 && output === 0 && cached === 0) return null;
  return { inputTokens: input, outputTokens: output, cachedTokens: cached };
}

function parseIntHeader(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Number.parseInt(value.trim(), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function parseResetHeader(value: string | null | undefined, nowMs: number): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number.parseFloat(trimmed);
    return Number.isFinite(seconds) && seconds > 0 ? Math.round(nowMs + seconds * 1000) : null;
  }
  let deltaMs = 0;
  const re = /(\d+(?:\.\d+)?)(ms|h|m|s)/gi;
  let match: RegExpExecArray | null;
  let matched = false;
  while ((match = re.exec(trimmed)) !== null) {
    matched = true;
    const amount = Number.parseFloat(match[1] ?? '0');
    const unit = (match[2] ?? '').toLowerCase();
    if (unit === 'ms') deltaMs += amount;
    else if (unit === 's') deltaMs += amount * 1000;
    else if (unit === 'm') deltaMs += amount * 60_000;
    else if (unit === 'h') deltaMs += amount * 3_600_000;
  }
  if (matched && deltaMs > 0) return Math.round(nowMs + deltaMs);
  const iso = Date.parse(trimmed);
  if (Number.isFinite(iso) && iso > nowMs - 60_000) return iso;
  return null;
}

function makeWindow(
  limit: number | null,
  remaining: number | null,
  resetsAt: number | null,
): AiQuotaWindow | null {
  if (limit === null && remaining === null && resetsAt === null) return null;
  let usedPercent: number | null = null;
  if (limit !== null && limit > 0 && remaining !== null) {
    const used = Math.max(0, limit - remaining);
    usedPercent = Math.min(100, Math.max(0, Math.round((used / limit) * 100)));
  }
  return { limit, remaining, usedPercent, resetsAt };
}

/** Parses live Anthropic / OpenAI / standard HTTP rate-limit & retry-after headers. */
export function extractRateLimitHeaders(
  provider: AiAccountProvider,
  headers: Headers | Record<string, string>,
  nowMs = Date.now(),
): RateLimitReading | null {
  const get = (name: string): string | null => {
    if (headers instanceof Headers) return headers.get(name);
    const lower = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === lower) return v;
    }
    return null;
  };

  let requests: AiQuotaWindow | null = null;
  let tokens: AiQuotaWindow | null = null;

  if (provider === 'anthropic') {
    requests = makeWindow(
      parseIntHeader(get('anthropic-ratelimit-requests-limit')),
      parseIntHeader(get('anthropic-ratelimit-requests-remaining')),
      parseResetHeader(get('anthropic-ratelimit-requests-reset'), nowMs),
    );
    tokens = makeWindow(
      parseIntHeader(get('anthropic-ratelimit-tokens-limit') ?? get('anthropic-ratelimit-input-tokens-limit')),
      parseIntHeader(get('anthropic-ratelimit-tokens-remaining') ?? get('anthropic-ratelimit-input-tokens-remaining')),
      parseResetHeader(get('anthropic-ratelimit-tokens-reset') ?? get('anthropic-ratelimit-input-tokens-reset'), nowMs),
    );
  } else if (provider === 'openai') {
    requests = makeWindow(
      parseIntHeader(get('x-ratelimit-limit-requests')),
      parseIntHeader(get('x-ratelimit-remaining-requests')),
      parseResetHeader(get('x-ratelimit-reset-requests'), nowMs),
    );
    tokens = makeWindow(
      parseIntHeader(get('x-ratelimit-limit-tokens')),
      parseIntHeader(get('x-ratelimit-remaining-tokens')),
      parseResetHeader(get('x-ratelimit-reset-tokens'), nowMs),
    );
  }

  const retryRaw = get('retry-after');
  const retryTarget = parseResetHeader(retryRaw, nowMs);
  const retryAfterMs = retryTarget !== null ? Math.max(1_000, retryTarget - nowMs) : undefined;

  if (!requests && !tokens && retryAfterMs === undefined) return null;
  return {
    ...(requests ? { requests } : {}),
    ...(tokens ? { tokens } : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
  };
}

/** Parses quota reset duration from HTTP 429 headers or provider error text. */
export function parseQuotaCooldownMs(
  message: string,
  headers?: Headers | Record<string, string>,
  nowMs = Date.now(),
): number {
  if (headers) {
    const get = (name: string): string | null => {
      if (headers instanceof Headers) return headers.get(name);
      const lower = name.toLowerCase();
      for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === lower) return v;
      }
      return null;
    };
    const retryTarget = parseResetHeader(get('retry-after'), nowMs);
    if (retryTarget !== null && retryTarget > nowMs) {
      return Math.min(24 * 3_600_000, Math.max(5_000, retryTarget - nowMs));
    }
  }
  const resetsIn = /resets?\s+in\s+(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?/i.exec(message);
  if (resetsIn && (resetsIn[1] || resetsIn[2] || resetsIn[3])) {
    const hours = Number.parseInt(resetsIn[1] ?? '0', 10);
    const mins = Number.parseInt(resetsIn[2] ?? '0', 10);
    const secs = Number.parseInt(resetsIn[3] ?? '0', 10);
    const ms = (hours * 3600 + mins * 60 + secs) * 1000;
    if (ms > 0) return Math.min(24 * 3_600_000, ms);
  }
  const retrySec = /retry(?:Delay|\s+in|\s+after)["':\s]+(\d+(?:\.\d+)?)s/i.exec(message);
  if (retrySec?.[1]) {
    const ms = Math.round(Number.parseFloat(retrySec[1]) * 1000);
    if (ms > 0) return Math.min(24 * 3_600_000, ms);
  }
  return 60_000;
}

/** Realistic USD cost estimate per million tokens for local accounting. */
export function estimateTokenCostUsd(
  provider: AiAccountProvider,
  model: string,
  inputTokens: number,
  outputTokens: number,
  cachedTokens = 0,
): number {
  const m = model.toLowerCase();
  let inRate: number;
  let outRate: number;
  if (provider === 'anthropic') {
    if (m.includes('opus')) { inRate = 15; outRate = 75; }
    else if (m.includes('haiku')) { inRate = 0.8; outRate = 4; }
    else { inRate = 3; outRate = 15; }
  } else if (provider === 'gemini') {
    if (m.includes('flash-lite')) { inRate = 0.075; outRate = 0.3; }
    else if (m.includes('flash')) { inRate = 0.15; outRate = 0.6; }
    else { inRate = 1.25; outRate = 10; }
  } else {
    if (m.includes('mini') || m.includes('nano')) { inRate = 0.25; outRate = 2; }
    else if (m.includes('gpt-5') || m.startsWith('o3')) { inRate = 2.5; outRate = 10; }
    else { inRate = 2; outRate = 8; }
  }
  const billableInput = Math.max(0, inputTokens - cachedTokens);
  const cost =
    (billableInput * inRate + cachedTokens * inRate * 0.15 + outputTokens * outRate) / 1_000_000;
  return Math.round(cost * 1_000_000) / 1_000_000;
}
