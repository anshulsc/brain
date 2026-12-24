import { useState, type SyntheticEvent } from 'react';

import { Button } from '@/components/ui/Button';
import { Field, Input, Textarea } from '@/components/ui/Field';
import { useMemory, type Memory } from '@/features/assistant/core/memory';

export function MemoryEditor({ memory, onClose }: { memory: Memory; onClose: () => void }) {
  const revise = useMemory((state) => state.revise);
  const [text, setText] = useState(memory.text);
  const [topic, setTopic] = useState(memory.topic ?? '');
  const [validFrom, setValidFrom] = useState(memory.validFrom ?? '');
  const [validUntil, setValidUntil] = useState(memory.validUntil ?? '');
  const [error, setError] = useState<string | undefined>();

  const save = (event: SyntheticEvent): void => {
    event.preventDefault();
    const failed = revise(memory.id, {
      text,
      topic,
      validFrom: validFrom || null,
      validUntil: validUntil || null,
      replaces: null,
    });
    if (failed) {
      setError(failed);
      return;
    }
    onClose();
  };

  return (
    <form onSubmit={save} className="my-2 flex flex-col gap-3 rounded-xs border border-hair bg-raised p-3">
      <p className="text-2xs text-ink-faint">An owner correction becomes current. The earlier record stays under Earlier versions.</p>
      <Field label="Memory" error={error}>
        {(field) => <Textarea {...field} value={text} onChange={(event) => { setText(event.target.value); }} maxLength={300} autoFocus />}
      </Field>
      <Field label="Topic" hint="Reuse a topic only for alternatives that cannot both be true.">
        {(field) => <Input {...field} value={topic} onChange={(event) => { setTopic(event.target.value); }} maxLength={80} />}
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Valid from">
          {(field) => <Input {...field} type="date" value={validFrom} onChange={(event) => { setValidFrom(event.target.value); }} />}
        </Field>
        <Field label="Valid until" hint="Excludes this day.">
          {(field) => <Input {...field} type="date" value={validUntil} onChange={(event) => { setValidUntil(event.target.value); }} />}
        </Field>
      </div>
      <div className="flex justify-end gap-2">
        <Button size="sm" onClick={onClose}>Cancel</Button>
        <Button size="sm" variant="accent" type="submit">Save correction</Button>
      </div>
    </form>
  );
}
