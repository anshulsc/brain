import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { array, boolean, enum as zEnum, number, object, string } from 'zod';
import { CLI_AGENT_IDS } from '../../../shared/ipc/cli.js';
import type {
  OrchAutomation,
  OrchAutomationInput,
  OrchCreateRunInput,
  OrchRunDetail,
} from '../../../shared/ipc/orchestration.js';

const CRON_ALIASES: Record<string, string> = {
  '@hourly': '0 * * * *',
  '@daily': '0 9 * * *',
  '@weekdays': '30 8 * * 1-5',
  '@weekly': '0 9 * * 1',
};

export interface ParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
}

function parseField(raw: string, min: number, max: number): Set<number> {
  const out = new Set<number>();
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) throw new Error(`Empty cron segment in "${raw}"`);
    const [rangePart, stepRaw] = trimmed.split('/');
    const step = stepRaw !== undefined ? Number(stepRaw) : 1;
    if (!Number.isInteger(step) || step < 1 || step > max - min + 1) {
      throw new Error(`Invalid cron step "${trimmed}"`);
    }
    if (rangePart === '*') {
      for (let v = min; v <= max; v += step) out.add(v);
      continue;
    }
    const [startRaw, endRaw] = (rangePart ?? '').split('-');
    const start = Number(startRaw);
    const end = endRaw !== undefined ? Number(endRaw) : stepRaw !== undefined ? max : start;
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < min ||
      end > max ||
      start > end
    ) {
      throw new Error(`Invalid cron range "${trimmed}" (expected ${String(min)}-${String(max)})`);
    }
    for (let v = start; v <= end; v += step) out.add(v);
  }
  if (out.size === 0) throw new Error(`Cron field "${raw}" matched no values.`);
  return out;
}

export function parseCronExpression(expr: string): ParsedCron {
  const trimmed = expr.trim();
  const normalized = CRON_ALIASES[trimmed.toLowerCase()] ?? trimmed;
  const parts = normalized.split(/\s+/);
  if (parts.length !== 5) {
    throw new Error('Cron expression must have 5 fields (min hour dom month dow) or an alias (@hourly, @daily, @weekdays, @weekly).');
  }
  const [m, h, dom, mon, dow] = parts as [string, string, string, string, string];
  const rawDow = parseField(dow, 0, 7);
  if (rawDow.has(7)) {
    rawDow.delete(7);
    rawDow.add(0);
  }
  return {
    minutes: parseField(m, 0, 59),
    hours: parseField(h, 0, 23),
    daysOfMonth: parseField(dom, 1, 31),
    months: parseField(mon, 1, 12),
    daysOfWeek: rawDow,
  };
}

export function matchesCronDate(parsed: ParsedCron, date: Date): boolean {
  return (
    parsed.minutes.has(date.getMinutes()) &&
    parsed.hours.has(date.getHours()) &&
    parsed.daysOfMonth.has(date.getDate()) &&
    parsed.months.has(date.getMonth() + 1) &&
    parsed.daysOfWeek.has(date.getDay())
  );
}

