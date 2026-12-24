import { useState } from 'react';
import { addDays, differenceInCalendarDays, format, formatISO } from 'date-fns';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { Checkbox, Field, Input, Textarea } from '@/components/ui/Field';
import type { CalendarDraft, CalendarEvent, CalendarRecurrence, CalendarSource, CalendarWriteScope } from '@/core/desktop/calendarBridge';
import { RepeatScope } from '@/features/calendar/RepeatScope';
import { dayAfter, dayKey, lastDay } from '@/features/calendar/lib/time';

interface EditorValue {
  draft: CalendarDraft;
  event: CalendarEvent | null;
  scope: CalendarWriteScope;
}

interface Props {
  initial: EditorValue;
  calendars: readonly CalendarSource[];
  busy: boolean;
  /** Why the provider refused the last attempt. */
  problem: string | null;
  onClose: () => void;
  onReview: (value: EditorValue) => void;
}

const RECURRENCES = ['none', 'preserve', 'daily', 'weekly', 'monthly', 'yearly'] as const;
const REMINDER_MINUTES = [0, 5, 10, 15, 30, 60, 1440];

export function EventEditor({ initial, calendars, busy, problem, onClose, onReview }: Props) {
  const [draft, setDraft] = useState(initial.draft);
  const [scope, setScope] = useState(initial.scope);
  const [untitled, setUntitled] = useState(false);
  const writable = calendars.filter((calendar) => !calendar.readOnly);
  const chosen = calendars.find((calendar) => calendar.provider === draft.provider && calendar.id === draft.calendarId);
  const patch = (next: Partial<CalendarDraft>): void => { setDraft((current) => ({ ...current, ...next })); };
  const timedValue = (value: string): string => format(new Date(value), "yyyy-MM-dd'T'HH:mm");
  const ordered = draft.allDay ? draft.start < draft.end : Date.parse(draft.start) < Date.parse(draft.end);

  // A half-typed date arrives as an empty value; the last complete one stays until it is whole.
  const changeStart = (value: string): void => {
    if (!value) return;
    if (draft.allDay) {
      const days = differenceInCalendarDays(new Date(`${draft.end}T12:00:00`), new Date(`${draft.start}T12:00:00`));
      patch({ start: value, end: dayKey(addDays(new Date(`${value}T12:00:00`), Math.max(1, days))) });
      return;
    }
    const start = new Date(value);
    const length = Date.parse(draft.end) - Date.parse(draft.start);
    patch({ start: formatISO(start), end: formatISO(new Date(start.getTime() + (length > 0 ? length : 3_600_000))) });
  };
  const changeEnd = (value: string): void => {
    if (value) patch({ end: draft.allDay ? dayAfter(value) : formatISO(new Date(value)) });
  };

  const allDayChange = (checked: boolean): void => {
    if (checked) {
      // The last day with any of the event in it; ending at midnight does not count.
      patch({ allDay: true, start: dayKey(new Date(draft.start)), end: dayAfter(dayKey(new Date(Date.parse(draft.end) - 1))) });
      return;
    }
    const start = new Date(`${draft.start}T09:00:00`);
    const end = new Date(`${lastDay(draft.end)}T10:00:00`);
    patch({ allDay: false, start: formatISO(start), end: formatISO(end) });
  };

  const submit = (): void => {
    if (!draft.title.trim()) {
      setUntitled(true);
      return;
    }
    onReview({ draft: { ...draft, title: draft.title.trim() }, event: initial.event, scope });
  };

  return (
    <Dialog
      open
      title={initial.event ? 'Edit event' : 'New event'}
      onClose={onClose}
      footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="accent" onClick={submit} disabled={busy || !ordered}>Review {initial.event ? 'changes' : 'event'}</Button></>}
    >
      <div className="flex flex-col gap-4">
        <Field label="Title" error={untitled ? 'Give the event a title.' : undefined}>
          {(field) => <Input {...field} data-autofocus value={draft.title} onChange={(event) => { patch({ title: event.target.value }); setUntitled(false); }} />}
        </Field>
        <Checkbox checked={draft.allDay} label="All day" onChange={allDayChange} />
        <div className="grid grid-cols-2 gap-3">
          <Field label="Starts">
            {(field) => <Input {...field} type={draft.allDay ? 'date' : 'datetime-local'} value={draft.allDay ? draft.start : timedValue(draft.start)} onChange={(event) => { changeStart(event.target.value); }} />}
          </Field>
          <Field label={draft.allDay ? 'Last day' : 'Ends'} error={ordered ? undefined : 'Must be after the start.'}>
            {(field) => <Input {...field} type={draft.allDay ? 'date' : 'datetime-local'} value={draft.allDay ? lastDay(draft.end) : timedValue(draft.end)} onChange={(event) => { changeEnd(event.target.value); }} />}
          </Field>
        </div>
        <div className="grid grid-cols-2 items-start gap-3">
          <Field label="Calendar" {...(initial.event ? { hint: 'Events cannot move between calendars.' } : {})}>
            {(field) => (
              <select {...field} className="h-9 w-full rounded-xs border border-hair bg-inset px-2.5 text-sm text-ink-hi" value={chosen?.key ?? ''} disabled={initial.event !== null} onChange={(event) => {
                const next = writable.find((calendar) => calendar.key === event.target.value);
                if (next) patch({ provider: next.provider, calendarId: next.id });
              }}>
                {writable.map((calendar) => <option key={calendar.key} value={calendar.key}>{calendar.name} · {calendar.account}</option>)}
              </select>
            )}
          </Field>
          <Field label="Reminder">
            {(field) => (
              <select {...field} className="h-9 w-full rounded-xs border border-hair bg-inset px-2.5 text-sm text-ink-hi" value={draft.reminderMinutes === undefined ? 'default' : draft.reminderMinutes === null ? 'none' : String(draft.reminderMinutes)} onChange={(event) => {
                const value = event.target.value;
                if (value === 'default') {
                  setDraft((current) => {
                    const next = { ...current };
                    delete next.reminderMinutes;
                    return next;
                  });
                } else patch({ reminderMinutes: value === 'none' ? null : Number(value) });
              }}>
                <option value="default">{initial.event ? 'As it is' : 'Calendar’s default'}</option>
                <option value="none">No reminder</option>
                {draft.reminderMinutes !== undefined && draft.reminderMinutes !== null && !REMINDER_MINUTES.includes(draft.reminderMinutes) && <option value={draft.reminderMinutes}>{String(draft.reminderMinutes)} minutes before</option>}
                {REMINDER_MINUTES.map((minutes) => <option key={minutes} value={minutes}>{minutes === 0 ? 'At start' : minutes === 1440 ? '1 day before' : `${String(minutes)} minutes before`}</option>)}
              </select>
            )}
          </Field>
          <Field label="Repeats">
            {(field) => (
              <select {...field} className="h-9 w-full rounded-xs border border-hair bg-inset px-2.5 text-sm text-ink-hi" value={draft.keepRecurrence ? 'preserve' : draft.recurrence ?? 'none'} onChange={(event) => {
                const value = event.target.value;
                if (value === 'preserve') patch({ keepRecurrence: true });
                else patch({ recurrence: value === 'none' ? null : value as CalendarRecurrence, keepRecurrence: false });
              }}>
                {RECURRENCES.filter((value) => value !== 'preserve' || draft.keepRecurrence).map((value) => <option key={value} value={value}>{value === 'preserve' ? 'Keep existing schedule' : value === 'none' ? 'Does not repeat' : `Every ${value === 'daily' ? 'day' : value === 'weekly' ? 'week' : value === 'monthly' ? 'month' : 'year'}`}</option>)}
              </select>
            )}
          </Field>
          {!draft.allDay && (
            <Field label="Time zone" hint="Decides when repeats fall. The times above are this Mac’s.">
              {(field) => <Input {...field} value={draft.timeZone} onChange={(event) => { patch({ timeZone: event.target.value }); }} />}
            </Field>
          )}
        </div>
        {initial.event && initial.draft.keepRecurrence && (
          <RepeatScope label="Apply changes to" provider={draft.provider} value={scope} onChange={setScope} />
        )}
        <Field label="Location">
          {(field) => <Input {...field} value={draft.location} onChange={(event) => { patch({ location: event.target.value }); }} />}
        </Field>
        <Field label="Notes">
          {(field) => <Textarea {...field} value={draft.notes} onChange={(event) => { patch({ notes: event.target.value }); }} />}
        </Field>
        {problem && <p role="alert" className="text-xs text-negative">{problem}</p>}
      </div>
    </Dialog>
  );
}
