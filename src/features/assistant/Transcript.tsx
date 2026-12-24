import { useEffect, useMemo, useState } from 'react';
import { Check, Copy as CopyIcon } from 'lucide-react';

import { BrandMark } from '@/components/icons/BrandMark';
import { Markdown } from '@/components/Markdown';
import { cx } from '@/core/utils/cx';
import type { Item } from '@/features/assistant/core/store';
import { ApprovalCard } from './ApprovalCard';
import { AttachmentChips } from './AttachmentChips';
import { ActivityGroup } from './TranscriptActivity';
import { groupTranscriptItems } from './transcriptGroup';
import { useSmoothText } from './useSmoothText';

function CopyButton({ text, className }: { text: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label="Copy message"
      title="Copy"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          window.setTimeout(() => { setCopied(false); }, 1200);
        });
      }}
      className={cx(
        'press absolute top-full inline-flex h-6 items-center gap-1 rounded-xs px-1.5 text-2xs text-ink-faint',
        'opacity-0 hover:text-ink-hi group-hover:opacity-100 focus-visible:opacity-100',
        className,
      )}
    >
      {copied ? <Check size={11} strokeWidth={2} aria-hidden /> : <CopyIcon size={11} strokeWidth={1.5} aria-hidden />}
      <span>{copied ? 'Copied' : 'Copy'}</span>
    </button>
  );
}

function Reply({ text, live }: { text: string; live: boolean }) {
  const shown = useSmoothText(text, live);
  const writing = live || shown.length < text.length;
  return (
    <li className="surface from-below group relative mt-4 text-sm break-words">
      <div className={writing ? 'chat-writing' : undefined}>
        <Markdown source={shown} />
      </div>
      {!writing && <CopyButton text={text} className="-left-1.5" />}
    </li>
  );
}

type Presence = 'thinking' | 'writing' | 'asking' | 'idle';

const PRESENCE_LABEL: Record<Presence, string> = {
  thinking: 'Thinking',
  writing: '',
  asking: 'Waiting for your answer',
  idle: '',
};

function Elapsed() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => { setSeconds((n) => n + 1); }, 1000);
    return () => { window.clearInterval(timer); };
  }, []);
  return seconds < 4 ? null : <span className="surface tnum text-ink-faint">{String(seconds)}s</span>;
}

/**
 * Brain itself, always at the foot of the conversation. It stays one element for the
 * whole exchange, so it moves down with the text rather than blinking in and out.
 */
function PresenceRow({ presence }: { presence: Presence }) {
  const label = PRESENCE_LABEL[presence];
  return (
    <li className="mt-7 flex h-6 items-center gap-2.5 text-xs text-ink-lo">
      <BrandMark className="h-5 w-auto" thinking={presence === 'thinking'} />
      {label && <span key={label} className="surface">{label}</span>}
      {presence === 'thinking' && <Elapsed />}
    </li>
  );
}

export function Transcript({
  items,
  busy,
  onDecide,
  onApproveAll,
}: {
  items: readonly Item[];
  busy: boolean;
  onDecide: (callId: string, approve: boolean) => void;
  onApproveAll: () => void;
}) {
  const rows = useMemo(() => groupTranscriptItems(items), [items]);
  const last = items.at(-1);
  const writing = last?.kind === 'assistant' && last.live === true;
  const asking = items.some((item) => item.kind === 'change' && (item.state === 'pending' || item.state === 'uncertain'));
  const presence = writing ? 'writing' : busy ? 'thinking' : asking ? 'asking' : 'idle';

  return (
    <ol className="flex flex-col" aria-live="polite">
      {rows.map((row) => {
        if (row.kind === 'activity-group') {
          return <ActivityGroup key={row.key} entries={row.entries} />;
        }
        if (row.kind === 'change-group') {
          return <ApprovalCard key={row.key} entries={row.entries} onDecide={onDecide} onApproveAll={onApproveAll} />;
        }
        const { item } = row;
        if (item.kind === 'assistant') {
          return <Reply key={row.key} text={item.text} live={item.live === true} />;
        }
        return (
          <li
            key={row.key}
            className="surface from-below group relative mt-8 max-w-[86%] self-end first:mt-0"
          >
            <div className="whitespace-pre-wrap break-words rounded-md rounded-br-xs bg-raised px-3.5 py-2 text-sm text-ink-hi">
              {item.attachments && item.attachments.length > 0 && (
                <AttachmentChips items={item.attachments} compact />
              )}
              {item.text}
            </div>
            <CopyButton text={item.text} className="right-0" />
          </li>
        );
      })}
      <PresenceRow presence={presence} />
    </ol>
  );
}
