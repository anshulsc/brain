import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { number, object, record, string } from 'zod';
import type { CliAgentId } from '../../../shared/ipc/cli.js';

const MILLION = 1_000_000;
const MAX_PRICING_FILE_BYTES = 256_000;
const UNASSIGNED_WORKSPACE = '(no workspace)';

export interface TokenUsage {
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
}

export interface ModelPricing {
  inputPerMillionUsd: number;
  cachedInputPerMillionUsd: number;
  outputPerMillionUsd: number;
}

export interface PricingOverrides {
  models: Record<string, ModelPricing>;
}

export interface CostEstimate {
  estimatedCostUsd: number;
  pricing: ModelPricing;
  pricingSource: 'override' | 'built-in' | 'agent-default';
}

export interface CostLedgerEntry extends TokenUsage {
  runId: string;
  workspacePath: string | null;
  occurredAt: number;
  model: string | null;
  estimatedCostUsd: number | null;
}

export interface CostTotals extends TokenUsage {
  estimatedCostUsd: number;
  unpricedDispatches: number;
}

export interface CostRollups {
  total: CostTotals;
  byRun: Record<string, CostTotals>;
  byWorkspace: Record<string, CostTotals>;
  byDay: Record<string, CostTotals>;
  byModel: Record<string, CostTotals>;
}

export type BudgetStatus = 'ok' | 'warning' | 'gate';

export interface BudgetEvaluation {
  budgetUsd: number | null;
  spentUsd: number;
  ratio: number | null;
  status: BudgetStatus;
  shouldWarn: boolean;
  shouldGateNextTurn: boolean;
}

const pricingSchema = object({
  inputPerMillionUsd: number().min(0).max(MILLION),
  cachedInputPerMillionUsd: number().min(0).max(MILLION),
  outputPerMillionUsd: number().min(0).max(MILLION),
}).strict();

const pricingOverridesSchema = object({
  models: record(
    string().trim().min(1).max(120).regex(/^[A-Za-z0-9][\w.:/@-]*\*?$/),
    pricingSchema,
  ),
}).strict();

const BUILT_IN_MODEL_PRICING: ReadonlyArray<{
  match: RegExp;
  pricing: ModelPricing;
}> = [
  { match: /opus/i, pricing: { inputPerMillionUsd: 15, cachedInputPerMillionUsd: 1.5, outputPerMillionUsd: 75 } },
  { match: /sonnet/i, pricing: { inputPerMillionUsd: 3, cachedInputPerMillionUsd: 0.3, outputPerMillionUsd: 15 } },
  { match: /haiku/i, pricing: { inputPerMillionUsd: 0.8, cachedInputPerMillionUsd: 0.08, outputPerMillionUsd: 4 } },
  { match: /gpt-5|codex|o3/i, pricing: { inputPerMillionUsd: 2.5, cachedInputPerMillionUsd: 0.25, outputPerMillionUsd: 10 } },
  { match: /gemini.*pro/i, pricing: { inputPerMillionUsd: 1.25, cachedInputPerMillionUsd: 0.31, outputPerMillionUsd: 10 } },
  { match: /gemini.*flash/i, pricing: { inputPerMillionUsd: 0.15, cachedInputPerMillionUsd: 0.04, outputPerMillionUsd: 0.6 } },
  { match: /kimi/i, pricing: { inputPerMillionUsd: 0.6, cachedInputPerMillionUsd: 0.15, outputPerMillionUsd: 2.5 } },
];

const AGENT_DEFAULT_PRICING: Record<CliAgentId, ModelPricing> = {
  claude: { inputPerMillionUsd: 3, cachedInputPerMillionUsd: 0.3, outputPerMillionUsd: 15 },
  codex: { inputPerMillionUsd: 2.5, cachedInputPerMillionUsd: 0.25, outputPerMillionUsd: 10 },
  gemini: { inputPerMillionUsd: 1.25, cachedInputPerMillionUsd: 0.31, outputPerMillionUsd: 10 },
  antigravity: { inputPerMillionUsd: 1.25, cachedInputPerMillionUsd: 0.31, outputPerMillionUsd: 10 },
  kimi: { inputPerMillionUsd: 0.6, cachedInputPerMillionUsd: 0.15, outputPerMillionUsd: 2.5 },
  opencode: { inputPerMillionUsd: 1.5, cachedInputPerMillionUsd: 0.2, outputPerMillionUsd: 6 },
};

