import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  AntigravityAccountManager,
  classifyAgyLoginFailure,
  decodeAntigravityKeychainValue,
  encodeAntigravityKeychainValue,
  parseAgyLoginAnswer,
  parseAgyLoginLink,
  parseAntigravityNativeCredential,
  parseAntigravityUsageStdout,
  type AntigravityCredentialBackend,
  type AntigravityNativeCredential,
} from './antigravityAccounts.js';
import {
  claudeKeychainService,
  CliLoginManager,
  fetchClaudeOAuthUsage,
  isClaudeLocalSignInLink,
  parseClaudeOAuthCredentialsJson,
  parseCodexLoginAuthUrl,
} from './cliLogin.js';

const testCrypto = {
  encrypt: (plain: string) => Promise.resolve(Buffer.from(`enc:${plain}`, 'utf8').toString('base64')),
  decrypt: (encoded: string) => {
    const raw = Buffer.from(encoded, 'base64').toString('utf8');
    return Promise.resolve(raw.replace(/^enc:/, ''));
  },
};

function makeGoogleIdToken(sub: string, email: string): string {
  const hdr = Buffer.from(JSON.stringify({ alg: 'RS256' })).toString('base64url');
  const body = Buffer.from(
    JSON.stringify({
      iss: 'https://accounts.google.com',
      sub,
      email,
      email_verified: true,
    }),
  ).toString('base64url');
  return `${hdr}.${body}.sig`;
}

function waitUntil(check: () => boolean, timeoutMs = 4_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const poll = setInterval(() => {
      if (check()) {
        clearInterval(poll);
        resolve();
      } else if (Date.now() > deadline) {
        clearInterval(poll);
        reject(new Error('Timed out waiting for login state transition.'));
      }
    }, 40);
  });
}

