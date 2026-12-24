import { useState } from 'react';
import { Bell, ExternalLink, MapPin, Pencil, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import type { CalendarEvent, CalendarMutation, CalendarWriteScope } from '@/core/desktop/calendarBridge';
import { describeCalendarMutation } from '@/features/calendar/lib/describe';
import { RepeatScope } from '@/features/calendar/RepeatScope';
import { whenLabel } from '@/features/calendar/lib/time';

export function EventDetails({ event, busy, error, onClose, onEdit, onDelete }: {
  event: CalendarEvent;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onEdit: () => void;
  onDelete: (scope: CalendarWriteScope) => void;
}) {
  const [scope, setScope] = useState<CalendarWriteScope>('this');
  const repeating = event.recurrenceRule !== null || event.recurringEventId !== null;
  return (
    <Dialog open title={`${event.calendarName} · ${event.provider === 'google' ? 'Google' : 'Apple'}${event.readOnly ? ' · read only' : ''}`} onClose={onClose} footer={<>
      <Button variant="danger" className="mr-auto" disabled={event.readOnly || busy} onClick={() => { onDelete(scope); }}><Trash2 size={14} aria-hidden /> Delete</Button>
      <Button onClick={onClose}>Close</Button>
      <Button variant="accent" disabled={event.readOnly} onClick={onEdit}><Pencil size={14} aria-hidden /> Edit</Button>
    </>}>
      <div className="flex flex-col gap-4">
        <div>
          <h3 className="font-display text-xl leading-tight text-ink-hi">{event.title}</h3>
          <p className="mt-2 text-xs text-ink-lo">{whenLabel(event)}</p>
        </div>
        {event.reminderMinutes !== undefined && <p className="flex gap-2 text-sm text-ink"><Bell size={15} className="mt-0.5 shrink-0 text-ink-faint" aria-hidden />{event.reminderMinutes === null ? 'No reminder' : event.reminderMinutes === 0 ? 'Reminder at start' : `Reminder ${String(event.reminderMinutes)} minutes before`}</p>}
        {event.location && <p className="flex gap-2 text-sm text-ink"><MapPin size={15} className="mt-0.5 shrink-0 text-ink-faint" aria-hidden />{event.location}</p>}
        {event.notes && <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink">{event.notes}</p>}
        {repeating && !event.readOnly && (
          <RepeatScope label="Delete" provider={event.provider} value={scope} onChange={setScope} />
        )}
        {event.externalUrl && (
          <a href={event.externalUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-xs text-accent hover:underline">
            Open event <ExternalLink size={13} aria-hidden />
          </a>
        )}
        {error && <p role="alert" className="text-xs text-negative">{error}</p>}
      </div>
    </Dialog>
  );
}

export function MutationReview({ mutation, calendarName, brainTaskTitle, busy, error, onClose, onConfirm }: {
  mutation: CalendarMutation;
  calendarName: string;
  brainTaskTitle?: string | undefined;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const card = describeCalendarMutation(mutation, calendarName);
  return (
    <Dialog open title="Review calendar change" onClose={onClose} footer={<>
      <Button onClick={onClose} disabled={busy}>Back</Button>
      <Button variant={mutation.kind === 'delete' ? 'danger' : 'accent'} onClick={onConfirm} disabled={busy}>
        {busy ? 'Writing…' : mutation.kind === 'delete' ? 'Confirm deletion' : 'Approve and write'}
      </Button>
    </>}>
      <div className="flex flex-col gap-4" aria-busy={busy}>
        <div>
          <p className="text-2xs uppercase tracking-[0.14em] text-warning">{card.verb}</p>
          <h3 className="mt-2 font-display text-xl leading-tight text-ink-hi">{card.title}</h3>
        </div>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-sm bg-inset p-4 text-xs">
          {card.rows.map(([label, value]) => <div className="contents" key={label}>
            <dt className="font-mono text-2xs uppercase text-ink-faint">{label}</dt>
            <dd className="whitespace-pre-wrap break-words text-ink">{value}</dd>
          </div>)}
        </dl>
        <p className="text-xs leading-relaxed text-ink-lo">Nothing has changed yet. Approval writes once to the selected provider, then Brain refreshes the event.</p>
        {brainTaskTitle && <p className="text-xs leading-relaxed text-ink-lo">After the provider accepts the event, Brain also dates “{brainTaskTitle}” so it leaves the unscheduled rail.</p>}
        {error && <p role="alert" className="text-xs text-negative">{error}</p>}
      </div>
    </Dialog>
  );
}
