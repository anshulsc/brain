import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AiAccountProvider } from '../../../../shared/ipc/ai.js';
import { CLAUDE_CONFLICTING_AUTH_ENV_VARS } from './cliLogin.js';

export interface CliProfileIdentity {
  email: string | null;
  planLabel: string | null;
  signedIn: boolean;
}

function asObj(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length < 2 || !parts[1]) return null;
  try {
    return asObj(JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')));
  } catch {
    return null;
  }
}

export function readClaudeProfileIdentity(configDir: string): CliProfileIdentity {
  const candidates = [
    join(configDir, '.config.json'),
    join(configDir, '.claude.json'),
    join(configDir, 'claude.json'),
  ];
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      const parsed = asObj(JSON.parse(readFileSync(file, 'utf8')));
      const oauth = asObj(parsed.oauthAccount);
      const email = typeof oauth.emailAddress === 'string' ? oauth.emailAddress.trim() : '';
      const org = typeof oauth.organizationName === 'string' ? oauth.organizationName.trim() : '';
      if (email) return { email, planLabel: org || 'Claude OAuth', signedIn: true };
    } catch { /* ignore */ }
  }
  const credsFile = join(configDir, '.credentials.json');
  if (existsSync(credsFile)) {
    try {
      const parsed = asObj(JSON.parse(readFileSync(credsFile, 'utf8')));
      const oauth = asObj(parsed.claudeAiOauth);
      if (typeof oauth.accessToken === 'string' || typeof oauth.refreshToken === 'string') {
        const sub = typeof oauth.subscriptionType === 'string' ? oauth.subscriptionType.trim() : '';
        return { email: null, planLabel: sub ? `Claude ${sub}` : 'Claude OAuth', signedIn: true };
      }
    } catch { /* ignore */ }
  }
  return { email: null, planLabel: null, signedIn: false };
}

export function readGeminiProfileIdentity(configDir: string): CliProfileIdentity {
  const roots = [configDir, join(configDir, '.gemini')];
  let email: string | null = null;
  let hasCreds = false;
  for (const dir of roots) {
    const accountsFile = join(dir, 'google_accounts.json');
    if (existsSync(accountsFile)) {
      try {
        const parsed = asObj(JSON.parse(readFileSync(accountsFile, 'utf8')));
        const active = typeof parsed.active === 'string' ? parsed.active.trim() : '';
        if (active) email = active;
      } catch { /* ignore */ }
    }
    const oauthFile = join(dir, 'oauth_creds.json');
    if (existsSync(oauthFile)) {
      try {
        const parsed = asObj(JSON.parse(readFileSync(oauthFile, 'utf8')));
        if (
          typeof parsed.access_token === 'string' ||
          typeof parsed.refresh_token === 'string' ||
          typeof parsed.id_token === 'string'
        ) {
          hasCreds = true;
        }
        if (!email && typeof parsed.id_token === 'string') {
          const payload = decodeJwtPayload(parsed.id_token);
          const jwtEmail = typeof payload?.email === 'string' ? payload.email.trim() : '';
          if (jwtEmail) email = jwtEmail;
        }
      } catch { /* ignore */ }
    }
  }
  return {
    email,
    planLabel: email || hasCreds ? 'Google OAuth' : null,
    signedIn: Boolean(email || hasCreds),
  };
}

export function readCodexProfileIdentity(configDir: string): CliProfileIdentity {
  const candidates = [join(configDir, 'auth.json'), join(configDir, '.codex', 'auth.json')];
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      const parsed = asObj(JSON.parse(readFileSync(file, 'utf8')));
      const tokens = asObj(parsed.tokens);
      const idToken =
        typeof tokens.id_token === 'string'
          ? tokens.id_token
          : typeof tokens.idToken === 'string'
            ? tokens.idToken
            : '';
      const hasToken = Boolean(
        idToken ||
          typeof tokens.access_token === 'string' ||
          typeof tokens.refresh_token === 'string',
      );
      if (!hasToken) continue;
      const payload = idToken ? decodeJwtPayload(idToken) : null;
      const authClaims = asObj(payload?.['https://api.openai.com/auth']);
      const profileClaims = asObj(payload?.['https://api.openai.com/profile']);
      const emailRaw =
        (typeof payload?.email === 'string' ? payload.email : '') ||
        (typeof profileClaims.email === 'string' ? profileClaims.email : '');
      const email = emailRaw.trim() || null;
      const wsName =
        (typeof authClaims.workspace_name === 'string' ? authClaims.workspace_name.trim() : '') ||
        (typeof profileClaims.workspace_name === 'string' ? profileClaims.workspace_name.trim() : '');
      const planRaw =
        typeof authClaims.chatgpt_plan_type === 'string' ? authClaims.chatgpt_plan_type.trim() : '';
      const planLabel = wsName || (planRaw ? `ChatGPT ${planRaw}` : 'OpenAI OAuth');
      return { email, planLabel, signedIn: true };
    } catch { /* ignore */ }
  }
  return { email: null, planLabel: null, signedIn: false };
}

