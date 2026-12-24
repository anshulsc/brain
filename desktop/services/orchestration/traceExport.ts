import { homedir } from 'node:os';
import { array, boolean, literal, number, object, string, union, unknown as unknownType } from 'zod';
import type {
  OrchCheckpoint,
  OrchDagConvergence,
  OrchDecisionGate,
  OrchDispatch,
  OrchMessage,
  OrchRun,
  OrchRunDetail,
  OrchTask,
} from '../../../shared/ipc/orchestration.js';

export const BRAIN_TRACE_SCHEMA_VERSION = 1;

export interface RedactOptions {
  homeDir?: string;
  extraRedactValues?: readonly string[];
}

export interface RedactionSummary {
  totalRedactions: number;
  categories: Record<string, number>;
}

export interface TraceTimelineStats {
  totalDurationMs: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCachedTokens: number;
  hookCount: number;
  checkpointCount: number;
  gateCount: number;
  messageCount: number;
}

export interface SanitizedBrainTrace {
  schemaVersion: 1;
  exportedAt: number;
  redactionSummary: RedactionSummary;
  timelineStats: TraceTimelineStats;
  run: OrchRun;
  tasks: OrchTask[];
  dispatches: OrchDispatch[];
  messages: OrchMessage[];
  gates: OrchDecisionGate[];
  checkpoints: OrchCheckpoint[];
  convergence: OrchDagConvergence;
}

interface RedactionRule {
  category: string;
  regex: RegExp;
  replace: (...args: string[]) => string;
}

const REDACTION_RULES: readonly RedactionRule[] = [
  {
    category: 'PRIVATE_KEY',
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: () => '[REDACTED:PRIVATE_KEY]',
  },
  {
    category: 'ANTHROPIC_KEY',
    regex: /\bsk-ant-[A-Za-z0-9_-]{12,}\b/g,
    replace: () => '[REDACTED:ANTHROPIC_KEY]',
  },
  {
    category: 'OPENAI_KEY',
    regex: /\bsk-(?:proj-|svcacct-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g,
    replace: () => '[REDACTED:API_KEY]',
  },
  {
    category: 'GITHUB_TOKEN',
    regex: /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
    replace: () => '[REDACTED:GITHUB_TOKEN]',
  },
  {
    category: 'GOOGLE_KEY',
    regex: /\bAIza[0-9A-Za-z_-]{30,}\b/g,
    replace: () => '[REDACTED:GOOGLE_KEY]',
  },
  {
    category: 'SLACK_TOKEN',
    regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
    replace: () => '[REDACTED:SLACK_TOKEN]',
  },
  {
    category: 'AWS_KEY',
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replace: () => '[REDACTED:AWS_KEY]',
  },
  {
    category: 'JWT',
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replace: () => '[REDACTED:JWT]',
  },
  {
    category: 'URL_CREDENTIALS',
    regex: /(https?:\/\/)([^:@\s/]+):([^@\s/]+)@/g,
    replace: (_m, proto) => `${proto}[REDACTED:URL_CREDENTIALS]@`,
  },
  {
    category: 'BEARER_TOKEN',
    regex: /(\b(?:Bearer|Basic)\s+)(?!\[REDACTED:)([A-Za-z0-9._~+/=-]{12,})/gi,
    replace: (_m, prefix) => `${prefix}[REDACTED:AUTH_TOKEN]`,
  },
  {
    category: 'ENV_SECRET',
    regex:
      /(\b(?:[A-Z0-9_]*?(?:API_KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|ACCESS_KEY|AUTH_KEY|CLIENT_SECRET)|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password)["']?\s*[:=]\s*["']?)(?!\[REDACTED:)([^\s"',;}\]]{6,})/gi,
    replace: (_m, prefix) => `${prefix}[REDACTED:SECRET]`,
  },
];

const SENSITIVE_KEY_RE =
  /(?:api[_-]?key|secret|token|password|passwd|authorization|cookie|private[_-]?key|credential)/i;

