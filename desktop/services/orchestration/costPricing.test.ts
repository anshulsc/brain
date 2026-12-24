import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  calculateCostUsd,
  crossedBudgetThreshold,
  estimateCostUsd,
  evaluateBudget,
  loadPricingOverrides,
  parsePricingOverridesJson,
  resolveModelPricing,
  rollUpCosts,
  utcDayKey,
  type CostLedgerEntry,
  type ModelPricing,
} from './costPricing.js';

const SONNET: ModelPricing = {
  inputPerMillionUsd: 3,
  cachedInputPerMillionUsd: 0.3,
  outputPerMillionUsd: 15,
};

describe('local token pricing', () => {
  it('prices cached input separately from uncached input and output', () => {
    const cost = calculateCostUsd(
      { inputTokens: 1_000_000, cachedTokens: 1_000_000, outputTokens: 1_000_000 },
      SONNET,
    );
    expect(cost).toBeCloseTo(18.3, 10);
  });

  it('uses exact and longest-prefix custom overrides before built-in pricing', () => {
    const overrides = parsePricingOverridesJson(JSON.stringify({
      models: {
        'claude-sonnet-*': {
          inputPerMillionUsd: 6,
          cachedInputPerMillionUsd: 0.6,
          outputPerMillionUsd: 30,
        },
        'claude-sonnet-4-5': {
          inputPerMillionUsd: 9,
          cachedInputPerMillionUsd: 0.9,
          outputPerMillionUsd: 45,
        },
      },
    }));
    expect(resolveModelPricing('claude-sonnet-4-5', 'claude', overrides)).toEqual({
      pricing: {
        inputPerMillionUsd: 9,
        cachedInputPerMillionUsd: 0.9,
        outputPerMillionUsd: 45,
      },
      source: 'override',
    });
    expect(resolveModelPricing('claude-sonnet-4-6', 'claude', overrides)?.pricing.inputPerMillionUsd).toBe(6);
    expect(estimateCostUsd({
      agentId: 'claude',
      model: 'claude-sonnet-4-5',
      usage: { inputTokens: 100_000, cachedTokens: 50_000, outputTokens: 10_000 },
      overrides,
    })?.estimatedCostUsd).toBeCloseTo(1.395, 10);
  });

  it('distinguishes unpriced models from zero-cost usage', () => {
    expect(estimateCostUsd({
      model: 'private-unknown-model',
      usage: { inputTokens: 100, cachedTokens: 0, outputTokens: 0 },
    })).toBeNull();
    expect(estimateCostUsd({
      agentId: 'kimi',
      model: 'private-unknown-model',
      usage: { inputTokens: 100, cachedTokens: 0, outputTokens: 0 },
    })?.pricingSource).toBe('agent-default');
  });

  it('rejects malformed and unsafe override values instead of silently repricing', () => {
    expect(() => parsePricingOverridesJson('{')).toThrow(/Invalid pricing JSON/);
    expect(() => parsePricingOverridesJson(JSON.stringify({
      models: {
        'bad/model': {
          inputPerMillionUsd: -1,
          cachedInputPerMillionUsd: 0,
          outputPerMillionUsd: 0,
        },
      },
    }))).toThrow(/Invalid pricing override/);
    expect(() => calculateCostUsd(
      { inputTokens: -1, cachedTokens: 0, outputTokens: 0 },
      SONNET,
    )).toThrow(/non-negative/);
  });

  it('loads overrides from an explicit file and treats only absence as no overrides', () => {
    const root = mkdtempSync(join(tmpdir(), 'brain-pricing-'));
    try {
      const path = join(root, 'pricing.json');
      expect(loadPricingOverrides(path)).toEqual({ models: {} });
      writeFileSync(path, JSON.stringify({
        models: {
          local: { inputPerMillionUsd: 0, cachedInputPerMillionUsd: 0, outputPerMillionUsd: 0 },
        },
      }));
      expect(resolveModelPricing('local', undefined, loadPricingOverrides(path))).toEqual({
        pricing: { inputPerMillionUsd: 0, cachedInputPerMillionUsd: 0, outputPerMillionUsd: 0 },
        source: 'override',
      });
      writeFileSync(path, 'not json');
      expect(() => loadPricingOverrides(path)).toThrow(/Failed to load pricing overrides/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('pure run budget thresholds', () => {
  it('warns at 80% and gates the next turn at exactly 100%', () => {
    expect(evaluateBudget(7.99, 10).status).toBe('ok');
    expect(evaluateBudget(8, 10)).toMatchObject({ status: 'warning', shouldWarn: true, shouldGateNextTurn: false });
    expect(evaluateBudget(10, 10)).toMatchObject({ status: 'gate', shouldWarn: true, shouldGateNextTurn: true });
    expect(evaluateBudget(12, 10).status).toBe('gate');
    expect(evaluateBudget(100, null)).toMatchObject({ status: 'ok', ratio: null });
  });

  it('emits each crossing once and prioritizes a gate over a warning', () => {
    expect(crossedBudgetThreshold(7, 8, 10)).toBe('warning');
    expect(crossedBudgetThreshold(8, 9, 10)).toBeNull();
    expect(crossedBudgetThreshold(7, 10, 10)).toBe('gate');
    expect(crossedBudgetThreshold(10, 11, 10)).toBeNull();
  });
});

describe('in-memory cost rollups', () => {
  const entries: CostLedgerEntry[] = [
    {
      runId: 'run-a', workspacePath: '/repo/a', occurredAt: Date.UTC(2026, 10, 27, 23), model: 'sonnet',
      inputTokens: 1000, cachedTokens: 200, outputTokens: 100, estimatedCostUsd: 0.01,
    },
    {
      runId: 'run-a', workspacePath: '/repo/a', occurredAt: Date.UTC(2026, 10, 28, 1), model: 'sonnet',
      inputTokens: 2000, cachedTokens: 300, outputTokens: 200, estimatedCostUsd: 0.02,
    },
    {
      runId: 'run-b', workspacePath: null, occurredAt: Date.UTC(2026, 10, 28, 2), model: null,
      inputTokens: 500, cachedTokens: 0, outputTokens: 50, estimatedCostUsd: null,
    },
  ];

  it('aggregates run, workspace, UTC day, model, and unpriced counts', () => {
    const rollups = rollUpCosts(entries);
    expect(rollups.total).toEqual({
      inputTokens: 3500,
      cachedTokens: 500,
      outputTokens: 350,
      estimatedCostUsd: 0.03,
      unpricedDispatches: 1,
    });
    expect(rollups.byRun['run-a']?.estimatedCostUsd).toBeCloseTo(0.03, 10);
    expect(rollups.byWorkspace['/repo/a']?.outputTokens).toBe(300);
    expect(rollups.byWorkspace['(no workspace)']?.unpricedDispatches).toBe(1);
    expect(Object.keys(rollups.byDay)).toEqual(['2026-11-27', '2026-11-28']);
    expect(rollups.byDay['2026-11-28']?.estimatedCostUsd).toBeCloseTo(0.02, 10);
    expect(rollups.byModel['(default model)']?.inputTokens).toBe(500);
  });

  it('supports an injected local-day boundary for database parity', () => {
    const rollups = rollUpCosts(entries, (timestamp) => `local-${utcDayKey(timestamp)}`);
    expect(Object.keys(rollups.byDay)).toEqual(['local-2026-11-27', 'local-2026-11-28']);
  });
});