describe('Antigravity native multi-account Keychain vault & codec', () => {
  it('encodes/decodes go-keyring values and parses Google OAuth identity and /usage output', () => {
    const payload = JSON.stringify({
      auth_method: 'oauth',
      token: {
        access_token: 'ya29.test-access',
        refresh_token: '1//test-refresh',
        id_token: makeGoogleIdToken('sub-101', 'alice@gmail.com'),
      },
    });
    const encoded = encodeAntigravityKeychainValue(payload);
    expect(encoded.startsWith('go-keyring-base64:')).toBe(true);
    expect(decodeAntigravityKeychainValue(encoded)).toBe(payload);

    const parsed = parseAntigravityNativeCredential(payload);
    expect(parsed.identity).toEqual({
      issuer: 'https://accounts.google.com',
      subject: 'sub-101',
      email: 'alice@gmail.com',
    });

    const hexPayload = `go-keyring-encoded:${Buffer.from(payload, 'utf8').toString('hex')}`;
    expect(decodeAntigravityKeychainValue(hexPayload)).toBe(payload);

    // OAuth URL & pasted answer validators
    const validLink =
      'https://accounts.google.com/o/oauth2/v2/auth?client_id=abc&response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=xyz123';
    expect(parseAgyLoginLink(validLink)).toBe(validLink);
    expect(parseAgyLoginLink('https://evil.example/o/oauth2/auth?response_type=code')).toBeNull();
    expect(parseAgyLoginAnswer('4/0AeanS0_sample_code')).toBe('4/0AeanS0_sample_code');
    expect(parseAgyLoginAnswer('https://antigravity.google/oauth-callback?code=abc123&state=s1')).toBe(
      'https://antigravity.google/oauth-callback?code=abc123&state=s1',
    );
    expect(parseAgyLoginAnswer('https://evil.example/oauth-callback?code=abc')).toBeNull();
    expect(classifyAgyLoginFailure('error: invalid_grant Malformed auth code')).toContain('rejected');

    // `agy -p /usage --output-format json` parser
    const usageStdout = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Pro',
              buckets: [
                {
                  id: 'gem-5h',
                  name: '5h',
                  window: '5h',
                  remaining_fraction: 0.65,
                  reset_time: '2026-11-26T18:00:00Z',
                },
                {
                  id: 'gem-wk',
                  name: 'Weekly',
                  window: 'weekly',
                  remaining_fraction: 0.8,
                  reset_time: '2026-12-01T00:00:00Z',
                },
                {
                  id: 'gem-off',
                  name: 'Disabled',
                  window: 'weekly',
                  remaining_fraction: 0,
                  disabled: true,
                },
              ],
            },
          ],
        },
      },
    });
    const usage = parseAntigravityUsageStdout(usageStdout, 1_700_000_000_000);
    expect(usage?.session?.usedPercent).toBe(35);
    expect(usage?.weekly?.usedPercent).toBe(20);
    expect(usage?.buckets).toHaveLength(2);
  });

  it('saves, switches, guards removal, and stores live quota across multiple Antigravity accounts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-agy-vault-'));
    try {
      const credA = JSON.stringify({
        auth_method: 'oauth',
        token: {
          access_token: 'tok-a',
          refresh_token: 'ref-a',
          id_token: makeGoogleIdToken('sub-a', 'personal@gmail.com'),
        },
      });
      const credB = JSON.stringify({
        auth_method: 'oauth',
        token: {
          access_token: 'tok-b',
          refresh_token: 'ref-b',
          id_token: makeGoogleIdToken('sub-b', 'work@company.com'),
        },
      });
      let liveRaw: string | null = credA;
      const backend: AntigravityCredentialBackend = {
        read: (): Promise<AntigravityNativeCredential | null> =>
          Promise.resolve(liveRaw ? parseAntigravityNativeCredential(liveRaw) : null),
        write: (contents: string): Promise<void> => {
          liveRaw = contents;
          return Promise.resolve();
        },
      };

      const mgr = new AntigravityAccountManager({
        vaultPath: join(dir, 'agy.vault'),
        ...testCrypto,
        backend,
        findAgyExecutable: () => '/usr/local/bin/agy',
        fetchUsage: () =>
          Promise.resolve({
            session: { limit: 100, remaining: 70, usedPercent: 30, resetsAt: null },
            weekly: { limit: 100, remaining: 85, usedPercent: 15, resetsAt: null },
            buckets: [],
            updatedAt: 1_700_000_000_000,
            error: null,
          }),
      });

      // Save account A
      const s1 = await mgr.saveCurrentAccount();
      expect(s1.accounts).toHaveLength(1);
      expect(s1.accounts[0]?.email).toBe('personal@gmail.com');
      expect(s1.accounts[0]?.active).toBe(true);

      // Simulate signing into account B in native Keychain, then save account B
      liveRaw = credB;
      const s2 = await mgr.saveCurrentAccount();
      expect(s2.accounts).toHaveLength(2);
      const acctA = s2.accounts.find((a) => a.email === 'personal@gmail.com');
      const acctB = s2.accounts.find((a) => a.email === 'work@company.com');
      expect(acctB?.active).toBe(true);
      expect(acctA?.active).toBe(false);

      // Switch back to account A — Keychain must be rewritten to credA!
      const s3 = await mgr.selectAccount(acctA?.id ?? '');
      expect(liveRaw).toBe(credA);
      expect(s3.activeAccountId).toBe(acctA?.id);

      // Guard: cannot remove active account A
      await expect(mgr.removeAccount(acctA?.id ?? '')).rejects.toThrow('Switch Antigravity');

      // Refresh live quota on active account A
      const s4 = await mgr.refreshUsage();
      expect(s4.accounts.find((a) => a.id === acctA?.id)?.usage?.session?.usedPercent).toBe(30);

      // Remove inactive account B succeeds
      const s5 = await mgr.removeAccount(acctB?.id ?? '');
      expect(s5.accounts).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Orca-style in-app Claude Code & Antigravity CLI login flows', () => {
  it('computes Claude scoped Keychain service names, parses OAuth credentials & live usage', async () => {
    expect(claudeKeychainService()).toBe('Claude Code-credentials');
    expect(claudeKeychainService('/tmp/claude-acct-1')).toMatch(/^Claude Code-credentials-[a-f0-9]{8}$/);

    const cred = parseClaudeOAuthCredentialsJson(
      JSON.stringify({
        claudeAiOauth: {
          accessToken: 'sk-ant-oat01-xyz',
          refreshToken: 'sk-ant-ort01-xyz',
          subscriptionType: 'max',
          rateLimitTier: 'default_claude_max_20x',
        },
      }),
      'keychain',
    );
    expect(cred.accessToken).toBe('sk-ant-oat01-xyz');
    expect(cred.planLabel).toBe('Claude Max 20x');

    expect(
      isClaudeLocalSignInLink(
        'https://claude.ai/oauth/authorize?client_id=c1&redirect_uri=http%3A%2F%2Flocalhost%3A54321%2Fcallback',
      ),
    ).toBe(true);
    expect(
      isClaudeLocalSignInLink(
        'https://evil.example/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A54321%2Fcallback',
      ),
    ).toBe(false);
    expect(parseCodexLoginAuthUrl('Open https://auth.openai.com/oauth/authorize?state=1 in browser')).toBe(
      'https://auth.openai.com/oauth/authorize?state=1',
    );

    const mockFetch: typeof fetch = () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            five_hour: { utilization: 42.4, resets_at: '2026-11-26T18:00:00Z' },
            seven_day: { utilization: 18, resets_at: '2026-12-01T00:00:00Z' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    const live = await fetchClaudeOAuthUsage('sk-ant-oat01-xyz', mockFetch);
    expect(live.session?.usedPercent).toBe(42);
    expect(live.weekly?.usedPercent).toBe(18);
  });

  it('runs end-to-end Claude BROWSER interceptor flow and Antigravity stdin code flow', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-cli-login-'));
    try {
      const openedUrls: string[] = [];
      const mgr = new CliLoginManager({
        openExternalUrl: (url) => {
          openedUrls.push(url);
          return Promise.resolve();
        },
      });

      // 1. Mock `claude` binary that invokes $BROWSER with a Claude OAuth link, then exits 0.
      const fakeClaude = join(dir, 'fake-claude');
      writeFileSync(
        fakeClaude,
        [
          '#!/bin/sh',
          '"$BROWSER" "https://claude.ai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A41234%2Fcallback&state=ok"',
          'sleep 0.4',
          'exit 0',
        ].join('\n'),
        { mode: 0o755 },
      );
      chmodSync(fakeClaude, 0o755);

      const claudeCfg = join(dir, 'claude-cfg');
      const { mkdirSync } = await import('node:fs');
      mkdirSync(claudeCfg, { recursive: true });
      let claudeDone = false;
      mgr.startClaudeLogin({
        accountId: 'acct_anthropic_1',
        configDir: claudeCfg,
        executable: fakeClaude,
        onSuccess: () => {
          claudeDone = true;
          return Promise.resolve();
        },
      });

      await waitUntil(() => mgr.getState()?.phase === 'signedIn');
      expect(claudeDone).toBe(true);
      expect(openedUrls[0]).toContain('https://claude.ai/oauth/authorize');

      // 2. Mock `agy` binary (`acp --login`) that prints Google OAuth URL and reads code from stdin.
      const fakeAgy = join(dir, 'fake-agy');
      const googleUrl =
        'https://accounts.google.com/o/oauth2/v2/auth?client_id=agy&response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=st1';
      writeFileSync(
        fakeAgy,
        [
          '#!/bin/sh',
          `echo "${googleUrl}"`,
          'read code',
          'if [ "$code" = "test-google-code-99" ]; then exit 0; else echo "invalid_grant"; exit 1; fi',
        ].join('\n'),
        { mode: 0o755 },
      );
      chmodSync(fakeAgy, 0o755);

      let agySaved = false;
      const started = mgr.startAntigravityLogin({
        executable: fakeAgy,
        onSuccess: () => {
          agySaved = true;
          return Promise.resolve();
        },
      });
      await waitUntil(() => mgr.getState()?.phase === 'waiting');
      expect(mgr.getState()?.url).toBe(googleUrl);
      expect(openedUrls[1]).toBe(googleUrl);

      mgr.submitCode(started.flowId, 'test-google-code-99');
      await waitUntil(() => mgr.getState()?.phase === 'signedIn');
      expect(agySaved).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
