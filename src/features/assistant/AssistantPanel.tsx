import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Bot, History as HistoryIcon, Settings2, SquarePen } from 'lucide-react';

import { BrandMark } from '@/components/icons/BrandMark';
import { HandsFreeIcon } from '@/components/icons/NavIcons';
import { IconButton } from '@/components/ui/Button';
import { AI_PROVIDER_LABEL } from '@/core/desktop/aiBridge';
import { handsFreeBridge } from '@/core/desktop/handsfreeBridge';
import { conversationTitle, useAssistantStore } from '@/features/assistant/core/store';
import { useUi } from '@/core/state/ui';
import { AssistantChat, type AssistantView } from './AssistantChat';
import { AssistantWorkspace, type AssistantWorkspaceTab } from './AssistantWorkspace';
import { useAssistantRuntime } from './runtime';

export interface AssistantPanelProps {
  /** The parent may supply its notebook without coupling the chat workspace to it. */
  notes?: (active: boolean) => ReactNode;
}

/** Mac-only chat and notes, with one persistent conversation and chat-scoped voice ownership. */
export default function AssistantPanel({ notes }: AssistantPanelProps) {
  const open = useUi((state) => state.assistantOpen);
  const closeStore = useUi((state) => state.closeAssistant);
  const { assistant, stopVoice } = useAssistantRuntime();
  const hasItems = useAssistantStore((state) => state.items.length > 0);
  const subject = useAssistantStore((state) => conversationTitle(state.items));
  const busy = useAssistantStore((state) => state.busy);
  const provider = useAssistantStore((state) => state.provider);
  const [view, setView] = useState<AssistantView>('chat');
  const tab = useUi((state) => state.assistantTab);
  const setTab = useUi((state) => state.setAssistantTab);

  const close = useCallback(() => {
    stopVoice('chat');
    closeStore();
  }, [closeStore, stopVoice]);
  useEffect(() => {
    if (!open) stopVoice('chat');
  }, [open, stopVoice]);

  const changeView = (next: AssistantView): void => {
    if (next !== 'chat') stopVoice('chat');
    setView(next);
  };
  const changeTab = (next: AssistantWorkspaceTab): void => {
    if (next !== 'chat') stopVoice('chat');
    setTab(next);
  };
  const newConversation = (): void => {
    stopVoice('chat');
    assistant.reset();
    setView('chat');
  };
  const title =
    view === 'settings'
      ? 'Assistant settings'
      : view === 'history'
        ? 'Conversations'
        : view === 'agents'
          ? 'Agent orchestration'
          : `Ask Brain · ${AI_PROVIDER_LABEL[provider]}`;

  return (
    <AssistantWorkspace
      open={open}
      onClose={close}
      title={title}
      tab={tab}
      onTab={changeTab}
      {...(notes !== undefined ? { notes } : {})}
      heading={
        <span className="flex min-w-0 items-center gap-2.5">
          {/* The transcript shows its own thinking mark; this one covers the other views. */}
          <BrandMark className="h-4.5 w-auto" thinking={busy && (tab !== 'chat' || view !== 'chat')} />
          <span className="font-display text-md leading-none text-ink-hi">Brain</span>
          {(view !== 'chat' || hasItems) && (
            <span key={view} className="surface min-w-0 truncate font-sans text-2xs text-ink-faint">
              {view === 'chat' ? subject : title}
            </span>
          )}
        </span>
      }
      actions={
        <div className="-mr-1 flex items-center gap-0.5">
          <IconButton
            label="New conversation"
            size="sm"
            disabled={!hasItems}
            onClick={newConversation}
          >
            <SquarePen size={14} strokeWidth={1.5} />
          </IconButton>
          <IconButton
            label="Switch to hands-free mode"
            size="sm"
            onClick={() => {
              close();
              void handsFreeBridge()
                .orbMode()
                .catch(() => undefined);
            }}
          >
            <HandsFreeIcon size={15} />
          </IconButton>
          <IconButton
            label={view === 'agents' ? 'Back to the conversation' : 'Agent orchestration'}
            size="sm"
            onClick={() => {
              changeView(view === 'agents' ? 'chat' : 'agents');
            }}
          >
            <Bot size={14} strokeWidth={1.5} />
          </IconButton>
          <IconButton
            label={view === 'history' ? 'Back to the conversation' : 'Past conversations'}
            size="sm"
            onClick={() => {
              changeView(view === 'history' ? 'chat' : 'history');
            }}
          >
            <HistoryIcon size={14} strokeWidth={1.5} />
          </IconButton>
          <IconButton
            label={view === 'settings' ? 'Back to the conversation' : 'Keys, model and thinking'}
            size="sm"
            onClick={() => {
              changeView(view === 'settings' ? 'chat' : 'settings');
            }}
          >
            <Settings2 size={14} strokeWidth={1.5} />
          </IconButton>
        </div>
      }
    >
      <AssistantChat active={open && tab === 'chat'} view={view} onView={changeView} />
    </AssistantWorkspace>
  );
}