export const EMPTY_PRICING_OVERRIDES: PricingOverrides = { models: {} };

function assertNonNegativeFinite(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a non-negative finite number.`);
  }
}

function assertUsage(usage: TokenUsage): void {
  assertNonNegativeFinite(usage.inputTokens, 'inputTokens');
  assertNonNegativeFinite(usage.cachedTokens, 'cachedTokens');
  assertNonNegativeFinite(usage.outputTokens, 'outputTokens');
}

export function parsePricingOverridesJson(raw: string): PricingOverrides {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid pricing JSON: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
  const parsed = pricingOverridesSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      `Invalid pricing override: ${issue ? `${issue.path.join('.')}: ${issue.message}` : 'validation failed'}`,
    );
  }
  if (Object.keys(parsed.data.models).length > 256) {
    throw new Error('Invalid pricing override: at most 256 models are supported.');
  }
  return parsed.data;
}

export function defaultPricingPath(): string {
  return join(homedir(), '.brain', 'pricing.json');
}

export function loadPricingOverrides(path = defaultPricingPath()): PricingOverrides {
  if (!existsSync(path)) return { models: {} };
  const raw = readFileSync(path, 'utf8');
  if (Buffer.byteLength(raw, 'utf8') > MAX_PRICING_FILE_BYTES) {
    throw new Error(`Pricing overrides exceed 256 KB: ${path}`);
  }
  try {
    return parsePricingOverridesJson(raw);
  } catch (error) {
    throw new Error(`Failed to load pricing overrides at ${path}: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
}

function findOverride(model: string, overrides: PricingOverrides): ModelPricing | undefined {
  const exact = overrides.models[model];
  if (exact) return exact;
  let match: { prefixLength: number; pricing: ModelPricing } | undefined;
  for (const [pattern, pricing] of Object.entries(overrides.models)) {
    if (!pattern.endsWith('*')) continue;
    const prefix = pattern.slice(0, -1);
    if (!model.startsWith(prefix)) continue;
    if (!match || prefix.length > match.prefixLength) {
      match = { prefixLength: prefix.length, pricing };
    }
  }
  return match?.pricing;
}

export function resolveModelPricing(
  model: string | null | undefined,
  agentId?: CliAgentId,
  overrides: PricingOverrides = EMPTY_PRICING_OVERRIDES,
): { pricing: ModelPricing; source: CostEstimate['pricingSource'] } | null {
  const normalized = model?.trim() ?? '';
  if (normalized) {
    const custom = findOverride(normalized, overrides);
    if (custom) return { pricing: custom, source: 'override' };
    const builtIn = BUILT_IN_MODEL_PRICING.find((entry) => entry.match.test(normalized));
    if (builtIn) return { pricing: builtIn.pricing, source: 'built-in' };
  }
  return agentId ? { pricing: AGENT_DEFAULT_PRICING[agentId], source: 'agent-default' } : null;
}

export function calculateCostUsd(usage: TokenUsage, pricing: ModelPricing): number {
  assertUsage(usage);
  return (
    usage.inputTokens * pricing.inputPerMillionUsd +
    usage.cachedTokens * pricing.cachedInputPerMillionUsd +
    usage.outputTokens * pricing.outputPerMillionUsd
  ) / MILLION;
}

export function estimateCostUsd(options: {
  agentId?: CliAgentId;
  model?: string | null;
  usage: TokenUsage;
  overrides?: PricingOverrides;
}): CostEstimate | null {
  const resolved = resolveModelPricing(options.model, options.agentId, options.overrides);
  if (!resolved) return null;
  return {
    estimatedCostUsd: calculateCostUsd(options.usage, resolved.pricing),
    pricing: resolved.pricing,
    pricingSource: resolved.source,
  };
}

