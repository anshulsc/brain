import { useEffect, useState } from 'react';
import {
  auth,
  hasAccess,
  isConfigured,
  knownAccess,
  signOut,
  watchAuth,
  type AuthUser,
} from '@/core/data/firebase';

export type AuthState =
  | { status: 'loading' }
  | { status: 'signed-out' }
  | { status: 'signed-in'; user: AuthUser };

/**
 * `loading` resolves from the persisted session with no network, so a cold
 * offline start lands straight in the app rather than bouncing to login.
 */
export function useAuth(): AuthState {
  const [state, setState] = useState<AuthState>(
    isConfigured ? { status: 'loading' } : { status: 'signed-out' },
  );

  useEffect(() => {
    if (!isConfigured) return;
    return watchAuth((user) => {
      if (!user) {
        setState({ status: 'signed-out' });
        return;
      }
      // Known accounts land at once, offline included; the check below only
      // ever takes that away, when the server says the account has no Brain.
      if (knownAccess(user.uid)) setState({ status: 'signed-in', user });
      void hasAccess(user).then((allowed) => {
        if (auth().currentUser?.uid !== user.uid) return;
        if (allowed) setState((now) => (now.status === 'signed-in' ? now : { status: 'signed-in', user }));
        else void signOut();
      });
    });
  }, []);

  return state;
}
