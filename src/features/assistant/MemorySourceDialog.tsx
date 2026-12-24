import { X } from 'lucide-react';

import { Dialog } from '@/components/ui/Dialog';
import { IconButton } from '@/components/ui/Button';
import type { Conversation } from '@/features/assistant/core/store';
import type { Memory } from '@/features/assistant/core/memory';
import { formatRelative } from '@/core/utils/dates';

export function MemorySourceDialog({ memory, conversation, onClose }: { memory: Memory; conversation: Conversation; onClose: () => void }) {
  const exchange = conversation.items.flatMap((item, index) =>
    item.kind === 'user' || item.kind === 'assistant'
      ? [{ id: `${String(index)}-${item.kind}`, role: item.kind === 'user' ? 'You' : 'Assistant', text: item.text }]
      : [],
  );
  return (
    <Dialog
      open
      title="Memory source"
      onClose={onClose}
      headerExtra={<IconButton label="Close memory source" size="sm" onClick={onClose}><X size={15} strokeWidth={1.5} /></IconButton>}
    >
      <div className="flex flex-col gap-4">
        <div className="border-b border-hair pb-3">
          <p className="text-xs text-ink">{memory.text}</p>
          <p className="pt-1 text-2xs text-ink-faint">
            {conversation.title} · {formatRelative(memory.observedAt)} · Read-only source evidence
          </p>
        </div>
        {exchange.length === 0 ? (
          <p className="text-xs text-ink-faint">The saved conversation has no visible exchange.</p>
        ) : (
          <ol className="flex flex-col gap-4">
            {exchange.map((item) => (
              <li key={item.id}>
                <h3 className="pb-1 text-2xs uppercase tracking-[0.14em] text-ink-faint">{item.role}</h3>
                <p className="whitespace-pre-wrap break-words text-sm text-ink">{item.text}</p>
              </li>
            ))}
          </ol>
        )}
        <p className="border-t border-hair pt-3 text-2xs text-ink-faint">
          Visible conversation text only. Tool payloads and model-internal history are not shown. Opening this preview does not change your active conversation.
        </p>
      </div>
    </Dialog>
  );
}
