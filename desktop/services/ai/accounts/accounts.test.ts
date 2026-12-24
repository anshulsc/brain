import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  AccountStore,
  buildCliSignInScript,
  estimateTokenCostUsd,
  extractRateLimitHeaders,
  extractResponseUsage,
  maskApiKey,
  parseQuotaCooldownMs,
  readCodexProfileIdentity,
  readGeminiProfileIdentity,
} from './accounts.js';
import {
  CLAUDE_CLI_ADAPTER,
  CODEX_CLI_ADAPTER,
  GEMINI_CLI_ADAPTER,
} from '../cli/adapters.js';

const testCrypto = {
  encrypt: (plain: string) => Promise.resolve(Buffer.from(`enc:${plain}`, 'utf8').toString('base64')),
  decrypt: (encoded: string) => {
    const raw = Buffer.from(encoded, 'base64').toString('utf8');
    return Promise.resolve(raw.replace(/^enc:/, ''));
  },
};

describe('AccountStore (multi-account Claude/Gemini, usage, rate limits, failover)', () => {
  it('migrates legacy ai-keys.json seamlessly and manages multiple accounts with 429 failover', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-accts-'));
    const fakeHome = mkdtempSync(join(tmpdir(), 'brain-home-'));
    let clock = Date.UTC(2026, 10, 26, 12, 0, 0);
    try {
      // Seed legacy single Gemini key + fake system CLI logins
      const legacyEncoded = await testCrypto.encrypt('AIzaSyLegacyPrimaryKey1234');
      writeFileSync(join(dir, 'ai-keys.json'), JSON.stringify({ gemini: legacyEncoded }), 'utf8');
      writeFileSync(
        join(fakeHome, '.claude.json'),
        JSON.stringify({ oauthAccount: { emailAddress: 'owner@claude.test' } }),
        'utf8',
      );
      mkdirSync(join(fakeHome, '.gemini'), { recursive: true });
      writeFileSync(
        join(fakeHome, '.gemini', 'google_accounts.json'),
        JSON.stringify({ active: 'owner@gmail.test' }),
        'utf8',
      );

      const store = new AccountStore({
        userDataDir: dir,
        ...testCrypto,
        now: () => clock,
        homeDir: fakeHome,
      });

      const initial = store.getSnapshot();
      expect(initial.accounts).toHaveLength(1);
      expect(initial.accounts[0]?.provider).toBe('gemini');
      expect(initial.accounts[0]?.active).toBe(true);
      expect(initial.systemCliLogins).toEqual({
        claude: 'owner@claude.test',
        gemini: 'owner@gmail.test',
        openai: null,
        antigravity: null,
      });

      // Add a second Gemini API key account + an isolated Claude CLI profile account.
      await store.saveAccount({
        provider: 'gemini',
        label: 'Work Gemini',
        apiKey: 'AIzaSyWorkBackupKey9876',
        dailyTokenLimit: 1_000_000,
        setActive: false,
      });
      await store.saveAccount({
        provider: 'anthropic',
        label: 'Claude Team CLI',
        kind: 'cli-profile',
        setActive: true,
      });

      const snap = store.getSnapshot();
      const primaryGemini = snap.accounts.find((a) => a.label === 'Default');
      const backupGemini = snap.accounts.find((a) => a.label === 'Work Gemini');
      const claudeProfile = snap.accounts.find((a) => a.label === 'Claude Team CLI');
      expect(primaryGemini?.active).toBe(true);
      expect(backupGemini?.keyHint).toBe(maskApiKey('AIzaSyWorkBackupKey9876'));
      expect(claudeProfile?.cliConfigDir).toContain('cli-accounts/anthropic/');

      // Verify CLI env injection for isolated Claude profile & Gemini API key.
      const claudeEnv = await store.resolveCliAccountEnv('claude');
      expect(claudeEnv.env.CLAUDE_CONFIG_DIR).toBe(claudeProfile?.cliConfigDir);
      const geminiEnv = await store.resolveCliAccountEnv('gemini');
      expect(geminiEnv.env.GEMINI_API_KEY).toBe('AIzaSyLegacyPrimaryKey1234');

      // Record usage on Work Gemini and verify daily cap percentage.
      if (backupGemini) {
        store.recordUsage({
          accountId: backupGemini.id,
          provider: 'gemini',
          model: 'gemini-3.5-flash',
          usage: { inputTokens: 200_000, outputTokens: 50_000, cachedTokens: 0 },
        });
      }
      const afterUsage = store.getSnapshot().accounts.find((a) => a.label === 'Work Gemini');
      expect(afterUsage?.usage.dailyPercent).toBe(25);
      expect(afterUsage?.usage.requestsToday).toBe(1);
      expect(afterUsage?.usage.tokens5h).toBe(250_000);

      // Simulate 429 cooldown on primary Gemini -> auto-failover picks Work Gemini!
      if (primaryGemini) {
        store.recordRateLimit(primaryGemini.id, 120_000, '429 RESOURCE_EXHAUSTED');
      }
      const resolved = await store.resolveApiKey('gemini');
      expect(resolved.label).toBe('Work Gemini');
      expect(resolved.failedOverFrom).toBe('Default');
      expect(resolved.apiKey).toBe('AIzaSyWorkBackupKey9876');

      // Advance clock past cooldown -> primary Gemini becomes healthy again.
      clock += 180_000;
      const recovered = await store.resolveApiKey('gemini');
      expect(recovered.label).toBe('Default');
      expect(recovered.failedOverFrom).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it('extracts provider usage tokens, live Anthropic/OpenAI rate-limit headers, cooldowns, and costs', () => {
    expect(
      extractResponseUsage('anthropic', {
        usage: { input_tokens: 1200, output_tokens: 400, cache_read_input_tokens: 300 },
      }),
    ).toEqual({ inputTokens: 1200, outputTokens: 400, cachedTokens: 300 });

    expect(
      extractResponseUsage('gemini', {
        usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 250, cachedContentTokenCount: 100 },
      }),
    ).toEqual({ inputTokens: 900, outputTokens: 250, cachedTokens: 100 });

    const now = Date.UTC(2026, 10, 26, 12, 0, 0);
    const claudeLimits = extractRateLimitHeaders(
      'anthropic',
      {
        'anthropic-ratelimit-requests-limit': '100',
        'anthropic-ratelimit-requests-remaining': '25',
        'anthropic-ratelimit-requests-reset': '2026-11-26T12:05:00Z',
        'anthropic-ratelimit-tokens-limit': '100000',
        'anthropic-ratelimit-tokens-remaining': '60000',
      },
      now,
    );
    expect(claudeLimits?.requests?.usedPercent).toBe(75);
    expect(claudeLimits?.tokens?.usedPercent).toBe(40);

    const openaiLimits = extractRateLimitHeaders(
      'openai',
      {
        'x-ratelimit-limit-requests': '500',
        'x-ratelimit-remaining-requests': '450',
        'x-ratelimit-reset-requests': '1m30s',
      },
      now,
    );
    expect(openaiLimits?.requests?.usedPercent).toBe(10);
    expect(openaiLimits?.requests?.resetsAt).toBe(now + 90_000);

    expect(parseQuotaCooldownMs('Quota reached. Resets in 2h 3m 10s.', undefined, now)).toBe(
      (2 * 3600 + 3 * 60 + 10) * 1000,
    );
    expect(parseQuotaCooldownMs('Rate limited', { 'retry-after': '45' }, now)).toBe(45_000);
    expect(estimateTokenCostUsd('anthropic', 'claude-sonnet-4-6', 100_000, 10_000, 0)).toBeCloseTo(0.45, 4);
  });

  it('supports OAuth / Google Auth (gauth) CLI accounts for Gemini, Claude, and OpenAI Codex with env isolation and usage parsing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-oauth-accts-'));
    const fakeHome = mkdtempSync(join(tmpdir(), 'brain-oauth-home-'));
    try {
      const makeJwt = (payload: Record<string, unknown>): string => {
        const hdr = Buffer.from(JSON.stringify({ alg: 'RS256' })).toString('base64url');
        const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
        return `${hdr}.${body}.sig`;
      };

      // Seed system ~/.codex/auth.json
      mkdirSync(join(fakeHome, '.codex'), { recursive: true });
      writeFileSync(
        join(fakeHome, '.codex', 'auth.json'),
        JSON.stringify({
          tokens: {
            id_token: makeJwt({
              email: 'sys@openai.test',
              'https://api.openai.com/auth': { chatgpt_plan_type: 'pro' },
            }),
          },
        }),
        'utf8',
      );

      const store = new AccountStore({
        userDataDir: dir,
        ...testCrypto,
        homeDir: fakeHome,
      });
      expect(store.getSnapshot().systemCliLogins.openai).toBe('sys@openai.test');

      // 1. Gemini Google Auth (gauth) isolated profile
      await store.saveAccount({
        provider: 'gemini',
        label: 'Personal Google',
        kind: 'cli-profile',
        setActive: true,
      });
      // 2. OpenAI Codex OAuth isolated profile
      await store.saveAccount({
        provider: 'openai',
        label: 'ChatGPT Plus',
        kind: 'cli-profile',
        setActive: true,
      });
      // 3. Claude OAuth isolated profile
      await store.saveAccount({
        provider: 'anthropic',
        label: 'Claude Max',
        kind: 'cli-profile',
        setActive: true,
      });

      const snap = store.getSnapshot();
      const gem = snap.accounts.find((a) => a.provider === 'gemini');
      const oai = snap.accounts.find((a) => a.provider === 'openai');
      const cld = snap.accounts.find((a) => a.provider === 'anthropic');
      expect(gem?.status).toBe('needs-login');
      expect(oai?.status).toBe('needs-login');
      expect(cld?.status).toBe('needs-login');

      // Verify Gemini oauth-personal settings pre-seeded!
      const gemSettings = JSON.parse(
        readFileSync(join(gem?.cliConfigDir ?? '', '.gemini', 'settings.json'), 'utf8'),
      ) as { security?: { auth?: { selectedType?: string } } };
      expect(gemSettings.security?.auth?.selectedType).toBe('oauth-personal');

      // Simulate browser Google Auth & Codex OAuth completion.
      writeFileSync(
        join(gem?.cliConfigDir ?? '', '.gemini', 'oauth_creds.json'),
        JSON.stringify({ id_token: makeJwt({ email: 'me@gmail.com' }), access_token: 'tok' }),
        'utf8',
      );
      writeFileSync(
        join(oai?.cliConfigDir ?? '', 'auth.json'),
        JSON.stringify({
          tokens: {
            id_token: makeJwt({
              email: 'me@openai.com',
              'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' },
            }),
          },
        }),
        'utf8',
      );
      writeFileSync(
        join(cld?.cliConfigDir ?? '', '.claude.json'),
        JSON.stringify({
          oauthAccount: { emailAddress: 'me@anthropic.com', organizationName: 'Example Lab' },
        }),
        'utf8',
      );

      expect(readGeminiProfileIdentity(gem?.cliConfigDir ?? '')).toEqual({
        email: 'me@gmail.com',
        planLabel: 'Google OAuth',
        signedIn: true,
      });
      expect(readCodexProfileIdentity(oai?.cliConfigDir ?? '')).toEqual({
        email: 'me@openai.com',
        planLabel: 'ChatGPT plus',
        signedIn: true,
      });

      const signedSnap = store.getSnapshot();
      expect(signedSnap.accounts.every((a) => a.signedIn && a.status === 'ready')).toBe(true);

      // Verify OAuth CLI env overrides strip conflicting API keys.
      const gemEnv = await store.resolveCliAccountEnv('gemini');
      expect(gemEnv.env.GEMINI_CLI_HOME).toBe(gem?.cliConfigDir);
      expect(gemEnv.unsetEnv).toEqual(['GEMINI_API_KEY', 'GOOGLE_API_KEY']);

      const oaiEnv = await store.resolveCliAccountEnv('codex');
      expect(oaiEnv.env.CODEX_HOME).toBe(oai?.cliConfigDir);
      expect(oaiEnv.unsetEnv).toEqual(['OPENAI_API_KEY']);

      const cldEnv = await store.resolveCliAccountEnv('claude');
      expect(cldEnv.env.CLAUDE_CONFIG_DIR).toBe(cld?.cliConfigDir);
      expect(cldEnv.unsetEnv).toEqual([
        'ANTHROPIC_API_KEY',
        'ANTHROPIC_AUTH_TOKEN',
        'CLAUDE_CODE_OAUTH_TOKEN',
        'AWS_BEARER_TOKEN_BEDROCK',
      ]);

      // Verify sign-in script generation.
      const script = buildCliSignInScript({
        provider: 'gemini',
        label: 'Personal Google',
        configDir: gem?.cliConfigDir ?? '',
        executable: '/opt/homebrew/bin/gemini',
      });
      expect(existsSync(script.scriptPath)).toBe(true);
      expect(script.command).toContain('unset GEMINI_API_KEY GOOGLE_API_KEY');
      expect(script.command).toContain('GEMINI_CLI_HOME=');

      // Verify CLI stream-json token usage extraction for Claude, Gemini, and Codex.
      expect(
        CLAUDE_CLI_ADAPTER.parseWorkerStdout(
          JSON.stringify({
            type: 'result',
            result: 'done',
            usage: { input_tokens: 500, output_tokens: 120, cache_read_input_tokens: 50 },
          }),
        ).usage,
      ).toEqual({ inputTokens: 500, outputTokens: 120, cachedTokens: 50 });

      expect(
        GEMINI_CLI_ADAPTER.parseWorkerStdout(
          JSON.stringify({
            type: 'result',
            response: 'ok',
            stats: { input_tokens: 800, output_tokens: 200, cached: 100 },
          }),
        ).usage,
      ).toEqual({ inputTokens: 800, outputTokens: 200, cachedTokens: 100 });

      expect(
        CODEX_CLI_ADAPTER.parseWorkerStdout(
          JSON.stringify({
            type: 'turn.completed',
            usage: { input_tokens: 900, output_tokens: 300, cached_input_tokens: 40 },
          }),
        ).usage,
      ).toEqual({ inputTokens: 900, outputTokens: 300, cachedTokens: 40 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });
});
