import { useMemo, useRef, useState } from 'react';
import { isSameDay } from 'date-fns';
import { CalendarPlus, ChevronLeft, ChevronRight, Plus, RefreshCw } from 'lucide-react';
import { Button, IconButton } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { ErrorState, SkeletonRows } from '@/components/ui/Feedback';
import { useCalendar } from '@/features/calendar/lib/useCalendar';
import { calendarBridge, calendarError, type CalendarDraft, type CalendarEvent, type CalendarMutation, type CalendarWriteScope } from '@/core/desktop/calendarBridge';
import { draftFromEvent, newEventDraft, rangeFor, rangeTitle, shiftCursor, type CalendarView } from '@/features/calendar/lib/time';
import { EventEditor } from '@/features/calendar/EventEditor';
import { EventDetails, MutationReview } from '@/features/calendar/CalendarDialogs';
import { AgendaView } from '@/features/calendar/AgendaView';
import { MonthView } from '@/features/calendar/MonthView';
import { CalendarConnections } from '@/features/calendar/CalendarConnections';
import { CalendarSidebar, type BrainOverlayVisibility } from '@/features/calendar/CalendarSidebar';
import { TimeGrid } from '@/features/calendar/TimeGrid';
import { calendarEntries, isPlan, taskEventDraft, type CalendarEntry } from '@/features/calendar/lib/entries';
import { getUnscheduledTasks, projectCalendarOverlay } from '@/core/domain/calendarOverlay';
import { useEvents, useNodes } from '@/core/data/queries';
import { useUpdateNode } from '@/core/data/mutations';
import { openNode } from '@/core/state/ui';
import { toIsoDate } from '@/core/utils/dates';
import { cx } from '@/core/utils/cx';
import { motionTiming, prefersStill } from '@/core/utils/motion';
import type { BrainNode } from '@/types/node';

const VIEWS: readonly CalendarView[] = ['week', 'day', 'month', 'agenda'];

type EditorState = {
  draft: CalendarDraft;
  event: CalendarEvent | null;
  scope: CalendarWriteScope;
  task?: BrainNode;
};

type ReviewState = {
  mutation: CalendarMutation;
  calendarName: string;
  task?: BrainNode;
};

function defaultScheduleTime(cursor: Date): Date {
  const start = new Date(cursor);
  if (isSameDay(cursor, new Date())) {
    const now = new Date();
    start.setHours(now.getHours() + 1, 0, 0, 0);
  } else {
    start.setHours(9, 0, 0, 0);
  }
  return start;
}

