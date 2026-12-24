import { useState, type SyntheticEvent } from 'react';
import { parseSetup, saveSetup } from '@/core/data/setup';
import { Button } from '@/components/ui/Button';
import { Field, Input, Textarea } from '@/components/ui/Field';

const GUIDE = 'https://github.com/anshulsc/brain/blob/main/docs/getting-started.md#use-the-mac-app';

/** First launch of a Brain built without a Firebase project: connect your own. */
export function SetupForm() {
  const [snippet, setSnippet] = useState('');
  const [ownerUid, setOwnerUid] = useState('');
  const [failed, setFailed] = useState(false);

  function submit(event: SyntheticEvent) {
    event.preventDefault();
    const setup = parseSetup(snippet, ownerUid);
    if (!setup) {
      setFailed(true);
      return;
    }
    saveSetup(setup);
    window.location.reload();
  }

  const snippetBad = failed && !parseSetup(snippet, 'any-valid-id');
  return (
    <form onSubmit={submit} data-setup className="flex flex-col gap-4">
      <p className="text-sm text-ink">
        Brain keeps your data in a Firebase project of your own. The free plan is enough to start.{' '}
        <a href={GUIDE} target="_blank" rel="noreferrer" className="text-accent underline underline-offset-2">Set one up</a>
      </p>
      <Field
        label="Firebase config"
        hint="Firebase console: Project settings, Your apps"
        error={snippetBad ? 'Paste the whole firebaseConfig block from the Firebase console' : undefined}
      >
        {(field) => (
          <Textarea
            {...field}
            value={snippet}
            onChange={(event) => { setSnippet(event.target.value); }}
            placeholder={'const firebaseConfig = {\n  apiKey: "…",\n  …\n};'}
            autoGrow={false}
            rows={5}
            spellCheck={false}
            className="font-mono text-xs"
            required
          />
        )}
      </Field>
      <Field
        label="Your user ID"
        hint="Firebase console: Authentication, Users, User UID"
        error={failed && !snippetBad ? 'Use the User UID, not the email address' : undefined}
      >
        {(field) => (
          <Input
            {...field}
            value={ownerUid}
            onChange={(event) => { setOwnerUid(event.target.value); }}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            required
          />
        )}
      </Field>
      <Button type="submit" variant="accent" size="lg" className="mt-1">Connect</Button>
    </form>
  );
}
