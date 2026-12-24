import { Trash2 } from 'lucide-react';

import { IconButton } from '@/components/ui/Button';
import { Empty } from '@/components/ui/Feedback';
import { AI_PROVIDER_LABEL } from '@/core/desktop/aiBridge';
import type { Conversation } from '@/features/assistant/core/store';
import { formatRelative } from '@/core/utils/dates';
import { cx } from '@/core/utils/cx';

/** Past conversations, kept on this Mac. Opening one picks it up where it stopped. */
export function History({
  conversations,
  currentId,
  onOpen,
  onRemove,
}: {
  conversations: readonly Conversation[];
  currentId: string;
  onOpen: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  if (conversations.length === 0) return <Empty title="No conversations yet." />;
  return (
    <ul className="flex flex-col -mx-2">
      {conversations.map((conversation) => (
        <li key={conversation.id} className="group flex items-center gap-1 rounded-xs hover:bg-raised">
          <button
            type="button"
            onClick={() => { onOpen(conversation.id); }}
            className="grow min-w-0 flex flex-col gap-0.5 px-2 py-2 text-left"
          >
            <span className={cx('truncate text-sm', conversation.id === currentId ? 'text-accent' : 'text-ink-hi')}>
              {conversation.title}
            </span>
            <span className="text-2xs text-ink-faint">
              {formatRelative(conversation.updatedAt)} · {AI_PROVIDER_LABEL[conversation.provider]} ·{' '}
              {conversation.items.filter((item) => item.kind === 'user').length} asked
            </span>
          </button>
          <IconButton
            label={`Delete “${conversation.title}”`}
            size="sm"
            className="mr-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
            onClick={() => { onRemove(conversation.id); }}
          >
            <Trash2 size={13} strokeWidth={1.5} />
          </IconButton>
        </li>
      ))}
    </ul>
  );
}
