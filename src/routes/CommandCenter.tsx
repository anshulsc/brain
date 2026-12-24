import { useMemo } from 'react';
import { format } from 'date-fns';
import { Bot, Inbox, MessageSquare, Plus, Search } from 'lucide-react';
import { Link } from 'react-router-dom';

import { useCaptures, useEdges, useEvents, useNodes } from '@/core/data/queries';
import { useCreateNode, useUpdateNode } from '@/core/data/mutations';
import { Empty, ErrorState, SkeletonRows } from '@/components/ui/Feedback';
import { AreaBar } from '@/components/ui/AreaBar';
import { Button } from '@/components/ui/Button';
import { ShortcutCombo } from '@/components/ui/Chip';
import { NodeRow } from '@/features/nodes/NodeRow';
import { TriageRow } from '@/features/capture/TriageRow';
import { TodayStrip } from '@/features/habits/TodayStrip';
import { MorningPrompt } from '@/features/morning/MorningPrompt';
import { DailyJournalButton, type DailyJournalCommit } from '@/features/daily/DailyJournal';
import { TodayAgendaCard } from '@/features/today/TodayAgendaCard';
import { QuickLog } from '@/features/health/QuickLog';
import { SiblingStats } from '@/features/siblings/SiblingStats';
import { eventWindowStart } from '@/core/domain/events';
import { downloadExport } from '@/core/data/export';
import { openAssistant, openCapture } from '@/core/state/ui';
import { useToday } from '@/hooks/useNow';
import { useListMotion } from '@/hooks/useListMotion';
import { toastError } from '@/core/state/toast';
import { AREA_IDS, type AreaId } from '@/types/node';

/**
 * DESIGN.md §7. Not a grid of KPI cards — a single editorial column: today's date
 * large in the serif, one line of prose stating the state of things, then the
 * lists. No chart above the fold.
 */
