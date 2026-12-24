import { useEffect, useState } from 'react';
import { Bot, Check, Loader2, X } from 'lucide-react';

import { Button } from '@/components/ui/Button';
import { useCreateNode } from '@/core/data/mutations';
import {
  orchestrationBridge,
  type OrchMcpInboxDraft,
} from '@/core/desktop/orchestrationBridge';
import { TYPE_ORDER } from '@/core/domain/nodeMeta';
import { toastError } from '@/core/state/toast';
import { openNode } from '@/core/state/ui';
import type { NodeType } from '@/types/node';

export function McpInboxSection() {
  const [drafts, setDrafts] = useState<OrchMcpInboxDraft[]>([]);
  const [loading, setLoading] = useState(Boolean(window.brainOrch));
  const [busyId, setBusyId] = useState<string | null>(null);
  const createNode = useCreateNode();

  useEffect(() => {
    if (!window.brainOrch) return;
    let active = true;
    void orchestrationBridge().listMcpInbox().then((entries) => {
      if (active) {
        setDrafts(entries);
        setLoading(false);
      }
    }).catch((error: unknown) => {
      if (active) {
        setLoading(false);
        toastError(error instanceof Error ? error.message : 'Could not load MCP proposals.');
      }
    });
    return () => { active = false; };
  }, []);

  const dismiss = async (draftId: string): Promise<boolean> => {
    try {
      await orchestrationBridge().dismissMcpInbox(draftId);
      setDrafts((current) => current.filter((draft) => draft.id !== draftId));
      return true;
    } catch (error) {
      toastError(error instanceof Error ? error.message : 'Could not dismiss proposal.');
      return false;
    }
  };

  const promote = (draft: OrchMcpInboxDraft): void => {
    setBusyId(draft.id);
    const type = (TYPE_ORDER as readonly string[]).includes(draft.type) ? draft.type as NodeType : 'note';
    createNode.mutate({
      type,
      title: draft.title,
      areas: ['craft'],
      tags: Array.from(new Set(['mcp-inbox', ...draft.tags])).slice(0, 12),
      body: draft.body,
    }, {
      onSuccess: (nodeId) => {
        void dismiss(draft.id).then(() => {
          setBusyId(null);
          openNode(nodeId);
        });
      },
      onError: () => {
        setBusyId(null);
        toastError('Could not promote MCP proposal.');
      },
    });
  };

  if (!window.brainOrch || (!loading && drafts.length === 0)) return null;

  return (
    <section aria-labelledby="mcp-inbox-heading" className="mb-8 rounded-md border border-hair bg-inset/40 p-4">
      <div className="mb-3 flex items-center gap-2">
        <Bot size={15} className="text-accent" aria-hidden />
        <div>
          <h2 id="mcp-inbox-heading" className="text-sm font-medium text-ink-hi">Agent Proposals (MCP Inbox)</h2>
          <p className="text-2xs text-ink-faint">Notes proposed by external coding agents.</p>
        </div>
      </div>
      {loading ? (
        <div className="flex items-center gap-2 py-4 text-xs text-ink-faint">
          <Loader2 size={13} className="animate-spin" aria-hidden /> Loading proposals…
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-hair">
          {drafts.map((draft) => (
            <li key={draft.id} className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-medium text-ink-hi">{draft.title}</h3>
                  <span className="rounded-xs bg-raised px-1.5 py-0.5 text-2xs text-ink-faint">{draft.type}</span>
                </div>
                <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-xs text-ink-lo">{draft.body}</p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busyId !== null}
                  onClick={() => { void dismiss(draft.id).finally(() => { setBusyId(null); }); setBusyId(draft.id); }}
                >
                  <X size={12} aria-hidden /> Dismiss
                </Button>
                <Button size="sm" variant="accent" disabled={busyId !== null} onClick={() => { promote(draft); }}>
                  <Check size={12} aria-hidden /> Promote to Node
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
