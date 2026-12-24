import { safeStorage } from 'electron';

const TEMPORARILY_UNAVAILABLE = 'safeStorage.decryptStringAsync is temporarily unavailable';
const KEYCHAIN_GUIDANCE =
  'macOS Keychain could not unlock your saved credentials. Unlock Keychain and allow Brain access to “Chromium Safe Storage”, then try again. If you denied the prompt, restart Brain after allowing access.';

interface KeychainDecryptOptions {
  isAvailable?: () => Promise<boolean>;
  decryptAsync?: (encrypted: Buffer) => Promise<string>;
  retryDelayMs?: number;
}

function pause(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, milliseconds);
    timer.unref();
  });
}

export async function decryptKeychainSecret(
  encoded: string,
  options: KeychainDecryptOptions = {},
): Promise<string> {
  const isAvailable = options.isAvailable ?? (() => safeStorage.isAsyncEncryptionAvailable());
  const decryptAsync = options.decryptAsync ?? (async (encrypted: Buffer) =>
    (await safeStorage.decryptStringAsync(encrypted)).result);
  const encrypted = Buffer.from(encoded, 'base64');

  if (!(await isAvailable())) throw new Error(KEYCHAIN_GUIDANCE);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await decryptAsync(encrypted);
    } catch (error) {
      const transient = error instanceof Error && error.message.includes(TEMPORARILY_UNAVAILABLE);
      if (!transient) throw error;
      if (attempt === 0) await pause(options.retryDelayMs ?? 100);
    }
  }

  throw new Error(KEYCHAIN_GUIDANCE);
}
