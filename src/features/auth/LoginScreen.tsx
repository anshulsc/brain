import { useState, type SyntheticEvent } from 'react';
import { authErrorMessage, isConfigured, isSelfConnected, signIn } from '@/core/data/firebase';
import { clearSetup } from '@/core/data/setup';
import { SetupForm } from '@/features/auth/SetupForm';
import { BrandMark } from '@/components/icons/BrandMark';
import { Button } from '@/components/ui/Button';
import { Field, Input } from '@/components/ui/Field';

/**
 * The login shell. Deliberately the only thing in the initial chunk alongside
 * firebase/app + auth — Firestore loads lazily after sign-in resolves, keeping
 * first paint well within the login shell budget.
 */
const APP_NAME = (import.meta.env.VITE_APP_NAME || 'Brain').trim();

export function LoginScreen() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: SyntheticEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await signIn(username, password);
    } catch (err) {
      setError(authErrorMessage(err));
      setBusy(false);
    }
  }

  return (
    <main className="min-h-dvh grid place-items-center px-6 bg-void">
      <div className="w-full max-w-[320px] flex flex-col gap-8 animate-rise">
        <header className="flex flex-col gap-1.5">
          <BrandMark className="mb-5 h-16 w-auto self-start" />
          <h1 className="font-display text-3xl leading-none">{APP_NAME}</h1>
          <p className="text-xs text-ink-lo">Everything, and how it connects.</p>
        </header>

        {isConfigured ? (
          <form onSubmit={(e) => { void submit(e); }} className="flex flex-col gap-4">
            <Field label="Email or username">
              {(field) => (
                <Input
                  {...field}
                  value={username}
                  onChange={(e) => { setUsername(e.target.value); }}
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                />
              )}
            </Field>
            <Field label="Password" error={error ?? undefined}>
              {(field) => (
                <Input
                  {...field}
                  type="password"
                  value={password}
                  onChange={(e) => { setPassword(e.target.value); }}
                  autoComplete="current-password"
                  required
                />
              )}
            </Field>
            <Button type="submit" variant="accent" size="lg" disabled={busy} className="mt-1">
              {busy ? 'Signing in…' : 'Enter'}
            </Button>
            {isSelfConnected && (
              <Button type="button" variant="ghost" onClick={() => { clearSetup(); window.location.reload(); }}>
                Use another Firebase project
              </Button>
            )}
          </form>
        ) : (
          <SetupForm />
        )}
      </div>
    </main>
  );
}
