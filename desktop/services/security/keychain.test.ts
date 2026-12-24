import { describe, expect, it, vi } from 'vitest';
import { decryptKeychainSecret } from './keychain.js';

const encoded = Buffer.from('encrypted-test-value').toString('base64');
const available = () => Promise.resolve(true);

describe('Keychain credential decryption', () => {
  it('retries an explicitly transient decryptor failure once', async () => {
    const decryptAsync = vi.fn<(encrypted: Buffer) => Promise<string>>()
      .mockRejectedValueOnce(new Error('safeStorage.decryptStringAsync is temporarily unavailable. Please try again.'))
      .mockResolvedValueOnce('decrypted-value');

    await expect(decryptKeychainSecret(encoded, {
      isAvailable: available,
      decryptAsync,
      retryDelayMs: 0,
    })).resolves.toBe('decrypted-value');
    expect(decryptAsync).toHaveBeenCalledTimes(2);
  });

  it('provides actionable Keychain guidance after persistent transient failures', async () => {
    const decryptAsync = vi.fn<(encrypted: Buffer) => Promise<string>>()
      .mockRejectedValue(new Error('safeStorage.decryptStringAsync is temporarily unavailable.'));

    await expect(decryptKeychainSecret(encoded, {
      isAvailable: available,
      decryptAsync,
      retryDelayMs: 0,
    })).rejects.toThrow(/Unlock Keychain.*Chromium Safe Storage.*restart Brain/);
    expect(decryptAsync).toHaveBeenCalledTimes(2);
  });

  it('does not retry credential-format or permanent decryption failures', async () => {
    const permanent = new Error('Error while decrypting the ciphertext.');
    const decryptAsync = vi.fn<(encrypted: Buffer) => Promise<string>>().mockRejectedValue(permanent);

    await expect(decryptKeychainSecret(encoded, {
      isAvailable: available,
      decryptAsync,
      retryDelayMs: 0,
    })).rejects.toBe(permanent);
    expect(decryptAsync).toHaveBeenCalledTimes(1);
  });

  it('does not submit ciphertext when the encryptor is unavailable', async () => {
    const decryptAsync = vi.fn<(encrypted: Buffer) => Promise<string>>();

    await expect(decryptKeychainSecret(encoded, {
      isAvailable: () => Promise.resolve(false),
      decryptAsync,
      retryDelayMs: 0,
    })).rejects.toThrow('Unlock Keychain');
    expect(decryptAsync).not.toHaveBeenCalled();
  });
});
