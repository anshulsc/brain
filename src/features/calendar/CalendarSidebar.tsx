import type { ReactNode } from 'react';
import { format } from 'date-fns';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import type { CalendarSource } from '@/core/desktop/calendarBridge';
import { MiniMonth } from '@/features/calendar/MiniMonth';
import { UpNext } from '@/features/calendar/UpNext';
import { BRAIN_TASK_DRAG, type CalendarEntry } from '@/features/calendar/lib/entries';
import type { CalendarView } from '@/features/calendar/lib/time';
import type { BrainNode } from '@/types/node';

export interface BrainOverlayVisibility {
  deadlines: boolean;
  rituals: boolean;
  sessions: boolean;
}

const LAYERS: readonly [keyof BrainOverlayVisibility, string][] = [
  ['deadlines', 'Tasks and deadlines'],
  ['rituals', 'Weekly plan'],
  ['sessions', 'Focus sessions'],
];

/** A swatch that is also the switch: filled when shown, hollow when hidden. */
function Layer({ on, color, label, note, onChange }: { on: boolean; color: string; label: string; note?: string; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} onClick={() => { onChange(!on); }} className="-mx-2 flex min-h-7 items-center gap-2.5 rounded-xs px-2 text-left text-xs hover:bg-raised">
      <span aria-hidden className="grid size-3.5 shrink-0 place-items-center rounded-[4px] border-[1.5px] text-void transition-colors duration-(--duration-micro)" style={{ borderColor: color, backgroundColor: on ? color : 'transparent' }}>{on && <Check size={10} strokeWidth={3.5} />}</span>
      <span className={on ? 'min-w-0 grow truncate text-ink' : 'min-w-0 grow truncate text-ink-faint'}>{label}</span>
      {note && <span className="shrink-0 text-2xs text-ink-faint">{note}</span>}
    </button>
  );
}

function Section({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <h2 className="mb-1.5 flex items-baseline justify-between text-xs text-ink-lo">{title}{extra}</h2>
      <div className="flex flex-col">{children}</div>
    </section>
  );
}

export function CalendarSidebar({ cursor, view, entries, calendars, visibility, tasks, onPick, onOpen, onCalendar, onVisibilityChange, onConnect, onOpenTask, onSchedule }: {
  cursor: Date;
  view: CalendarView;
  entries: readonly CalendarEntry[];
  calendars: readonly CalendarSource[];
  visibility: BrainOverlayVisibility;
  tasks: readonly BrainNode[];
  onPick: (day: Date) => void;
  onOpen: (entry: CalendarEntry) => void;
  onCalendar: (key: string, visible: boolean) => void;
  onVisibilityChange: (next: BrainOverlayVisibility) => void;
  /** Absent on the web, where calendars cannot be connected. */
  onConnect?: () => void;
  onOpenTask: (task: BrainNode) => void;
  /** Absent until there is a calendar to write to. */
  onSchedule?: (task: BrainNode) => void;
}) {
  const accounts = [...new Set(calendars.map((calendar) => calendar.account))];
  return (
    <aside className="flex min-h-0 flex-col gap-6 pb-2 xl:overflow-y-auto xl:px-2" aria-label="Calendar controls">
      <MiniMonth key={format(cursor, 'yyyy-MM')} cursor={cursor} view={view} onPick={onPick} />
      <UpNext entries={entries} onOpen={onOpen} />

      {accounts.map((account) => (
        <Section key={account} title={account}>
          {calendars.filter((calendar) => calendar.account === account).map((calendar) => (
            <Layer key={calendar.key} on={calendar.visible} color={calendar.color ?? 'var(--color-ink-faint)'} label={calendar.name} {...(calendar.readOnly ? { note: 'Read only' } : {})} onChange={(visible) => { onCalendar(calendar.key, visible); }} />
          ))}
        </Section>
      ))}

      <Section title="Brain">
        {LAYERS.map(([id, label]) => <Layer key={id} on={visibility[id]} color="var(--color-ink-lo)" label={label} onChange={(on) => { onVisibilityChange({ ...visibility, [id]: on }); }} />)}
        {onConnect && calendars.length > 0 && <button type="button" onClick={onConnect} className="mt-1.5 min-h-7 self-start text-2xs text-ink-faint hover:text-accent">Add or change accounts</button>}
      </Section>

      <Section title="Tasks without a date" extra={<span className="tabular-nums">{tasks.length}</span>}>
        {tasks.length === 0 ? <p className="text-xs text-ink-faint">Every open task has a date.</p> : tasks.map((task) => (
          <div
            key={task.id}
            draggable={onSchedule !== undefined}
            onDragStart={(event) => {
              event.dataTransfer.setData(BRAIN_TASK_DRAG, task.id);
              event.dataTransfer.effectAllowed = 'copy';
            }}
            className="group -mx-2 flex min-h-8 items-center gap-2.5 rounded-xs px-2 hover:bg-raised"
          >
            <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: `var(--color-area-${task.areas[0] ?? 'admin'})` }} />
            <button type="button" onClick={() => { onOpenTask(task); }} className="min-w-0 grow truncate py-1.5 text-left text-xs text-ink">{task.title}</button>
            {onSchedule && <Button size="sm" variant="ghost" onClick={() => { onSchedule(task); }}>Plan</Button>}
          </div>
        ))}
        {onSchedule && tasks.length > 0 && <p className="mt-1.5 text-2xs text-ink-faint">Drag one onto the grid, or press Plan.</p>}
      </Section>
    </aside>
  );
}
