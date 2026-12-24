/**
 * The Firebase project someone connects on first launch, for a Brain that was
 * built without one: the Mac app on GitHub. Settings from the build always win.
 */
export interface FirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
}

export interface Setup {
  config: FirebaseConfig;
  ownerUid: string;
}

const KEY = 'brain.firebase';

/** Reads what the Firebase console gives you to copy: a snippet of JavaScript, not JSON. */
export function parseSetup(snippet: string, ownerUid: string): Setup | null {
  const field = (name: string): string =>
    new RegExp(`\\b${name}["']?\\s*:\\s*["']([^"']*)["']`).exec(snippet)?.[1]?.trim() ?? '';
  const config = {
    apiKey: field('apiKey'),
    authDomain: field('authDomain'),
    projectId: field('projectId'),
    storageBucket: field('storageBucket'),
    messagingSenderId: field('messagingSenderId'),
    appId: field('appId'),
  };
  const uid = ownerUid.trim();
  // The project id becomes part of a web address that is sent the sign-in token.
  if (!config.apiKey || !config.appId || !/^[a-z0-9-]+$/.test(config.projectId)) return null;
  if (!/^[A-Za-z0-9:_-]{4,128}$/.test(uid)) return null;
  return { config, ownerUid: uid };
}

export function readSetup(): Setup | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (typeof saved !== 'object' || saved === null || !('config' in saved) || !('ownerUid' in saved)) return null;
    return parseSetup(JSON.stringify(saved.config), String(saved.ownerUid));
  } catch {
    return null;
  }
}

/** Firebase starts once per page load, so both of these need a reload to count. */
export function saveSetup(setup: Setup): void {
  localStorage.setItem(KEY, JSON.stringify(setup));
}

export function clearSetup(): void {
  localStorage.removeItem(KEY);
}
