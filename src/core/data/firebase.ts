/**
 * The auth half of the Firebase boundary. No component imports `firebase/*`.
 *
 * Firestore deliberately lives in firestore.ts, not here: this module is in
 * the login shell's static import graph, and a static `firebase/firestore`
 * import would drag 150 kB gzipped into the first paint no matter how the
 * chunks were named.
 *
 * The web config is public by design — it identifies the project, it does not
 * authorise anything. firestore.rules is the security boundary.
 */
import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  browserLocalPersistence,
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  EmailAuthProvider,
  getAuth,
  inMemoryPersistence,
  initializeAuth,
  onAuthStateChanged,
  reauthenticateWithCredential,
  setPersistence,
  signInWithEmailAndPassword,
  signOut as fbSignOut,
  updatePassword,
  type Auth,
  type User,
} from 'firebase/auth';
import { readSetup, type FirebaseConfig } from '@/core/data/setup';
import { log } from '@/core/utils/log';

const built: FirebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};
const connected = built.apiKey ? null : readSetup();
const config = connected?.config ?? built;

/** The project came from the setup screen, so the sign-in screen can change it. */
export const isSelfConnected = connected !== null;

/** The owner, who is also the admin: his data sits at the Firestore root and
 *  only he creates accounts (ADR 0007). Hardcoded in firestore.rules too — this
 *  constant only drives the UI, never authorisation. */
export const OWNER_UID = connected?.ownerUid ?? import.meta.env.VITE_OWNER_UID;

/** Brain is by invitation. The Firebase project is shared with the gym app and
 *  Vault, so having a login there is not having a Brain: firestore.rules refuse
 *  anyone without an active `members` document, and the client signs them
 *  straight back out instead of landing them in an empty shell. */
export const NOT_OWNER_MESSAGE = isSelfConnected
  ? 'That account is not the user ID you connected. Check the ID, or use another project.'
  : 'This app is private.';
export function isOwner(uid: string | null | undefined, owner: string = OWNER_UID): boolean {
  return Boolean(owner) && uid === owner;
}

/** Optional synthetic email domain for username shorthand sign-in.
 *  Inputs containing '@' pass through untouched as standard emails. */
const AUTH_DOMAIN = (import.meta.env.VITE_AUTH_EMAIL_DOMAIN || 'brain.local').trim();
export function toEmail(username: string): string {
  const name = username.trim().toLowerCase();
  if (name.includes('@')) return name;
  if (!/^[a-z0-9._-]+$/.test(name)) {
    throw new Error('Usernames use letters, numbers, dots, dashes and underscores');
  }
  return `${name}@${AUTH_DOMAIN}`;
}

export const isConfigured = Boolean(config.apiKey && config.projectId);

/** `npm run dev:emulator`: a throwaway local Auth and Firestore, so accounts
 *  and sharing can be tried without touching the live database. */
export const EMULATOR = import.meta.env.DEV && import.meta.env.VITE_EMULATOR === 'true';
const AUTH_EMULATOR = import.meta.env.VITE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const FIRESTORE_EMULATOR = import.meta.env.VITE_FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const FIRESTORE_REST = EMULATOR ? `http://${FIRESTORE_EMULATOR}` : 'https://firestore.googleapis.com';

let app: FirebaseApp | undefined;
let authInstance: Auth | undefined;

export function ensureApp(): FirebaseApp {
  if (!isConfigured) throw new Error('No Firebase project is connected');
  app ??= initializeApp(config);
  return app;
}

export function auth(): Auth {
  if (!authInstance) {
    authInstance = getAuth(ensureApp());
    if (EMULATOR) connectAuthEmulator(authInstance, `http://${AUTH_EMULATOR}`);
    // Survive a reload with no network: the SDK reads the cached session.
    void setPersistence(authInstance, browserLocalPersistence).catch((err: unknown) =>
      { log.warn('auth persistence unavailable — session will not survive reload', { err }); },
    );
  }
  return authInstance;
}

export async function signIn(username: string, password: string): Promise<User> {
  const { user } = await signInWithEmailAndPassword(auth(), toEmail(username), password);
  if (!(await hasAccess(user))) {
    await fbSignOut(auth());
    throw new Error(NOT_OWNER_MESSAGE);
  }
  return user;
}