export default function CommandCenter() {
  const recentRows = useListMotion<HTMLUListElement>();
  const waitingRows = useListMotion<HTMLUListElement>();
  const nodes = useNodes();
  const captures = useCaptures({ untriagedOnly: true });
  const edges = useEdges();
  const createNode = useCreateNode();
  const updateNode = useUpdateNode();
  // One window, one listener — the strip, the heatmaps and the timeline all
  // read the same 90 days (lib/events.ts).
  const events = useEvents({ since: eventWindowStart() });

  const habits = useMemo(() => nodes.data.filter((n) => n.type === 'habit'), [nodes.data]);

  const loading = !nodes.hydrated || !captures.hydrated;
  const today = new Date(`${useToday()}T12:00:00`);

  const areaCounts = useMemo(() => {
    const counts = new Map<AreaId, number>();
    for (const n of nodes.data) for (const a of n.areas) counts.set(a, (counts.get(a) ?? 0) + 1);
    return AREA_IDS.map((id) => ({ id, count: counts.get(id) ?? 0 })).filter((a) => a.count > 0);
  }, [nodes.data]);

  const recent = nodes.data.slice(0, 8);
  const maxArea = Math.max(1, ...areaCounts.map((a) => a.count));

  const commitDailyJournal = async ({ existing, draft, body }: DailyJournalCommit): Promise<string> => {
    if (existing) {
      await updateNode.mutateAsync({
        id: existing.id,
        type: existing.type,
        patch: { summary: draft.summary, body },
      });
      return existing.id;
    }
    return createNode.mutateAsync({
      id: draft.id,
      type: draft.type,
      title: draft.title,
      areas: draft.areas,
      tags: draft.tags,
      summary: draft.summary,
      body,
    });
  };

  if (nodes.error) {
    return (
      <div className="mx-auto max-w-(--content-max) px-6 md:px-10 py-10">
        <ErrorState message={nodes.error.message} />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-(--content-max) px-6 md:px-10 py-10 md:py-14">
      <header className="flex flex-col gap-3 mb-12 animate-rise">
        <p className="text-2xs uppercase tracking-[0.14em] text-ink-lo">{format(today, 'EEEE')}</p>
        <h1 className="font-display text-3xl leading-[0.95]">{format(today, 'd MMMM')}</h1>
        <p className="text-sm text-ink-lo prose-col">
          {stateOfThings(nodes.data.length, edges.data.length, captures.data.length, loading)}
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => { openCapture(); }}
            className="press inline-flex h-7.5 items-center gap-2 rounded-sm border border-hair bg-inset/70 px-2.5 text-xs text-ink-hi hover:border-soft hover:bg-raised"
          >
            <Plus size={13} className="text-ink-lo" aria-hidden />
            <span>Capture</span>
            <ShortcutCombo keys={['C']} compact />
          </button>
          <DailyJournalButton nodes={nodes.data} events={events.data} onCommit={commitDailyJournal} />
          <button
            type="button"
            onClick={() => {
              window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
            }}
            className="press inline-flex h-7.5 items-center gap-2 rounded-sm border border-hair bg-inset/70 px-2.5 text-xs text-ink-lo hover:border-soft hover:bg-raised hover:text-ink-hi"
          >
            <Search size={12} aria-hidden />
            <span>Jump</span>
            <ShortcutCombo keys={['⌘', 'K']} compact />
          </button>
          {import.meta.env.VITE_DESKTOP === 'true' && (
            <>
              <button
                type="button"
                onClick={() => { openAssistant(); }}
                className="press inline-flex h-7.5 items-center gap-2 rounded-sm border border-hair bg-inset/70 px-2.5 text-xs text-ink-lo hover:border-soft hover:bg-raised hover:text-ink-hi"
              >
                <MessageSquare size={12} aria-hidden />
                <span>Ask Brain</span>
                <ShortcutCombo keys={['⌘', 'J']} compact />
              </button>
              <Link
                to="/agents"
                className="press inline-flex h-7.5 items-center gap-2 rounded-sm border border-hair bg-inset/70 px-2.5 text-xs text-ink-lo hover:border-soft hover:bg-raised hover:text-ink-hi"
              >
                <Bot size={13} aria-hidden />
                <span>Agent Studio</span>
                <ShortcutCombo keys={['G', 'O']} compact />
              </Link>
            </>
          )}
        </div>
      </header>

      <div className="grid gap-14 lg:grid-cols-[1fr_280px] lg:gap-16">
        <div className="flex flex-col gap-14 min-w-0">
          <MorningPrompt nodes={nodes.data} events={events.data} />

          <TodayAgendaCard nodes={nodes.data} hydrated={nodes.hydrated} />

          {habits.length > 0 && <TodayStrip habits={habits} events={events.data} />}

          <section aria-labelledby="recent-h" className="flex flex-col gap-4">
            <div className="flex items-baseline justify-between gap-4 border-b border-hair pb-2">
              <h2 id="recent-h" className="text-2xs uppercase tracking-[0.14em] text-ink-lo">
                Recently touched
              </h2>
              <Link
                to="/library"
                className="text-2xs text-ink-faint hover:text-accent transition-colors duration-(--duration-micro)"
              >
                All {nodes.data.length} →
              </Link>
            </div>
            {loading ? (
              <SkeletonRows rows={6} />
            ) : recent.length === 0 ? (
              <Empty title="Nothing here yet." />
            ) : (
              <ul ref={recentRows} className="flex flex-col">
                {recent.map((n) => (
                  <NodeRow key={n.id} node={n} />
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="inbox-h" className="flex flex-col gap-4">
            <div className="flex items-baseline justify-between gap-4 border-b border-hair pb-2">
              <h2 id="inbox-h" className="text-2xs uppercase tracking-[0.14em] text-ink-lo">
                Untriaged
              </h2>
              {captures.data.length > 0 && (
                <Link
                  to="/inbox"
                  className="text-2xs text-ink-faint hover:text-accent transition-colors duration-(--duration-micro)"
                >
                  Sort all {captures.data.length} →
                </Link>
              )}
            </div>
            {loading ? (
              <SkeletonRows rows={3} />
            ) : captures.data.length === 0 ? (
              <Empty
                icon={<Inbox strokeWidth={1.5} />}
                title="Nothing waiting."
                action={
                  <Button size="sm" variant="ghost" onClick={() => { openCapture(); }}>
                    Capture a thought
                  </Button>
                }
              />
            ) : (
              <ul ref={waitingRows} className="flex flex-col">
                {captures.data.slice(0, 5).map((c) => (
                  <TriageRow key={c.id} capture={c} />
                ))}
              </ul>
            )}
          </section>
        </div>

        {/* Area distribution — a bar per area in that area's own pigment. The only
            chart on this screen, and it sits beside the column, not above it. */}
        <aside className="flex flex-col gap-10 lg:sticky lg:top-14 lg:self-start">
          <QuickLog events={events.data} />

          <div className="flex flex-col gap-4">
          <h2 className="text-2xs uppercase tracking-[0.14em] text-ink-lo border-b border-hair pb-2">
            By area
          </h2>
          {loading ? (
            <SkeletonRows rows={5} />
          ) : (
            <ul className="flex flex-col gap-2.5">
              {areaCounts.map(({ id, count }) => (
                <AreaBar key={id} area={id} count={count} max={maxArea} />
              ))}
            </ul>
          )}

          <Button
            className="mt-2 self-start"
            size="sm"
            onClick={() => {
              downloadExport().catch(() => {
                toastError('Export failed');
              });
            }}
          >
            Export everything
          </Button>
          </div>

          {/* Vault's and the gym's numbers. Brain does not own either — it shows
              them and links out (ADR 0002 §F4, §F5). */}
          <SiblingStats />
        </aside>
      </div>
    </div>
  );
}

/** One sentence of prose, not a row of stat tiles. It has to read like a sentence
 *  at every count, including zero. */
function stateOfThings(
  nodeCount: number,
  edgeCount: number,
  untriaged: number,
  loading: boolean,
): string {
  if (loading) return 'Reading…';
  if (nodeCount === 0 && untriaged === 0) return 'Nothing here yet. Press C to capture a thought.';
  const parts: string[] = [
    nodeCount === 1 ? 'One thing' : `${String(nodeCount)} things`,
    edgeCount === 1 ? 'one connection' : `${String(edgeCount)} connections`,
  ];
  if (untriaged > 0) {
    parts.push(untriaged === 1 ? 'one waiting to be triaged' : `${String(untriaged)} to triage`);
  }
  return `${parts.join(', ')}.`;
}
