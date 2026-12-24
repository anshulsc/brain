import { memo, useMemo, useState } from 'react';
import { BookOpen, Check, CheckCheck, Pencil, Undo2, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';

import { assistantBridge } from '@/core/desktop/aiBridge';
import { useMemory, type Memory } from '@/features/assistant/core/memory';
import { useAssistantStore } from '@/features/assistant/core/store';
import { formatRelative, toIsoDate } from '@/core/utils/dates';
import { currentConflicts } from '@/features/assistant/core/memoryConflicts';
import { IconButton } from '@/components/ui/Button';
import { MemoryEditor } from './MemoryEditor';
import { MemorySourceDialog } from './MemorySourceDialog';

const ORIGIN = { owner: 'You asked to keep this', observed: 'Observed in conversation', inferred: 'Inferred · needs review' } as const;
const HISTORY_STATUS = { superseded: 'Replaced', declined: 'Not accepted' } as const;

function validity(memory: Memory): string {
  if (memory.validFrom && memory.validUntil) return `${memory.validFrom} until ${memory.validUntil} (exclusive)`;
  if (memory.validFrom) return `From ${memory.validFrom}`;
  if (memory.validUntil) return `Before ${memory.validUntil}`;
  return 'No validity dates recorded';
}

function Source({ memory, onPreview }: { memory: Memory; onPreview: (id: string) => void }) {
  const sourceId = memory.source.kind === 'conversation' ? memory.source.conversationId : null;
  const conversation = useAssistantStore((state) => state.conversations.find((chat) => chat.id === sourceId));
  if (memory.source.kind !== 'conversation') {
    return <span className="text-2xs text-ink-faint">{memory.source.kind === 'legacy' ? 'Earlier memory · source not recorded' : 'Edited by you'}</span>;
  }
  return (
    <button
      type="button"
      disabled={!conversation}
      title={conversation ? 'Preview the source conversation' : 'The source conversation is no longer saved'}
      aria-label={`Preview the source conversation for: ${memory.text}`}
      onClick={() => { onPreview(memory.id); }}
      className="inline-flex min-h-6 items-center gap-1 text-left text-2xs text-ink-faint underline decoration-hair underline-offset-2 hover:text-accent disabled:cursor-not-allowed disabled:no-underline disabled:opacity-70"
    >
      <BookOpen size={12} strokeWidth={1.5} aria-hidden /> View source
    </button>
  );
}

function provenance(memory: Memory): string {
  if (memory.status === 'superseded' || memory.status === 'declined') return `${HISTORY_STATUS[memory.status]} · ${memory.origin}`;
  return memory.status === 'active' && memory.origin === 'inferred' ? 'Inferred · accepted by you' : ORIGIN[memory.origin];
}

interface RowProps {
  memory: Memory;
  onPreview: (id: string) => void;
  conflicted: boolean;
  resolvable: boolean;
  resolutionLabel?: string;
}

const MemoryRow = memo(function MemoryRow({
  memory,
  onPreview,
  conflicted,
  resolvable,
  resolutionLabel,
}: RowProps) {
  const { review, resolve, undoResolution, forget } = useMemory(
    useShallow((state) => ({
      review: state.review,
      resolve: state.resolve,
      undoResolution: state.undoResolution,
      forget: state.forget,
    })),
  );
  const [editing, setEditing] = useState(false);
  const historical = memory.status === 'superseded' || memory.status === 'declined';
  return (
    <li className="border-b border-hair py-2.5 last:border-0">
      <div className="flex items-start gap-2">
        <div className="min-w-0 grow">
          <p className="break-words text-xs text-ink">{memory.text}</p>
          <p className="pt-1 text-2xs text-ink-faint">
            {memory.topic ?? 'Topic not recorded'} · {provenance(memory)} · {formatRelative(memory.observedAt)}
          </p>
          <p className="pt-0.5 text-2xs text-ink-faint">
            {validity(memory)} · {memory.lastConfirmedAt === null ? 'No confirmation recorded' : `Confirmed ${formatRelative(memory.lastConfirmedAt)}`}
          </p>
        </div>
        {!historical && (
          <div className="flex shrink-0 items-center">
            {conflicted && (
              <IconButton size="sm" label={`Keep this memory in current recall: ${memory.text}`} onClick={() => { resolve(memory.id); }}>
                <CheckCheck size={13} strokeWidth={1.5} />
              </IconButton>
            )}
            {resolvable && (
              <IconButton size="sm" label={`Undo conflict resolution: ${memory.text}`} onClick={() => { undoResolution(memory.id); }}>
                <Undo2 size={13} strokeWidth={1.5} />
              </IconButton>
            )}
            {memory.status === 'pending' && (
              <IconButton size="sm" label={`Accept inferred memory: ${memory.text}`} onClick={() => { review(memory.id, true); }}>
                <Check size={13} strokeWidth={1.5} />
              </IconButton>
            )}
            <IconButton size="sm" label={`Correct memory: ${memory.text}`} onClick={() => { setEditing((value) => !value); }}>
              <Pencil size={13} strokeWidth={1.5} />
            </IconButton>
            <IconButton
              size="sm"
              label={`${memory.status === 'pending' ? 'Dismiss suggestion' : 'Forget'}: ${memory.text}`}
              onClick={() => {
                if (memory.status === 'pending') review(memory.id, false);
                else forget(memory.id);
              }}
            >
              <X size={13} strokeWidth={1.5} />
            </IconButton>
          </div>
        )}
      </div>
      <div className="mt-1"><Source memory={memory} onPreview={onPreview} /></div>
      {editing && !historical && <MemoryEditor memory={memory} onClose={() => { setEditing(false); }} />}
      {memory.replaces && !historical && <p className="text-2xs text-ink-faint">Corrects memory {memory.replaces}.</p>}
      {resolutionLabel && <p className="text-2xs text-ink-faint">Owner selected: {resolutionLabel}</p>}
    </li>
  );
});

export function MemoryList() {
  const { memories, notes, storageError, clear } = useMemory(
    useShallow((state) => ({
      memories: state.memories,
      notes: state.notes,
      storageError: state.storageError,
      clear: state.clear,
    })),
  );
  const [historyOpen, setHistoryOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);

  const byId = useMemo(() => {
    const map = new Map<string, Memory>();
    for (const memory of memories) map.set(memory.id, memory);
    return map;
  }, [memories]);

  const sourceMemory = previewId !== null ? (byId.get(previewId) ?? null) : null;
  const sourceConversationId = sourceMemory?.source.kind === 'conversation' ? sourceMemory.source.conversationId : null;
  const sourceConversation = useAssistantStore((state) =>
    sourceConversationId ? state.conversations.find((conversation) => conversation.id === sourceConversationId) : undefined,
  );

  const { current, history, pending, conflictedIds, resolvableIds } = useMemo(() => {
    const cur: Memory[] = [];
    const hist: Memory[] = [];
    let pendingCount = 0;
    const resolvable = new Set<string>();
    for (const memory of memories) {
      if (memory.status === 'active' || memory.status === 'pending') {
        cur.push(memory);
        if (memory.status === 'pending') pendingCount += 1;
      } else {
        hist.push(memory);
        if (memory.status === 'superseded' && memory.resolution) {
          resolvable.add(memory.resolution.selectedId);
        }
      }
    }
    const conflicts = currentConflicts(memories, toIsoDate(new Date()));
    const conflicted = new Set<string>();
    for (const conflict of conflicts) {
      for (const m of conflict.memories) conflicted.add(m.id);
    }
    return { current: cur, history: hist, pending: pendingCount, conflictedIds: conflicted, resolvableIds: resolvable };
  }, [memories]);

  const row = (memory: Memory) => {
    const resolutionLabel = memory.resolution
      ? (byId.get(memory.resolution.selectedId)?.text ?? memory.resolution.selectedId)
      : undefined;
    return (
      <MemoryRow
        key={memory.id}
        memory={memory}
        onPreview={setPreviewId}
        conflicted={conflictedIds.has(memory.id)}
        resolvable={resolvableIds.has(memory.id)}
        {...(resolutionLabel !== undefined ? { resolutionLabel } : {})}
      />
    );
  };
  return (
    <section aria-labelledby="memory-h" className="flex flex-col gap-2 border-t border-hair pt-4">
      <div className="flex items-baseline justify-between gap-3">
        <h3 id="memory-h" className="text-2xs uppercase tracking-[0.14em] text-ink-lo">Memory{pending > 0 ? ` · ${String(pending)} to review` : ''}</h3>
        {memories.length > 0 && (
          <button type="button" onClick={() => {
            if (confirmClear) clear();
            setConfirmClear((value) => !value);
          }} className="min-h-6 text-2xs text-ink-faint transition-colors hover:text-negative">
            {confirmClear ? 'Confirm forget everything' : 'Forget everything'}
          </button>
        )}
      </div>
      {storageError && <p role="alert" className="text-xs text-negative">{storageError}</p>}
      {current.length === 0 ? (
        <p className="text-xs text-ink-faint">No current memories. Ask the assistant to remember a fact, or tell it a lasting preference.</p>
      ) : (
        <ul>
          {current.slice(0, showAll ? undefined : 12).map(row)}
        </ul>
      )}
      {current.length > 12 && (
        <button type="button" className="self-start text-2xs text-ink-faint hover:text-accent" onClick={() => { setShowAll((value) => !value); }}>
          {showAll ? 'Show fewer' : `Show all ${String(current.length)} current memories`}
        </button>
      )}
      {history.length > 0 && (
        <div>
          <button type="button" className="min-h-6 text-2xs text-ink-faint hover:text-accent" aria-expanded={historyOpen} onClick={() => { setHistoryOpen((value) => !value); }}>
            {historyOpen ? 'Hide' : 'Show'} earlier versions ({String(history.length)})
          </button>
          {historyOpen && <ul>{history.map(row)}</ul>}
        </div>
      )}
      <p className="text-2xs text-ink-faint">Kept only on this Mac. Relevant memories go to your chosen provider when recalled, not with every request. Inferences need your acceptance; conflicts are resolved by you, with alternatives and undo kept in history. Secrets are refused.</p>
      <div className="flex items-baseline justify-between gap-3 pt-3">
        <h3 className="text-2xs uppercase tracking-[0.14em] text-ink-lo">Its notebook</h3>
        <button type="button" onClick={() => { void assistantBridge().notes({ op: 'reveal' }); }} className="text-2xs text-ink-faint hover:text-accent">Show the files</button>
      </div>
      {notes.length === 0 ? (
        <p className="text-xs text-ink-faint">Empty. The assistant writes markdown files here about you and how to work for you.</p>
      ) : (
        <ul>
          {notes.map((note) => (
            <li key={note.name} className="flex items-baseline justify-between gap-3 py-1 text-xs">
              <span className="min-w-0 truncate text-ink">{note.title || note.name}</span>
              <span className="shrink-0 font-mono text-2xs text-ink-faint">{note.name}.md</span>
            </li>
          ))}
        </ul>
      )}
      {sourceMemory && sourceConversation && (
        <MemorySourceDialog memory={sourceMemory} conversation={sourceConversation} onClose={() => { setPreviewId(null); }} />
      )}
    </section>
  );
}
