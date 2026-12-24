import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { OrchestrationDb } from '../orchestration/db.js';
import { buildSafeFtsQuery, SessionVault } from './sessionVault.js';

describe('Universal AI Session Vault (SQLite FTS5)', () => {
  it('sanitizes FTS5 queries safely without syntax errors on paths and punctuation', () => {
    expect(buildSafeFtsQuery('src/features/agents.tsx "fix-bug"')).toBe(
      '"src/features/agents.tsx"* AND "fix-bug"*',
    );
    expect(buildSafeFtsQuery('   ')).toBeNull();
  });

  it('indexes both Brain runs and external Claude/Gemini transcripts into FTS5 search', () => {
    const fakeHome = mkdtempSync(join(tmpdir(), 'brain-vault-home-'));
    const orchDb = new OrchestrationDb(':memory:');
    const vault = new SessionVault(':memory:');
    try {
      // Seed 1 Brain orchestration run
      const run = orchDb.createRun({
        objective: 'Fix OAuth token refresh race condition',
        repoPath: '/Users/dev/brain',
        tasks: [
          {
            title: 'Patch OAuth mutex',
            spec: 'Add singleflight lock around token refresh',
            agentId: 'kimi',
          },
        ],
      });

      // Seed 1 external Claude Code JSONL transcript
      const claudeDir = join(fakeHome, '.claude', 'projects', 'demo-app');
      mkdirSync(claudeDir, { recursive: true });
      writeFileSync(
        join(claudeDir, 'sess_claude_42.jsonl'),
        [
          JSON.stringify({
            type: 'user',
            cwd: '/Users/dev/demo-app',
            gitBranch: 'feat/seatbelt',
            message: { content: 'Implement macOS seatbelt sandboxing for workers' },
          }),
          JSON.stringify({
            type: 'assistant',
            message: { content: [{ type: 'text', text: 'Added sandbox-exec profile builder.' }] },
          }),
        ].join('\n'),
        'utf8',
      );

      // Seed 1 external Gemini CLI JSON chat
      const geminiDir = join(fakeHome, '.gemini', 'tmp', 'proj1', 'chats');
      mkdirSync(geminiDir, { recursive: true });
      writeFileSync(
        join(geminiDir, 'chat_99.json'),
        JSON.stringify({
          cwd: '/Users/dev/ml-lab',
          messages: [
            { type: 'user', content: 'Optimize CUDA attention kernel throughput' },
            { type: 'model', content: 'Use fused FlashAttention tiling.' },
          ],
        }),
        'utf8',
      );

      const synced = vault.sync({ orchDb, homeDir: fakeHome });
      expect(synced.indexed).toBe(3);

      // Incremental re-sync skips unchanged files cleanly.
      const resynced = vault.sync({ orchDb, homeDir: fakeHome });
      expect(resynced.indexed).toBe(0);

      // Full-text query matches Brain run
      const oauthHits = vault.search({ query: 'singleflight OAuth' });
      expect(oauthHits).toHaveLength(1);
      expect(oauthHits[0]?.source).toBe('brain');
      expect(oauthHits[0]?.runId).toBe(run.run.id);
      const brainTranscript = vault.getEntry(`brain:${run.run.id}`, orchDb);
      expect(brainTranscript?.turns[0]).toEqual({
        role: 'user',
        text: 'Fix OAuth token refresh race condition',
      });
      expect(brainTranscript?.turns[1]?.text).toContain('Add singleflight lock');

      // Full-text query matches external Claude JSONL
      const sbHits = vault.search({ query: 'seatbelt sandbox' });
      expect(sbHits).toHaveLength(1);
      expect(sbHits[0]?.source).toBe('external');
      expect(sbHits[0]?.agentId).toBe('claude');
      expect(sbHits[0]?.branchName).toBe('feat/seatbelt');
      const claudeTranscript = vault.getEntry(sbHits[0]?.id ?? '');
      expect(claudeTranscript?.turns).toEqual([
        { role: 'user', text: 'Implement macOS seatbelt sandboxing for workers' },
        { role: 'assistant', text: 'Added sandbox-exec profile builder.' },
      ]);
      expect(claudeTranscript?.sessionId).toBe('sess_claude_42');
      expect(claudeTranscript?.sourcePath).toBe(join(claudeDir, 'sess_claude_42.jsonl'));

      // Agent-filtered search matches Gemini chat
      const gemHits = vault.search({ query: 'FlashAttention', agent: 'gemini' });
      expect(gemHits).toHaveLength(1);
      expect(gemHits[0]?.agentId).toBe('gemini');
      const geminiTranscript = vault.getEntry(gemHits[0]?.id ?? '');
      expect(geminiTranscript?.sessionId).toBe('chat_99');
      expect(geminiTranscript?.turns).toEqual([
        { role: 'user', text: 'Optimize CUDA attention kernel throughput' },
        { role: 'assistant', text: 'Use fused FlashAttention tiling.' },
      ]);
      expect(geminiTranscript?.workspacePath).toBe('/Users/dev/ml-lab');
    } finally {
      vault.close();
      orchDb.close();
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it('indexes OpenCode and Antigravity, filters by workspace, and returns full structured turns', () => {
    const fakeHome = mkdtempSync(join(tmpdir(), 'brain-vault-more-agents-'));
    const vault = new SessionVault(':memory:');
    try {
      const openCodeDir = join(fakeHome, '.local', 'share', 'opencode', 'storage', 'session');
      mkdirSync(openCodeDir, { recursive: true });
      writeFileSync(
        join(openCodeDir, 'session-info.json'),
        JSON.stringify({
          id: 'ses_opencode_1',
          cwd: '/repo/app',
          messages: [
            { role: 'user', content: [{ type: 'text', text: 'Fix the terminal renderer\nKeep ANSI colors.' }] },
            { role: 'assistant', content: [{ type: 'text', text: 'Updated the screen buffer.' }] },
          ],
        }),
        'utf8',
      );
      const antigravityDir = join(fakeHome, '.gemini', 'antigravity', 'conversations');
      mkdirSync(antigravityDir, { recursive: true });
      writeFileSync(
        join(antigravityDir, 'conv_1.json'),
        JSON.stringify({
          id: 'conv_antigravity_1',
          cwd: '/repo/notes',
          messages: [{ role: 'user', content: 'Draft the architecture review' }],
        }),
        'utf8',
      );

      expect(vault.sync({ homeDir: fakeHome }).indexed).toBe(2);
      const openCodeHits = vault.search({ query: '', agent: 'opencode', workspacePath: '/repo/app' });
      expect(openCodeHits).toHaveLength(1);
      expect(openCodeHits[0]?.sessionId).toBe('ses_opencode_1');
      expect(vault.search({ query: '', agent: 'opencode', workspacePath: '/repo/other' })).toHaveLength(0);
      expect(vault.search({ query: 'terminal', source: 'external' })).toHaveLength(1);

      const transcript = vault.getEntry(openCodeHits[0]?.id ?? '');
      expect(transcript?.turns).toEqual([
        { role: 'user', text: 'Fix the terminal renderer\nKeep ANSI colors.' },
        { role: 'assistant', text: 'Updated the screen buffer.' },
      ]);
      expect(transcript?.sourcePath).toBe(join(openCodeDir, 'session-info.json'));
      expect(vault.search({ query: 'architecture', agent: 'antigravity' })).toHaveLength(1);
    } finally {
      vault.close();
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it('marks long transcripts as truncated and rejects unknown entry IDs', () => {
    const fakeHome = mkdtempSync(join(tmpdir(), 'brain-vault-truncated-'));
    const vault = new SessionVault(':memory:');
    try {
      const claudeDir = join(fakeHome, '.claude', 'projects', 'demo');
      mkdirSync(claudeDir, { recursive: true });
      const filePath = join(claudeDir, 'long-session.jsonl');
      writeFileSync(
        filePath,
        `${JSON.stringify({ type: 'user', message: { content: 'Read this first' } })}\n${JSON.stringify({ type: 'assistant', message: { content: 'x'.repeat(270_000) } })}`,
        'utf8',
      );
      vault.sync({ homeDir: fakeHome });
      const entry = vault.search({ query: 'first' })[0];
      const transcript = vault.getEntry(entry?.id ?? '');
      expect(transcript?.truncated).toBe(true);
      expect(transcript?.turns).toEqual([{ role: 'user', text: 'Read this first' }]);
      expect(vault.getEntry('ext:missing')).toBeNull();
    } finally {
      vault.close();
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });
});


describe('incremental vault maintenance', () => {
  it('skips all unchanged run details and prunes deleted run rows and FTS documents', async () => {
    const fakeHome = mkdtempSync(join(tmpdir(), 'brain-vault-incremental-'));
    const orchDb = new OrchestrationDb(':memory:');
    const vault = new SessionVault(':memory:');
    const detailSpy = vi.spyOn(orchDb, 'getRunDetail');
    try {
      for (let index = 0; index < 50; index += 1) {
        orchDb.createRun({
          objective: `Vault target ${String(index)}`,
          tasks: [{ title: 'Index', spec: 'Persist once', agentId: 'kimi' }],
        });
      }
      detailSpy.mockClear();
      await vault.syncAsync({ orchDb, homeDir: fakeHome });
      const firstCallCount = detailSpy.mock.calls.length;
      expect(firstCallCount).toBe(50);
      await vault.syncAsync({ orchDb, homeDir: fakeHome });
      expect(detailSpy.mock.calls.length).toBe(firstCallCount);
      expect(vault.search({ query: 'Vault', limit: 50 })).toHaveLength(50);

      const deleted = orchDb.listRuns(1)[0];
      expect(deleted).toBeDefined();
      if (!deleted) throw new Error('Missing seeded run.');
      orchDb.deleteRun(deleted.id);
      const maintenance = await vault.syncAsync({ orchDb, homeDir: fakeHome });
      expect(maintenance.pruned).toBe(1);
      expect(vault.search({ query: 'Vault', limit: 50 })).toHaveLength(49);
      expect(vault.getEntry(`brain:${deleted.id}`, orchDb)).toBeNull();
    } finally {
      vault.close();
      orchDb.close();
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });
});