const MEMBER_KEY = 'brain.member';

/** What the last online check found, so a member's cold offline start still
 *  lands in the app. A convenience only: the rules decide what they can read. */
export function knownAccess(uid: string): boolean {
  if (isOwner(uid)) return true;
  try {
    return localStorage.getItem(MEMBER_KEY) === uid;
  } catch {
    return false;
  }
}

/**
 * Does this account have a Brain? Asked over REST rather than through the
 * Firestore SDK, which must stay out of the login shell's bundle (ADR 0001 §6).
 * The rules let an account read `members/{uid}` only while it is an active
 * member, so being able to read it at all is the answer.
 */
export async function hasAccess(user: User): Promise<boolean> {
  if (isOwner(user.uid)) return true;
  let status: number;
  try {
    const res = await fetch(
      `${FIRESTORE_REST}/v1/projects/${config.projectId}/databases/(default)/documents/members/${user.uid}`,
      { headers: { Authorization: `Bearer ${await user.getIdToken()}` } },
    );
    status = res.status;
  } catch {
    return knownAccess(user.uid); // offline
  }
  if (status >= 500) return knownAccess(user.uid);
  try {
    if (status === 200) localStorage.setItem(MEMBER_KEY, user.uid);
    else localStorage.removeItem(MEMBER_KEY);
  } catch {
    // Storage is blocked: the next cold offline start asks for a connection.
  }
  return status === 200;
}

/**
 * Create a login for someone else, returning its uid. Runs on a throwaway
 * second app instance, because creating a user on the main one would sign the
 * admin out and the new account in.
 */
export async function createAccount(username: string, password: string): Promise<string> {
  const email = toEmail(username);
  const scratch = initializeApp(config, `provision-${String(Date.now())}`);
  try {
    const scratchAuth = initializeAuth(scratch, { persistence: inMemoryPersistence });
    if (EMULATOR) connectAuthEmulator(scratchAuth, `http://${AUTH_EMULATOR}`);
    const { user } = await createUserWithEmailAndPassword(scratchAuth, email, password);
    return user.uid;
  } finally {
    await deleteApp(scratch);
  }
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  const user = auth().currentUser;
  if (!user?.email) throw new Error('Not signed in');
  await reauthenticateWithCredential(
    user,
    EmailAuthProvider.credential(user.email, currentPassword),
  );
  await updatePassword(user, newPassword);
}

export const signOut = (): Promise<void> => fbSignOut(auth());

/** The signed-in account. Only for code that runs inside the signed-in tree. */
export function me(): { uid: string; username: string; admin: boolean } {
  const user = auth().currentUser;
  if (!user) throw new Error('Not signed in');
  return {
    uid: user.uid,
    username: user.email?.split('@')[0] ?? user.uid,
    admin: isOwner(user.uid),
  };
}

export function watchAuth(cb: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth(), cb);
}

/** Firebase error codes are not readable. These are. */
export function authErrorMessage(err: unknown): string {
  const code = typeof err === 'object' && err && 'code' in err ? String(err.code) : '';
  const map: Record<string, string> = {
    'auth/invalid-credential': 'Wrong username or password',
    'auth/invalid-login-credentials': 'Wrong username or password',
    'auth/user-not-found': 'No account with that username',
    'auth/wrong-password': 'Wrong password',
    'auth/requires-recent-login': 'Sign in again, then retry changing your password',
    'auth/too-many-requests': 'Too many attempts — try again in a minute',
    'auth/network-request-failed': 'No connection',
    'auth/user-disabled': 'That account is disabled',
    'auth/email-already-in-use': 'That account already exists',
    'auth/weak-password': 'The password needs at least 6 characters',
    'auth/api-key-not-valid.-please-pass-a-valid-api-key.': 'Firebase does not know that API key. Check the config you pasted',
    'auth/configuration-not-found': 'Email and password sign-in is switched off in the Firebase project',
    'auth/operation-not-allowed': 'Creating accounts is switched off in the Firebase project',
  };
  return map[code] ?? (err instanceof Error ? err.message : 'Sign-in failed');
}

/** Re-exported so hooks and features never import `firebase/auth` themselves. */
export type AuthUser = User;
