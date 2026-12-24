import { useState } from 'react';
import { NotebookPen } from 'lucide-react';

import { Button } from '@/components/ui/Button';
import { useNode } from '@/core/data/queries';
import {
  dailyNoteId,
  mergeDailyNoteBody,
  synthesizeDailyNote,
  type DailyNoteDraft,
} from '@/core/domain/dailyNote';
import { today } from '@/core/domain/events';
import { openNode } from '@/core/state/ui';
import { haptic, toastError } from '@/core/state/toast';
import type { BrainEvent } from '@/types/event';
import type { BrainNode } from '@/types/node';

export interface DailyJournalCommit {
  existing: BrainNode | null;
  draft: DailyNoteDraft;
  /** Dynamic summary refreshed without discarding prose outside its markers. */
  body: string;
}

/**
 * Mount in CommandCenter's capture/action row. `onCommit` is supplied by the
 * data boundary so creation can use the deterministic draft id; the component
 * owns assembly, refresh merging, loading and navigation.
 */
export function DailyJournalButton({
  nodes,
  events,
  onCommit,
  date = today(),
}: {
  nodes: readonly BrainNode[];
  events: readonly BrainEvent[];
  onCommit: (input: DailyJournalCommit) => Promise<string> | string;
  date?: string;
}) {
  const id = dailyNoteId(date);
  const existing = useNode(id);
  const [saving, setSaving] = useState(false);

  const openJournal = async () => {
    if (existing.error) {
      toastError('Could not open the daily journal');
      return;
    }
    setSaving(true);
    const draft = synthesizeDailyNote({ date, nodes, events });
    const body = mergeDailyNoteBody(existing.data?.body, draft.generatedSection);
    try {
      const journalId = await onCommit({ existing: existing.data, draft, body });
      haptic();
      openNode(journalId);
    } catch {
      toastError('Could not save the daily journal');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Button
      variant="quiet"
      size="sm"
      disabled={!existing.hydrated || saving}
      onClick={() => { void openJournal(); }}
    >
      <NotebookPen size={13} strokeWidth={1.5} aria-hidden />
      {saving ? 'Opening journal…' : existing.data ? "Today's journal" : 'Start today’s journal'}
    </Button>
  );
}
