import { useState, type SyntheticEvent } from 'react';

import { Button } from '@/components/ui/Button';
import { Field, Input } from '@/components/ui/Field';
import { authErrorMessage, changePassword } from '@/core/data/firebase';

export function PasswordChange() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);

  const submit = async (event: SyntheticEvent) => {
    event.preventDefault();
    setError(null);
    setChanged(false);
    if (next !== confirmation) {
      setError('The new passwords do not match');
      return;
    }
    setBusy(true);
    try {
      await changePassword(current, next);
      setCurrent('');
      setNext('');
      setConfirmation('');
      setChanged(true);
    } catch (err) {
      setError(authErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-4 border-t border-hair pt-5"
      aria-label="Change password"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      <div>
        <h3 className="text-sm font-medium text-ink-hi">Change password</h3>
        <p className="pt-1 text-xs text-ink-lo">
          Confirm your current password. The new one also works in the gym app and Vault.
        </p>
      </div>
      <Field label="Current password">
        {(field) => (
          <Input
            {...field}
            type="password"
            required
            autoComplete="current-password"
            value={current}
            onChange={(event) => {
              setCurrent(event.target.value);
            }}
          />
        )}
      </Field>
      <Field label="New password" hint="At least 6 characters." error={error ?? undefined}>
        {(field) => (
          <Input
            {...field}
            type="password"
            required
            minLength={6}
            autoComplete="new-password"
            value={next}
            onChange={(event) => {
              setNext(event.target.value);
            }}
          />
        )}
      </Field>
      <Field label="Confirm new password">
        {(field) => (
          <Input
            {...field}
            type="password"
            required
            minLength={6}
            autoComplete="new-password"
            value={confirmation}
            onChange={(event) => {
              setConfirmation(event.target.value);
            }}
          />
        )}
      </Field>
      <Button
        type="submit"
        variant="accent"
        className="self-start"
        disabled={busy || !current || next.length < 6 || !confirmation}
      >
        {busy ? 'Changing…' : 'Change password'}
      </Button>
      {changed && (
        <p className="text-xs text-positive" role="status">
          Password changed. Use the new one next time you sign in.
        </p>
      )}
    </form>
  );
}