/** Computes the next matching local minute timestamp within the upcoming 366 days. */
export function computeNextCronRun(expr: string, fromMs = Date.now()): number | null {
  let parsed: ParsedCron;
  try {
    parsed = parseCronExpression(expr);
  } catch {
    return null;
  }
  const cursor = new Date(fromMs);
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);
  // Scan up to 366 days minute-by-minute with day-skip fast paths.
  const limit = fromMs + 366 * 24 * 60 * 60_000;
  while (cursor.getTime() <= limit) {
    if (!parsed.months.has(cursor.getMonth() + 1)) {
      cursor.setMonth(cursor.getMonth() + 1, 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }
    if (!parsed.daysOfMonth.has(cursor.getDate()) || !parsed.daysOfWeek.has(cursor.getDay())) {
      cursor.setDate(cursor.getDate() + 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }
    if (!parsed.hours.has(cursor.getHours())) {
      cursor.setHours(cursor.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (parsed.minutes.has(cursor.getMinutes())) {
      return cursor.getTime();
    }
    cursor.setMinutes(cursor.getMinutes() + 1);
  }
  return null;
}

export function slugifyBotName(name: string): string {
  const clean = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return clean || 'bot';
}

const storedAutomationSchema = object({
  id: string().min(1),
  name: string().min(1).max(120),
  cron: string().min(1).max(80),
  enabled: boolean(),
  workspacePath: string().nullable(),
  agentId: zEnum(CLI_AGENT_IDS),
  model: string().nullable(),
  permissionMode: zEnum(['read-only', 'ask', 'workspace-write', 'full-access']),
  prompt: string().min(1).max(8_000),
  botSlug: string().min(1),
  soulPath: string().min(1),
  memoryPath: string().min(1),
  lastRunAt: number().nullable(),
  lastRunId: string().nullable(),
  lastStatus: zEnum(['idle', 'running', 'succeeded', 'failed']),
  reviewedAt: number().nullable().default(null),
  createdAt: number(),
  updatedAt: number(),
});

const storedListSchema = array(storedAutomationSchema);

function ensureBotMarkdownFiles(
  botDir: string,
  name: string,
  prompt: string,
  soulOverride?: string,
): { soulPath: string; memoryPath: string } {
  mkdirSync(botDir, { recursive: true });
  const soulPath = join(botDir, 'SOUL.md');
  const memoryPath = join(botDir, 'MEMORY.md');

  if (soulOverride !== undefined) {
    writeFileSync(soulPath, soulOverride, 'utf8');
  } else if (!existsSync(soulPath)) {
    writeFileSync(
      soulPath,
      [
        `# ${name} — SOUL`,
        '',
        '## Mission',
        prompt.trim(),
        '',
        '## Operating Guardrails',
        '- Be concise, verify claims against workspace files, and never perform destructive actions without opening a decision gate.',
        '- End each run with a crisp bullet summary suitable for appending to `MEMORY.md`.',
        '',
      ].join('\n'),
      'utf8',
    );
  }

  if (!existsSync(memoryPath)) {
    writeFileSync(
      memoryPath,
      [`# ${name} — MEMORY`, '', '_Rolling observations & heuristics updated across scheduled runs._', ''].join('\n'),
      'utf8',
    );
  }

  return { soulPath, memoryPath };
}

const MAX_BOT_MEMORY_BYTES = 32 * 1024;

function trimMemoryOnLineBoundary(content: string, maxBytes = MAX_BOT_MEMORY_BYTES): string {
  const raw = Buffer.from(content, 'utf8');
  if (raw.length <= maxBytes) return content;
  let offset = raw.length - maxBytes;
  // Advance past UTF-8 continuation bytes (0b10xxxxxx) before looking for a newline boundary.
  while (offset < raw.length && ((raw[offset] ?? 0) & 0xc0) === 0x80) {
    offset += 1;
  }
  const nl = raw.indexOf(0x0a /* '\n' */, offset);
  const start = nl !== -1 && nl + 1 < raw.length ? nl + 1 : offset;
  return raw.subarray(start).toString('utf8');
}

export function appendBotMemoryEntry(memoryPath: string, entry: { runId: string; status: string; note: string }): void {
  try {
    mkdirSync(dirname(memoryPath), { recursive: true });
    const existing = existsSync(memoryPath) ? readFileSync(memoryPath, 'utf8') : '# MEMORY\n\n';
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const line = `\n- **${stamp}** (\`${entry.runId}\`, ${entry.status}): ${entry.note.trim().slice(0, 400)}\n`;
    const next = trimMemoryOnLineBoundary(`${existing.trimEnd()}${line}`, MAX_BOT_MEMORY_BYTES);
    const tmp = `${memoryPath}.${String(process.pid)}.${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(tmp, next, 'utf8');
    renameSync(tmp, memoryPath);
  } catch {
    // Non-fatal memory append failure.
  }
}

export interface AutomationSchedulerOptions {
  storePath: string;
  defaultBotsRoot: string;
  launchRun: (input: OrchCreateRunInput) => Promise<OrchRunDetail> | OrchRunDetail;
  getRun?: (runId: string) => Promise<OrchRunDetail | null> | OrchRunDetail | null;
  claimRun?: (automationId: string, minuteKey: string) => boolean;
  onChanged?: () => void;
}

/**
 * Local cron scheduler + transparent Markdown bot (`SOUL.md` / `MEMORY.md`) engine.
 */
export class AutomationScheduler {
  private readonly storePath: string;
  private readonly defaultBotsRoot: string;
  private readonly launchRun: (input: OrchCreateRunInput) => Promise<OrchRunDetail> | OrchRunDetail;
  private readonly getRun: AutomationSchedulerOptions['getRun'];
  private readonly claimRun: AutomationSchedulerOptions['claimRun'];
  private readonly onChanged: (() => void) | undefined;
  private items: Omit<OrchAutomation, 'nextRunAt'>[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastTickMinuteKey = '';

  constructor(options: AutomationSchedulerOptions) {
    this.storePath = options.storePath;
    this.defaultBotsRoot = options.defaultBotsRoot;
    this.launchRun = options.launchRun;
    this.getRun = options.getRun;
    this.claimRun = options.claimRun;
    this.onChanged = options.onChanged;
    this.load();
  }

  private load(): void {
    if (!existsSync(this.storePath)) {
      this.items = [];
      return;
    }
    try {
      const raw = readFileSync(this.storePath, 'utf8');
      const parsed = storedListSchema.safeParse(JSON.parse(raw));
      this.items = parsed.success ? parsed.data : [];
    } catch {
      this.items = [];
    }
  }

  private persist(): void {
    mkdirSync(dirname(this.storePath), { recursive: true });
    const tmp = `${this.storePath}.${String(process.pid)}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.items, null, 2), 'utf8');
    renameSync(tmp, this.storePath);
    this.onChanged?.();
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick(new Date());
    }, 20_000);
    this.timer.unref();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  list(nowMs = Date.now()): OrchAutomation[] {
    return this.items.map((item) => ({
      ...item,
      nextRunAt: item.enabled ? computeNextCronRun(item.cron, nowMs) : null,
    }));
  }

  save(input: OrchAutomationInput): OrchAutomation {
    const name = input.name.trim();
    const prompt = input.prompt.trim();
    if (!name || name.length > 120) throw new Error('Automation name must be 1–120 characters.');
    if (!prompt || prompt.length > 8_000) throw new Error('Automation prompt must be 1–8,000 characters.');
    parseCronExpression(input.cron);

    const now = Date.now();
    const existingIdx = input.id ? this.items.findIndex((i) => i.id === input.id) : -1;
    const existing = existingIdx >= 0 ? this.items[existingIdx] : undefined;
    const botSlug = existing?.botSlug ?? slugifyBotName(name);
    const workspacePath = input.workspacePath?.trim() || null;
    const botBase = workspacePath
      ? join(workspacePath, '.brain', 'bots', botSlug)
      : join(this.defaultBotsRoot, botSlug);
    const { soulPath, memoryPath } = ensureBotMarkdownFiles(botBase, name, prompt, input.soulMarkdown);

    const record: Omit<OrchAutomation, 'nextRunAt'> = {
      id: existing?.id ?? `auto_${randomUUID().slice(0, 10)}`,
      name,
      cron: input.cron.trim(),
      enabled: input.enabled,
      workspacePath,
      agentId: input.agentId,
      model: input.model?.trim() || null,
      permissionMode: input.permissionMode ?? 'workspace-write',
      prompt,
      botSlug,
      soulPath,
      memoryPath,
      lastRunAt: existing?.lastRunAt ?? null,
      lastRunId: existing?.lastRunId ?? null,
      lastStatus: existing?.lastStatus ?? 'idle',
      reviewedAt: existing?.reviewedAt ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    if (existingIdx >= 0) {
      this.items[existingIdx] = record;
    } else {
      this.items.unshift(record);
    }
    this.persist();
    return {
      ...record,
      nextRunAt: record.enabled ? computeNextCronRun(record.cron, now) : null,
    };
  }

  delete(id: string): boolean {
    const before = this.items.length;
    this.items = this.items.filter((i) => i.id !== id);
    if (this.items.length === before) return false;
    this.persist();
    return true;
  }

  async runNow(id: string): Promise<OrchRunDetail | null> {
    const item = this.items.find((i) => i.id === id);
    if (!item) return null;
    const minuteKey = Math.floor(Date.now() / 60_000).toString();
    if (this.claimRun && !this.claimRun(id, minuteKey)) return null;

    const soul = existsSync(item.soulPath) ? readFileSync(item.soulPath, 'utf8').slice(0, 3_500) : '';
    const memory = existsSync(item.memoryPath) ? readFileSync(item.memoryPath, 'utf8').slice(-3_500) : '';
    const spec = [
      soul ? `## Bot Persona (SOUL.md)\n${soul}` : '',
      memory ? `## Prior Memory (MEMORY.md)\n${memory}` : '',
      `## Scheduled Task\n${item.prompt}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    item.lastRunAt = Date.now();
    item.lastStatus = 'running';
    item.updatedAt = Date.now();

    try {
      const detail = await this.launchRun({
        objective: `[Auto] ${item.name}`,
        ...(item.workspacePath ? { repoPath: item.workspacePath } : {}),
        tasks: [
          {
            title: item.name,
            spec,
            agentId: item.agentId,
            ...(item.model ? { model: item.model } : {}),
            permissionMode: item.permissionMode,
            worktreeMode: item.workspacePath ? 'current' : 'none',
          },
        ],
      });
      item.lastRunId = detail.run.id;
      item.lastStatus = detail.run.status === 'active' ? 'running' : detail.run.status === 'completed' ? 'succeeded' : 'failed';
      item.reviewedAt = null;
      item.updatedAt = Date.now();
      appendBotMemoryEntry(item.memoryPath, {
        runId: detail.run.id,
        status: 'dispatched',
        note: `Dispatched scheduled run "${item.name}" with ${item.agentId}.`,
      });
      this.persist();
      if (detail.run.status === 'active' && this.getRun) void this.trackSettlement(detail.run.id, item.id);
      else if (detail.run.status !== 'active') this.recordSettlement(detail, item.id);
      return detail;
    } catch (err) {
      item.lastStatus = 'failed';
      item.updatedAt = Date.now();
      appendBotMemoryEntry(item.memoryPath, {
        runId: 'error',
        status: 'failed',
        note: err instanceof Error ? err.message : String(err),
      });
      this.persist();
      throw err;
    }
  }

  private recordSettlement(detail: OrchRunDetail, automationId: string): void {
    const item = this.items.find((candidate) => candidate.id === automationId && candidate.lastRunId === detail.run.id);
    if (!item) return;
    item.lastStatus = detail.run.status === 'completed' ? 'succeeded' : 'failed';
    item.updatedAt = Date.now();
    const summary = detail.tasks.map((task) => task.summary?.trim()).filter(Boolean).join('\n');
    appendBotMemoryEntry(item.memoryPath, {
      runId: detail.run.id,
      status: item.lastStatus,
      note: summary || detail.messages.at(-1)?.body || `Run ${detail.run.status}.`,
    });
    this.persist();
  }

  private async trackSettlement(runId: string, automationId: string): Promise<void> {
    if (!this.getRun) return;
    for (let attempt = 0; attempt < 86_400; attempt += 1) {
      const detail = await this.getRun(runId);
      if (detail && detail.run.status !== 'active') {
        this.recordSettlement(detail, automationId);
        return;
      }
      await new Promise((resolve) => { setTimeout(resolve, 1_000); });
    }
  }

  markReviewed(id: string): boolean {
    const item = this.items.find((candidate) => candidate.id === id);
    if (!item || !item.lastRunId || item.lastStatus === 'running') return false;
    item.reviewedAt = Date.now();
    item.updatedAt = item.reviewedAt;
    this.persist();
    return true;
  }

  /** Evaluates due cron jobs for a given timestamp (fires at most once per minute). */
  async tick(now: Date): Promise<string[]> {
    const minuteKey = `${String(now.getFullYear())}-${String(now.getMonth() + 1)}-${String(now.getDate())} ${String(now.getHours())}:${String(now.getMinutes())}`;
    if (minuteKey === this.lastTickMinuteKey) return [];
    this.lastTickMinuteKey = minuteKey;

    const triggered: string[] = [];
    for (const item of this.items) {
      if (!item.enabled) continue;
      try {
        const parsed = parseCronExpression(item.cron);
        if (matchesCronDate(parsed, now)) {
          await this.runNow(item.id);
          triggered.push(item.id);
        }
      } catch {
        // Skip invalid cron or failed dispatch without crashing scheduler loop.
      }
    }
    return triggered;
  }
}