function escapeRegexLiteral(literalText: string): string {
  return literalText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function redactTextWithTracker(
  input: string,
  options: RedactOptions | undefined,
  tracker: RedactionSummary,
): string {
  if (!input) return input;
  let output = input;

  const bump = (category: string): void => {
    tracker.totalRedactions += 1;
    tracker.categories[category] = (tracker.categories[category] ?? 0) + 1;
  };

  // Replace home directory paths with `~`
  const home = (options?.homeDir ?? homedir()).replace(/\/+$/, '');
  if (home && home.length > 1) {
    const homeRe = new RegExp(escapeRegexLiteral(home), 'g');
    output = output.replace(homeRe, () => {
      bump('HOME_PATH');
      return '~';
    });
  }

  // Replace explicit caller-provided secret values
  for (const rawSecret of options?.extraRedactValues ?? []) {
    const trimmed = rawSecret.trim();
    if (trimmed.length < 4) continue;
    const secretRe = new RegExp(escapeRegexLiteral(trimmed), 'g');
    output = output.replace(secretRe, () => {
      bump('CUSTOM_SECRET');
      return '[REDACTED:SECRET]';
    });
  }

  // Apply pattern-based secret redactors
  for (const rule of REDACTION_RULES) {
    output = output.replace(rule.regex, (...args: unknown[]) => {
      const strArgs = args.filter((a): a is string => typeof a === 'string');
      bump(rule.category);
      return rule.replace(...strArgs);
    });
  }

  return output;
}

/**
 * Redacts API keys, OAuth/Bearer tokens, JWTs, PEM keys, env secrets, URL credentials,
 * and replaces `homedir()` paths with `~`.
 */
export function redactSensitiveText(input: string, options?: RedactOptions): string {
  const tracker: RedactionSummary = { totalRedactions: 0, categories: {} };
  return redactTextWithTracker(input, options, tracker);
}

function sanitizeRecursive(
  value: unknown,
  options: RedactOptions | undefined,
  tracker: RedactionSummary,
  parentKey?: string,
): unknown {
  if (typeof value === 'string') {
    if (parentKey && SENSITIVE_KEY_RE.test(parentKey) && value.trim().length > 0 && !value.startsWith('[REDACTED:')) {
      tracker.totalRedactions += 1;
      tracker.categories.SENSITIVE_FIELD = (tracker.categories.SENSITIVE_FIELD ?? 0) + 1;
      return '[REDACTED:FIELD]';
    }
    return redactTextWithTracker(value, options, tracker);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeRecursive(item, options, tracker));
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      out[k] = sanitizeRecursive(v, options, tracker, k);
    }
    return out;
  }
  return value;
}

function computeTimelineStats(detail: OrchRunDetail): TraceTimelineStats {
  const timestamps: number[] = [detail.run.createdAt, detail.run.updatedAt];
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCachedTokens = 0;
  let hookCount = 0;

  for (const task of detail.tasks) {
    timestamps.push(task.createdAt, task.updatedAt);
  }
  for (const dispatch of detail.dispatches) {
    timestamps.push(dispatch.createdAt, dispatch.updatedAt);
    if (dispatch.telemetry) {
      totalInputTokens += dispatch.telemetry.inputTokens;
      totalOutputTokens += dispatch.telemetry.outputTokens;
      totalCachedTokens += dispatch.telemetry.cachedTokens;
      hookCount += dispatch.telemetry.hooks.length;
      for (const hook of dispatch.telemetry.hooks) {
        timestamps.push(hook.ranAt, hook.ranAt + hook.durationMs);
      }
    }
  }
  for (const cp of detail.checkpoints) {
    timestamps.push(cp.createdAt);
  }
  for (const msg of detail.messages) {
    timestamps.push(msg.createdAt);
  }

  const minTs = Math.min(...timestamps);
  const maxTs = Math.max(...timestamps);
  return {
    totalDurationMs: Math.max(0, maxTs - minTs),
    totalInputTokens,
    totalOutputTokens,
    totalCachedTokens,
    hookCount,
    checkpointCount: detail.checkpoints.length,
    gateCount: detail.gates.length,
    messageCount: detail.messages.length,
  };
}