export function readCliProfileIdentity(
  provider: AiAccountProvider,
  configDir: string,
): CliProfileIdentity {
  if (provider === 'anthropic') return readClaudeProfileIdentity(configDir);
  if (provider === 'gemini') return readGeminiProfileIdentity(configDir);
  return readCodexProfileIdentity(configDir);
}

/** Pre-configures isolated CLI profile directory for browser OAuth / Google Auth sign-in. */
export function prepareCliProfileDir(provider: AiAccountProvider, configDir: string): void {
  mkdirSync(configDir, { recursive: true });
  if (provider === 'gemini') {
    const geminiDir = join(configDir, '.gemini');
    mkdirSync(geminiDir, { recursive: true });
    const settingsPath = join(geminiDir, 'settings.json');
    if (!existsSync(settingsPath)) {
      writeFileSync(
        settingsPath,
        JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } } }, null, 2),
        { mode: 0o600 },
      );
    }
  }
}

function shQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** Builds a clean shell sign-in command and writes an executable macOS `.command` launcher. */
export function buildCliSignInScript(params: {
  provider: AiAccountProvider;
  label: string;
  configDir: string;
  executable: string;
}): { command: string; scriptPath: string } {
  prepareCliProfileDir(params.provider, params.configDir);
  const qDir = shQuote(params.configDir);
  const qBin = shQuote(params.executable);
  let envSetup: string;
  let loginCmd: string;
  let displayName: string;

  if (params.provider === 'anthropic') {
    displayName = 'Claude Code (OAuth)';
    envSetup = `unset ${CLAUDE_CONFLICTING_AUTH_ENV_VARS.join(' ')}\nexport CLAUDE_CONFIG_DIR=${qDir}`;
    loginCmd = `${qBin} auth login --claudeai`;
  } else if (params.provider === 'gemini') {
    displayName = 'Gemini CLI (Google Auth)';
    envSetup = `unset GEMINI_API_KEY GOOGLE_API_KEY\nexport GEMINI_CLI_HOME=${qDir}`;
    loginCmd = qBin;
  } else {
    displayName = 'OpenAI Codex (OAuth)';
    envSetup = `unset OPENAI_API_KEY\nexport CODEX_HOME=${qDir}`;
    loginCmd = `${qBin} login`;
  }

  const command = `${envSetup.replace('\n', '; ')}; ${loginCmd}`;
  const scriptPath = join(params.configDir, 'brain-sign-in.command');
  const script = [
    '#!/bin/sh',
    'clear',
    `echo "Brain — Sign in to ${displayName} (${params.label.replace(/"/g, "'")})"`,
    'echo "Your browser will open for OAuth / Google Auth sign-in."',
    'echo "When finished, return to Brain and click Verify."',
    'echo ""',
    envSetup,
    loginCmd,
    'echo ""',
    'echo "Done! You can close this Terminal window and click Verify in Brain."',
  ].join('\n');
  writeFileSync(scriptPath, `${script}\n`, { mode: 0o700 });
  chmodSync(scriptPath, 0o700);
  return { command, scriptPath };
}

export function detectSystemCliLogins(home: string): {
  claude: string | null;
  gemini: string | null;
  openai: string | null;
} {
  const claude =
    readClaudeProfileIdentity(home).email ??
    readClaudeProfileIdentity(join(home, '.claude')).email;
  const gemini = readGeminiProfileIdentity(join(home, '.gemini')).email;
  const openai = readCodexProfileIdentity(join(home, '.codex')).email;
  return { claude, gemini, openai };
}
