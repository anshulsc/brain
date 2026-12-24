import { useMemo, useState } from 'react';
import { Check, Trash2 } from 'lucide-react';

import { Button, IconButton } from '@/components/ui/Button';
import { Fold } from '@/components/ui/Fold';
import { Input, Select } from '@/components/ui/Field';
import { AreaDot, AreaPicker } from '@/components/ui/Chip';
import { RecognisedBadge } from '@/features/links/LinkBadge';
import { useDeleteCapture, usePromoteCapture, useSetCaptureTriaged } from '@/core/data/mutations';
import { extractUrl, recogniseLink, titleFromLink, type RecognisedLink } from '@/core/domain/links';
import { openNode } from '@/core/state/ui';
import { leaves } from '@/core/utils/motion';
import { haptic, toastError, toastUndo } from '@/core/state/toast';
import { TYPE_META, TYPE_ORDER } from '@/core/domain/nodeMeta';
import { formatRelative } from '@/core/utils/dates';
import type { AreaId, NodeType } from '@/types/node';
import type { Capture } from '@/types/event';

/**
 * One captured line, on its way to becoming something. Type, areas, promote —
 * three decisions, all reachable by keyboard, all pre-guessed where the text
 * gives us a reason to guess.
 *
 * The guess is never silent: it is shown as a selected control the owner can
 * overrule in one keystroke. A wrong guess he cannot see is worse than no guess.
 */
export function TriageRow({ capture }: { capture: Capture }) {
  const link = useMemo(
    () => recogniseLink(capture.url ?? extractUrl(capture.text)),
    [capture.url, capture.text],
  );

  const guessedType: NodeType =
    (capture.guessedType as NodeType | undefined) ?? link?.source?.nodeType ?? (link ? 'link' : 'task');

  const [open, setOpen] = useState(false);
  const [type, setType] = useState<NodeType>(guessedType);
  const [areas, setAreas] = useState<AreaId[]>(capture.guessedAreas ?? []);
  const [title, setTitle] = useState(() => cleanTitle(capture.text, link));

  const promote = usePromoteCapture();
  const setTriaged = useSetCaptureTriaged();
  const remove = useDeleteCapture();

  const commit = () => {
    const trimmed = title.trim();
    if (!trimmed) return;
    promote.mutate(
      {
        captureId: capture.id,
        node: {
          type,
          title: trimmed,
          areas: areas.length ? areas : ['admin'],
          ...(link ? { url: link.clean } : {}),
          ...(link?.source && type === 'link'
            ? { fields: { kind: link.source.kind, platform: link.source.label } }
            : {}),
        },
      },
      {
        onSuccess: (id) => {
          haptic();
          toastUndo('Promoted', () => {
            setTriaged.mutate({ id: capture.id, triaged: false });
            openNode(id);
          });
        },
        onError: () => { toastError('Could not promote that'); },
      },
    );
  };

  return (
    <li ref={leaves} className="surface border-b border-hair last:border-0 py-1.5">
      <div className="flex items-center gap-3 min-h-8">
        {areas[0] ? <AreaDot area={areas[0]} size={5} /> : <span className="size-[5px] shrink-0 rounded-full border border-hair" />}

        <button
          type="button"
          onClick={() => { setOpen((o) => !o); }}
          aria-expanded={open}
          className="truncate text-sm text-ink-hi grow text-left hover:text-accent transition-colors duration-(--duration-micro)"
        >
          {capture.text}
        </button>

        {link && <RecognisedBadge link={link} size="sm" showDetail={false} />}

        <span className="shrink-0 text-2xs text-ink-faint hidden sm:block">
          {formatRelative(capture.createdAt)}
        </span>

        <IconButton
          label="Discard"
          size="sm"
          className="shrink-0 hover:text-negative"
          onClick={() => {
            remove.mutate(capture.id, {
              onError: () => { toastError('Could not discard'); },
            });
          }}
        >
          <Trash2 size={12} strokeWidth={1.5} />
        </IconButton>

        <IconButton
          label="Triaged, no node"
          size="sm"
          className="shrink-0"
          onClick={() => {
            setTriaged.mutate(
              { id: capture.id, triaged: true },
              {
                onSuccess: () => {
                  toastUndo('Cleared', () => {
                    setTriaged.mutate({ id: capture.id, triaged: false });
                  });
                },
              },
            );
          }}
        >
          <Check size={13} strokeWidth={1.5} />
        </IconButton>
      </div>

      <Fold open={open}>
        <div className="flex flex-col gap-3 rounded-xs border border-hair bg-inset p-3 mt-2">
          <Input
            value={title}
            aria-label="Title"
            onChange={(e) => { setTitle(e.target.value); }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commit();
              }
            }}
          />

          <div className="flex flex-wrap items-center gap-2">
            <Select
              options={TYPE_ORDER}
              value={type}
              aria-label="Type"
              className="h-7 text-2xs w-40"
              onChange={(e) => { setType(e.target.value as NodeType); }}
            />
            <span className="text-2xs text-ink-faint">{TYPE_META[type].label}</span>
          </div>

          <AreaPicker value={areas} onChange={setAreas} />

          <div className="flex items-center gap-2">
            <Button size="sm" variant="accent" onClick={commit} disabled={promote.isPending}>
              Make a {TYPE_META[type].label.toLowerCase()}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setOpen(false); }}>
              Later
            </Button>
          </div>
        </div>
      </Fold>
    </li>
  );
}

/**
 * The captured text minus the URL it contained — a title reading
 * "read this https://…" is a title nobody scans.
 *
 * When the capture was *only* a URL, stripping it leaves nothing, so the link's
 * own slug supplies the name instead of falling back to the raw address.
 */
function cleanTitle(text: string, link: RecognisedLink | null): string {
  const stripped = link ? text.replace(link.url, '').trim() : text.trim();
  if (stripped) return stripped.replace(/\s+/g, ' ').slice(0, 200);
  return link ? titleFromLink(link) : text.trim();
}