/**
 * Exports a shareable, sanitized `.brain-trace.json` payload with all API keys,
 * bearer tokens, env secrets, and absolute home directory paths redacted.
 */
export function exportSanitizedRunTrace(
  detail: OrchRunDetail,
  options?: RedactOptions & { exportedAt?: number },
): SanitizedBrainTrace {
  const tracker: RedactionSummary = { totalRedactions: 0, categories: {} };
  const stats = computeTimelineStats(detail);

  const sanitized = sanitizeRecursive(
    {
      run: detail.run,
      tasks: detail.tasks,
      dispatches: detail.dispatches,
      messages: detail.messages,
      gates: detail.gates,
      checkpoints: detail.checkpoints,
      convergence: detail.convergence,
    },
    options,
    tracker,
  ) as Pick<
    OrchRunDetail,
    'run' | 'tasks' | 'dispatches' | 'messages' | 'gates' | 'checkpoints' | 'convergence'
  >;

  return {
    schemaVersion: BRAIN_TRACE_SCHEMA_VERSION,
    exportedAt: options?.exportedAt ?? Date.now(),
    redactionSummary: tracker,
    timelineStats: stats,
    ...sanitized,
  };
}

export function serializeSanitizedRunTrace(
  detail: OrchRunDetail,
  options?: RedactOptions & { exportedAt?: number },
): string {
  return `${JSON.stringify(exportSanitizedRunTrace(detail, options), null, 2)}\n`;
}

const traceEnvelopeSchema = object({
  schemaVersion: literal(1),
  exportedAt: number(),
  redactionSummary: object({
    totalRedactions: number().int().min(0),
    categories: object({}).catchall(number().int().min(0)),
  }),
  timelineStats: object({
    totalDurationMs: number().min(0),
    totalInputTokens: number().min(0),
    totalOutputTokens: number().min(0),
    totalCachedTokens: number().min(0),
    hookCount: number().int().min(0),
    checkpointCount: number().int().min(0),
    gateCount: number().int().min(0),
    messageCount: number().int().min(0),
  }),
  run: object({
    id: string().min(1),
    objective: string(),
    repoPath: union([string(), literal(null)]),
    status: union([
      literal('active'),
      literal('completed'),
      literal('failed'),
      literal('cancelled'),
    ]),
    createdAt: number(),
    updatedAt: number(),
  }),
  tasks: array(object({ id: string().min(1) }).catchall(union([string(), number(), boolean(), array(string()), literal(null)]))),
  dispatches: array(object({ id: string().min(1) }).catchall(unknownType())),
  messages: array(object({ id: string().min(1) }).catchall(unknownType())),
  gates: array(object({ id: string().min(1) }).catchall(unknownType())),
  checkpoints: array(object({ id: string().min(1) }).catchall(unknownType())),
  convergence: union([
    literal('empty'),
    literal('all-done'),
    literal('stuck'),
    literal('active'),
  ]),
});

/** Validates a parsed `.brain-trace.json` string cleanly. */
export function parseSanitizedRunTrace(raw: string): SanitizedBrainTrace {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid .brain-trace.json: ${err instanceof Error ? err.message : String(err)}`, {
      cause: err,
    });
  }
  const result = traceEnvelopeSchema.safeParse(parsedJson);
  if (!result.success) {
    const first = result.error.issues[0];
    throw new Error(
      `Invalid .brain-trace.json schema: ${first ? `${first.path.join('.')}: ${first.message}` : 'malformed envelope'}`,
    );
  }
  return result.data as unknown as SanitizedBrainTrace;
}