export function evaluateBudget(spentUsd: number, budgetUsd?: number | null): BudgetEvaluation {
  assertNonNegativeFinite(spentUsd, 'spentUsd');
  if (budgetUsd === undefined || budgetUsd === null) {
    return {
      budgetUsd: null,
      spentUsd,
      ratio: null,
      status: 'ok',
      shouldWarn: false,
      shouldGateNextTurn: false,
    };
  }
  if (!Number.isFinite(budgetUsd) || budgetUsd <= 0) {
    throw new Error('budgetUsd must be a positive finite number or null.');
  }
  const ratio = spentUsd / budgetUsd;
  const status: BudgetStatus = ratio >= 1 ? 'gate' : ratio >= 0.8 ? 'warning' : 'ok';
  return {
    budgetUsd,
    spentUsd,
    ratio,
    status,
    shouldWarn: status !== 'ok',
    shouldGateNextTurn: status === 'gate',
  };
}

export function crossedBudgetThreshold(
  previousSpentUsd: number,
  currentSpentUsd: number,
  budgetUsd?: number | null,
): 'warning' | 'gate' | null {
  assertNonNegativeFinite(previousSpentUsd, 'previousSpentUsd');
  assertNonNegativeFinite(currentSpentUsd, 'currentSpentUsd');
  if (currentSpentUsd < previousSpentUsd) {
    throw new Error('currentSpentUsd cannot be lower than previousSpentUsd.');
  }
  const before = evaluateBudget(previousSpentUsd, budgetUsd);
  const after = evaluateBudget(currentSpentUsd, budgetUsd);
  if (!before.shouldGateNextTurn && after.shouldGateNextTurn) return 'gate';
  if (!before.shouldWarn && after.shouldWarn) return 'warning';
  return null;
}

function emptyTotals(): CostTotals {
  return {
    inputTokens: 0,
    cachedTokens: 0,
    outputTokens: 0,
    estimatedCostUsd: 0,
    unpricedDispatches: 0,
  };
}

function addEntry(totals: CostTotals, entry: CostLedgerEntry): void {
  totals.inputTokens += entry.inputTokens;
  totals.cachedTokens += entry.cachedTokens;
  totals.outputTokens += entry.outputTokens;
  if (entry.estimatedCostUsd === null) totals.unpricedDispatches += 1;
  else totals.estimatedCostUsd += entry.estimatedCostUsd;
}

function addToGroup(
  groups: Record<string, CostTotals>,
  key: string,
  entry: CostLedgerEntry,
): void {
  const totals = Object.hasOwn(groups, key) ? groups[key] : undefined;
  const next = totals ?? emptyTotals();
  addEntry(next, entry);
  groups[key] = next;
}

export function utcDayKey(timestamp: number): string {
  if (!Number.isFinite(timestamp)) throw new Error('occurredAt must be finite.');
  return new Date(timestamp).toISOString().slice(0, 10);
}

export function rollUpCosts(
  entries: readonly CostLedgerEntry[],
  toDayKey: (timestamp: number) => string = utcDayKey,
): CostRollups {
  const rollups: CostRollups = {
    total: emptyTotals(),
    byRun: Object.create(null) as Record<string, CostTotals>,
    byWorkspace: Object.create(null) as Record<string, CostTotals>,
    byDay: Object.create(null) as Record<string, CostTotals>,
    byModel: Object.create(null) as Record<string, CostTotals>,
  };
  for (const entry of entries) {
    assertUsage(entry);
    assertNonNegativeFinite(entry.estimatedCostUsd ?? 0, 'estimatedCostUsd');
    addEntry(rollups.total, entry);
    addToGroup(rollups.byRun, entry.runId, entry);
    addToGroup(rollups.byWorkspace, entry.workspacePath ?? UNASSIGNED_WORKSPACE, entry);
    addToGroup(rollups.byDay, toDayKey(entry.occurredAt), entry);
    addToGroup(rollups.byModel, entry.model ?? '(default model)', entry);
  }
  return rollups;
}
