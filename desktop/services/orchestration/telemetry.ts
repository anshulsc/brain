import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { CliAgentId } from '../../../shared/ipc/cli.js';
import type { OrchMessage, OrchVerificationState } from '../../../shared/ipc/orchestration.js';

const INSTRUCTION_CANDIDATES: readonly string[] = [
  'AGENTS.md',
  'CLAUDE.md',
  '.github/copilot-instructions.md',
  'brain.yaml',
  'brain.yml',
  '.brain/workspace.json',
  '.brain/verify.json',
  '.brain/hooks.json',
  '.mcp.json',
];

/** Detects active instruction, recipe, verification, hook, and MCP config files in a workspace. */
export function detectWorkspaceInstructionFiles(
  cwd: string,
  repoRoot?: string | null,
): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const roots = [
    resolve(cwd),
    ...(repoRoot && resolve(repoRoot) !== resolve(cwd) ? [resolve(repoRoot)] : []),
  ];
  for (const root of roots) {
    for (const rel of INSTRUCTION_CANDIDATES) {
      if (seen.has(rel)) continue;
      if (existsSync(join(root, rel))) {
        seen.add(rel);
        found.push(rel);
      }
    }
  }
  return found;
}

/** Estimates nominal context window tokens for a CLI agent + optional model ID. */
export function estimateContextLimitTokens(agentId: CliAgentId, model?: string | null): number {
  const m = (model ?? '').toLowerCase();
  if (m.includes('gemini')) return 1_000_000;
  if (m.includes('kimi')) return 256_000;
  if (m.includes('gpt-5') || m.includes('codex')) return 400_000;
  if (m.includes('o3') || m.includes('claude')) return 200_000;
  switch (agentId) {
    case 'gemini':
      return 1_000_000;
    case 'kimi':
      return 256_000;
    case 'codex':
      return 400_000;
    default:
      return 200_000;
  }
}

/**
 * Compiles a structured, bounded handoff brief for context compaction or cross-agent handoff
 * (e.g., continuing a near-limit Claude thread cleanly on Kimi, Codex, or a fresh Claude session).
 */
export function buildCompactedHandoffBrief(params: {
  objective: string;
  originalSpec: string;
  sourceAgent: CliAgentId;
  messages: readonly OrchMessage[];
  lastSummary: string | null;
  diffSummary: string;
  verification: OrchVerificationState | null;
  note?: string;
}): string {
  const userFollowUps = params.messages
    .filter((m) => m.kind === 'steer')
    .map((m, i) => `${String(i + 1)}. ${m.body.trim().slice(0, 320)}`)
    .slice(-6);

  const latestReply =
    params.messages.findLast((m) => m.kind === 'worker_done')?.body.trim() ||
    params.lastSummary?.trim() ||
    '';

  const sections: string[] = [
    '# Compacted Session Handoff',
    `Handed off from \`${params.sourceAgent}\` with fresh context window.`,
    '',
    '## Original Goal',
    params.objective.trim(),
    '',
    '### Initial Specification',
    params.originalSpec.trim().slice(0, 1_800),
  ];

  if (userFollowUps.length > 0) {
    sections.push('', '## User Follow-Ups So Far', ...userFollowUps);
  }

  if (latestReply) {
    sections.push('', '## Latest Agent Progress & Findings', latestReply.slice(0, 3_200));
  }

  if (params.diffSummary.trim()) {
    sections.push('', '## Current Workspace Changes', '```text', params.diffSummary.trim().slice(0, 2_000), '```');
  }

  if (params.verification && params.verification.checks.length > 0) {
    const checkLines = params.verification.checks.map(
      (c) => `- [${c.passed ? 'PASS' : 'FAIL'}] ${c.name} (\`${c.command}\`)`,
    );
    sections.push('', `## Latest Verification (${params.verification.status})`, ...checkLines);
  }

  if (params.note?.trim()) {
    sections.push('', '## Next Instructions From Owner', params.note.trim());
  } else {
    sections.push(
      '',
      '## Next Instructions',
      'Inspect the current workspace state, continue smoothly from the progress above without repeating completed work, verify changes, and report concisely in Markdown.',
    );
  }

  return sections.join('\n');
}
