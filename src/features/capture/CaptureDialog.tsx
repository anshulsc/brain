import { useState } from 'react';
import { CornerDownLeft } from 'lucide-react';

import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { Textarea } from '@/components/ui/Field';
import { RecognisedBadge } from '@/features/links/LinkBadge';
import { useCreateCapture, useDeleteCapture } from '@/core/data/mutations';
import { extractUrl, recogniseLink } from '@/core/domain/links';
import { haptic, toastError, toastUndo } from '@/core/state/toast';
import { useUi } from '@/core/state/ui';

/**
 * Under three seconds, keystroke to closed (memory/reports/delivery-history.md Phase 2).
 *
 * That budget is why this asks for nothing but text. No type picker, no area
 * picker, no "are you sure" — a thought that has to be classified before it can
 * be written down is a thought that gets lost. Classification happens later, in
 * triage, where it is cheap because the thought is already safe.
 *
 * The one thing it does infer is a URL, because that is free: paste a link and
 * the recogniser names it back so you can see the paste landed.
 *
 * The box is a separate component mounted only while open, so its draft is
 * seeded by `useState` on mount rather than reset by an effect afterwards.
 */
export function CaptureDialog() {
  const open = useUi((s) => s.captureOpen);
  const prefill = useUi((s) => s.capturePrefill);
  const close = useUi((s) => s.closeCapture);

  if (!open) return null;
  return (
    <Dialog open onClose={close} title="Capture">
      <CaptureBox prefill={prefill} onDone={close} />
    </Dialog>
  );
}

function CaptureBox({ prefill, onDone }: { prefill: string; onDone: () => void }) {
  const [text, setText] = useState(prefill);
  const create = useCreateCapture();
  const remove = useDeleteCapture();

  const link = recogniseLink(extractUrl(text));

  const submit = () => {
    const body = text.trim();
    if (!body) {
      onDone();
      return;
    }
    const url = extractUrl(body);
    create.mutate(
      { text: body, ...(url ? { url } : {}) },
      {
        onSuccess: (id) => {
          haptic();
          toastUndo('Captured', () => {
            remove.mutate(id);
          });
        },
        onError: () => {
          toastError('Could not save that — it will retry when you are back online');
        },
      },
    );
    // Closed immediately, not on the write resolving: the write is optimistic
    // and offline-safe, so waiting would only add latency to the fast path.
    onDone();
  };

  return (
    <div className="flex flex-col gap-3">
      <Textarea
        value={text}
        rows={3}
        autoFocus
        placeholder="What is it?"
        aria-label="Capture"
        className="min-h-[96px] text-md"
        onChange={(e) => { setText(e.target.value); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        }}
      />
      {link && (
        <div className="flex items-center gap-2">
          <RecognisedBadge link={link} size="sm" />
          <span className="text-2xs text-ink-faint">recognised</span>
        </div>
      )}
      <div className="flex items-center justify-between gap-3">
        <p className="text-2xs text-ink-faint">Type it and go. Sorting it out is a separate job.</p>
        <Button variant="accent" size="sm" onClick={submit}>
          Save
          <CornerDownLeft size={12} strokeWidth={1.5} />
        </Button>
      </div>
    </div>
  );
}