export default function Calendar() {
  const desktop = import.meta.env.VITE_DESKTOP === 'true';
  const nodes = useNodes();
  const updateNode = useUpdateNode();
  const [view, setView] = useState<CalendarView>('week');
  const [cursor, setCursor] = useState(() => new Date());
  const range = useMemo(() => rangeFor(cursor, view), [cursor, view]);
  const brainEvents = useEvents({ since: toIsoDate(range.start) });
  const { snapshot, loading, refreshing, error, refresh, apply, setSnapshot } = useCalendar(range, desktop);
  const [visibility, setVisibility] = useState<BrainOverlayVisibility>({ deadlines: true, rituals: true, sessions: true });
  const [selected, setSelected] = useState<CalendarEvent | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [review, setReview] = useState<ReviewState | null>(null);
  const [busy, setBusy] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);

  const calendars = useMemo(() => snapshot?.calendars ?? [], [snapshot]);
  const nativeEvents = useMemo(() => snapshot?.events ?? [], [snapshot]);
  const writable = calendars.filter((calendar) => !calendar.readOnly);
  const defaultCalendar = writable.find((item) => item.primary && item.visible) ?? writable.find((item) => item.visible) ?? writable[0];
  const canSchedule = desktop && defaultCalendar !== undefined;
  const unscheduled = useMemo(() => getUnscheduledTasks(nodes.data), [nodes.data]);
  const overlay = useMemo(() => projectCalendarOverlay(nodes.data, range, {
    events: brainEvents.data,
    filter: {
      tasks: visibility.deadlines,
      deadlines: visibility.deadlines,
      milestones: visibility.deadlines,
      rituals: visibility.rituals,
      sessions: visibility.sessions,
    },
  }), [brainEvents.data, nodes.data, range, visibility]);
  const entries = useMemo(() => calendarEntries(nativeEvents, overlay, calendars), [calendars, nativeEvents, overlay]);
  const title = rangeTitle(cursor, view);

  const openEntry = (entry: CalendarEntry): void => {
    if (entry.source === 'native') setSelected(entry.event);
    else if (entry.item.nodeId) openNode(entry.item.nodeId);
  };

  // The page slides the way time goes.
  const stage = useRef<HTMLDivElement>(null);
  const move = (direction: -1 | 1): void => {
    setCursor((date) => shiftCursor(date, view, direction));
    if (!prefersStill()) stage.current?.animate([{ opacity: 0.3, translate: `${String(direction * 20)}px 0` }, { opacity: 1, translate: '0 0' }], motionTiming());
  };

  const create = (at: Date): void => {
    if (!defaultCalendar) return;
    setSelected(null);
    setEditor({ draft: newEventDraft(defaultCalendar.id, defaultCalendar.provider, at), event: null, scope: 'this' });
  };

  const scheduleTask = (task: BrainNode, at = defaultScheduleTime(cursor)): void => {
    if (!defaultCalendar) return;
    setSelected(null);
    setEditor({ draft: taskEventDraft(task, defaultCalendar, at), event: null, scope: 'this', task });
  };

  const scheduleTaskById = (taskId: string, at: Date): void => {
    const task = unscheduled.find((item) => item.id === taskId);
    if (task) scheduleTask(task, at);
  };

  const showReview = async (mutation: CalendarMutation, task?: BrainNode): Promise<void> => {
    setBusy(true);
    setReviewError(null);
    try {
      const preview = await calendarBridge().preview(mutation);
      setReview({ mutation: preview.mutation, calendarName: preview.calendarName, ...(task ? { task } : {}) });
    } catch (reason) {
      setReviewError(calendarError(reason));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (): Promise<void> => {
    if (!review) return;
    const approved = review;
    setBusy(true);
    setReviewError(null);
    try {
      await apply(approved.mutation);
    } catch (reason) {
      setReviewError(calendarError(reason));
      setBusy(false);
      return;
    }

    setReview(null);
    setEditor(null);
    setSelected(null);
    if (approved.task && approved.mutation.kind === 'create') {
      try {
        await updateNode.mutateAsync({
          id: approved.task.id,
          type: approved.task.type,
          patch: {},
          dates: { dueAt: new Date(approved.mutation.draft.start) },
        });
      } catch {
        setReviewError('The time-block was created, but Brain could not date the task. Open the task and set its due date to remove it from the unscheduled rail.');
      }
    }
    setBusy(false);
  };

  const showCalendar = async (key: string, visible: boolean): Promise<void> => {
    try {
      const next = await calendarBridge().setVisible(key, visible);
      setSnapshot((current) => current ? { ...current, calendars: next } : current);
      await refresh();
    } catch (reason) {
      setReviewError(calendarError(reason));
    }
  };

  const openDay = (day: Date): void => {
    setCursor(day);
    setView('day');
  };
  // The weekly plan is the same every week, so it is drawn only where hours are.
  const dated = useMemo(() => entries.filter((entry) => !isPlan(entry)), [entries]);
  const shared = { cursor, entries: dated, onOpen: openEntry, onDay: openDay };

  if (nodes.error) {
    return <div className="mx-auto max-w-(--content-max) p-8"><ErrorState message={nodes.error.message} /></div>;
  }

  return (
    <div className="flex min-h-dvh min-w-0 flex-col px-5 pb-6 pt-[calc(var(--titlebar-h)+20px)] md:px-8 xl:h-dvh xl:min-h-0">
      <header className="mx-auto flex w-full max-w-(--content-max) shrink-0 flex-wrap items-center gap-x-4 gap-y-3 pb-4">
        <h1 className="font-display text-xl leading-tight text-ink-hi">{title}</h1>
        <div className="flex items-center">
          <IconButton size="sm" label="Previous period" onClick={() => { move(-1); }}><ChevronLeft size={16} aria-hidden /></IconButton>
          <Button size="sm" variant="ghost" onClick={() => { setCursor(new Date()); }}>Today</Button>
          <IconButton size="sm" label="Next period" onClick={() => { move(1); }}><ChevronRight size={16} aria-hidden /></IconButton>
        </div>
        <div className="flex flex-wrap items-center gap-2 md:ml-auto">
          {desktop && calendars.length > 0 && <IconButton size="sm" label={refreshing ? 'Refreshing calendars' : 'Refresh calendars'} disabled={refreshing} onClick={() => { void refresh(); }}><RefreshCw size={14} className={refreshing ? 'animate-spin' : undefined} aria-hidden /></IconButton>}
          <div className="glide relative flex items-center gap-1 rounded-sm border border-hair bg-inset p-1" role="group" aria-label="Calendar view">
            {VIEWS.map((item) => <button key={item} type="button" aria-pressed={view === item} onClick={() => { setView(item); }} className={cx('h-7 rounded-xs px-3 text-xs capitalize', view === item ? 'bg-raised text-ink-hi' : 'text-ink-lo hover:text-ink-hi')}>{item}</button>)}
          </div>
          {desktop && (calendars.length > 0 || loading
            ? <Button variant="accent" onClick={() => { create(defaultScheduleTime(cursor)); }} disabled={!defaultCalendar || busy}><Plus size={15} aria-hidden /> New event</Button>
            : <Button variant="accent" onClick={() => { setConnecting(true); }}><CalendarPlus size={15} aria-hidden /> Connect a calendar</Button>)}
        </div>
        {snapshot && snapshot.warnings.length > 0 && <div role="alert" className="w-full rounded-sm border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">{snapshot.warnings.join(' · ')}</div>}
        {(error || (reviewError && !review && !editor && !selected)) && <p role="alert" className="w-full text-xs text-negative">{reviewError ?? error}</p>}
      </header>

      <div className="mx-auto grid w-full max-w-(--content-max) min-h-0 grow gap-6 xl:grid-cols-[minmax(0,1fr)_248px]">
        <div ref={stage} className="flex min-h-0 min-w-0 flex-col">
          {!nodes.hydrated || (desktop && loading && !snapshot)
            ? <SkeletonRows rows={10} />
            : view === 'week' || view === 'day'
              ? <TimeGrid {...shared} entries={entries} {...(canSchedule ? { onCreate: create, onScheduleTask: scheduleTaskById } : {})} view={view} />
              : view === 'month'
                ? <MonthView {...shared} />
                : <AgendaView {...shared} />}
        </div>
        <CalendarSidebar
          cursor={cursor}
          view={view}
          entries={dated}
          calendars={calendars}
          visibility={visibility}
          tasks={unscheduled}
          onPick={setCursor}
          onOpen={openEntry}
          onCalendar={(key, visible) => { void showCalendar(key, visible); }}
          onVisibilityChange={setVisibility}
          onOpenTask={(task) => { openNode(task.id); }}
          {...(desktop ? { onConnect: () => { setConnecting(true); } } : {})}
          {...(canSchedule ? { onSchedule: scheduleTask } : {})}
        />
      </div>

      {desktop && !loading && calendars.length > 0 && writable.length === 0 && <p className="pt-3 text-center text-xs text-ink-lo">All calendars are read-only. Connect a writable account to create events or time-block tasks.</p>}
      {!desktop && <p className="pt-3 text-center text-2xs text-ink-faint">Brain dates work here. Connect Google and Apple Calendar in the Mac app to add native events and time-blocks.</p>}

      {connecting && <Dialog open title="Calendar accounts" onClose={() => { setConnecting(false); }}><CalendarConnections compact onChange={() => { void refresh(); }} /></Dialog>}
      {selected && <EventDetails event={selected} busy={busy} error={reviewError} onClose={() => { setSelected(null); setReviewError(null); }} onEdit={() => { setEditor({ draft: draftFromEvent(selected), event: selected, scope: 'this' }); }} onDelete={(scope) => { void showReview({ kind: 'delete', event: selected, scope }); }} />}
      {editor && <EventEditor initial={editor} calendars={calendars} busy={busy} problem={reviewError} onClose={() => { setEditor(null); setReviewError(null); }} onReview={({ draft, event, scope }) => { void showReview(event ? { kind: 'update', event, draft, scope } : { kind: 'create', draft }, editor.task); }} />}
      {review && <MutationReview mutation={review.mutation} calendarName={review.calendarName} brainTaskTitle={review.task?.title} busy={busy} error={reviewError} onClose={() => { if (!busy) setReview(null); }} onConfirm={() => { void confirm(); }} />}
    </div>
  );
}
