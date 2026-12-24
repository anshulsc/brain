import { useState, type SyntheticEvent } from 'react';

import { Button } from '@/components/ui/Button';
import { Field, Input } from '@/components/ui/Field';
import { PasswordChange } from '@/features/settings/PasswordChange';
import { ErrorState } from '@/components/ui/Feedback';
import { authErrorMessage, me, signOut } from '@/core/data/firebase';
import { createMember, setMemberActive } from '@/core/data/mutations';
import { useMembers } from '@/core/data/queries';
import { toastError } from '@/core/state/toast';

/**
 * The account, and for the admin, everyone else's (ADR 0007). Creating an
 * account takes a username and a password the admin hands over in person;
 * there is no invite email, because the logins are not real email addresses.
 */
export function People() {
  const self = me();
  return (
    <div className="flex flex-col gap-6">
      <section className="flex items-center justify-between gap-3" aria-label="Your account">
        <div>
          <h3 className="font-display text-lg text-ink-hi">{self.username}</h3>
          <p className="pt-1 text-xs text-ink-lo">
            {self.admin ? 'Admin. You create the other accounts.' : 'Your own private Brain.'}
          </p>
        </div>
        <Button
          size="sm"
          onClick={() => {
            signOut().catch(() => {
              toastError('Could not sign out');
            });
          }}
        >
          Sign out
        </Button>
      </section>
      <PasswordChange />
      {self.admin && <Accounts admin={self} />}
    </div>
  );
}

function Accounts({ admin }: { admin: { uid: string; username: string } }) {
  const members = useMembers();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);

  const submit = async (event: SyntheticEvent) => {
    event.preventDefault();
    setError(null);
    setCreated(null);
    setBusy(true);
    try {
      await createMember({ username, password, admin });
      setCreated(username.trim().toLowerCase());
      setUsername('');
      setPassword('');
    } catch (err) {
      setError(authErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const others = members.data.filter((member) => member.id !== admin.uid);

  return (
    <>
      <form
        className="flex flex-col gap-4 border-t border-hair pt-5"
        aria-label="Create an account"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <div>
          <h3 className="text-sm font-medium text-ink-hi">Create an account</h3>
          <p className="pt-1 text-xs text-ink-lo">
            They sign in with this username and password and start with an empty Brain. The same
            login works in the gym app and Vault.
          </p>
        </div>
        <Field label="Username">
          {(field) => (
            <Input
              {...field}
              value={username}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              onChange={(event) => {
                setUsername(event.target.value);
              }}
            />
          )}
        </Field>
        <Field label="Password" hint="At least 6 characters. It cannot be shown again or reset from here, so note it down." error={error ?? undefined}>
          {(field) => (
            <Input
              {...field}
              value={password}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setPassword(event.target.value);
              }}
            />
          )}
        </Field>
        <Button
          type="submit"
          variant="accent"
          className="self-start"
          disabled={busy || !username.trim() || password.length < 6}
        >
          {busy ? 'Creating…' : 'Create account'}
        </Button>
        {created && (
          <p className="text-xs text-positive" role="status">
            {created} is ready. Give them the username and the password you just typed.
          </p>
        )}
      </form>

      <section className="flex flex-col gap-2 border-t border-hair pt-5" aria-label="Accounts">
        <h3 className="text-sm font-medium text-ink-hi">Accounts</h3>
        {members.error ? (
          <ErrorState message={members.error.message} />
        ) : others.length === 0 ? (
          <p className="text-xs text-ink-faint">Only you so far.</p>
        ) : (
          <ul className="flex flex-col">
            {others.map((member) => (
              <li
                key={member.id}
                className="flex items-center justify-between gap-3 border-b border-hair py-2 last:border-0"
              >
                <span className="min-w-0 truncate text-sm text-ink-hi">
                  {member.username}
                  {!member.active && <span className="pl-2 text-2xs text-ink-faint">no access</span>}
                </span>
                <Button
                  size="sm"
                  variant={member.active ? 'danger' : 'quiet'}
                  onClick={() => {
                    setMemberActive(member.id, !member.active).catch(() => {
                      toastError(`Could not change access for ${member.username}`);
                    });
                  }}
                >
                  {member.active ? 'Remove access' : 'Restore access'}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <p className="pt-1 text-2xs text-ink-faint">
          Removing access locks the account out of Brain at once and keeps its data, so restoring
          brings everything back.
        </p>
      </section>
    </>
  );
}
