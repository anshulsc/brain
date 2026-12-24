import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearSetup, parseSetup, readSetup, saveSetup } from './setup';

// What the Firebase console shows under Project settings → Your apps.
const SNIPPET = `// Your web app's Firebase configuration
const firebaseConfig = {
  apiKey: "demo-key",
  authDomain: "my-brain.firebaseapp.com",
  projectId: "my-brain",
  storageBucket: "my-brain.firebasestorage.app",
  messagingSenderId: "1234567890",
  appId: "1:1234567890:web:abc123"
};`;
const UID = 'aBcD1234efGH';

describe('connecting a Firebase project', () => {
  it('reads the snippet the console gives you, and plain JSON', () => {
    const setup = parseSetup(SNIPPET, ` ${UID} `);
    expect(setup).toEqual({
      ownerUid: UID,
      config: {
        apiKey: 'demo-key',
        authDomain: 'my-brain.firebaseapp.com',
        projectId: 'my-brain',
        storageBucket: 'my-brain.firebasestorage.app',
        messagingSenderId: '1234567890',
        appId: '1:1234567890:web:abc123',
      },
    });
    expect(parseSetup(JSON.stringify(setup?.config), UID)).toEqual(setup);
  });

  it('refuses what cannot work or could point the sign-in elsewhere', () => {
    expect(parseSetup('', UID)).toBeNull();
    expect(parseSetup(SNIPPET.replace('demo-key', ''), UID)).toBeNull();
    expect(parseSetup(SNIPPET.replace('projectId: "my-brain"', 'projectId: "x/../../evil?"'), UID)).toBeNull();
    expect(parseSetup(SNIPPET, '')).toBeNull();
    expect(parseSetup(SNIPPET, 'me@example.com')).toBeNull();
  });
});

describe('the saved project', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
    });
    return () => { vi.unstubAllGlobals(); };
  });

  it('comes back after a restart until it is cleared', () => {
    const setup = parseSetup(SNIPPET, UID);
    if (!setup) throw new Error('The sample snippet should parse');
    expect(readSetup()).toBeNull();
    saveSetup(setup);
    expect(readSetup()).toEqual(setup);
    clearSetup();
    expect(readSetup()).toBeNull();
  });

  it('ignores a damaged entry', () => {
    localStorage.setItem('brain.firebase', '{"config":');
    expect(readSetup()).toBeNull();
    localStorage.setItem('brain.firebase', '{"config":{"apiKey":"a"},"ownerUid":"aBcD1234"}');
    expect(readSetup()).toBeNull();
  });
});
