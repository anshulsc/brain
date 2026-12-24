import { createContext, useContext } from 'react';

import type { useAssistant } from './useAssistant';
import type { useLiveConversation } from './useLiveConversation';

export type VoiceOwner = 'chat' | 'orb';

type Assistant = ReturnType<typeof useAssistant>;
type Conversation = ReturnType<typeof useLiveConversation>;

export interface RuntimeValue {
  assistant: Assistant;
  conversation: Conversation;
  owner: VoiceOwner | null;
  startVoice: (owner: VoiceOwner) => Promise<boolean>;
  stopVoice: (owner?: VoiceOwner) => void;
}

export const AssistantRuntimeContext = createContext<RuntimeValue | null>(null);

export function useAssistantRuntime(): RuntimeValue {
  const value = useContext(AssistantRuntimeContext);
  if (!value) throw new Error('The assistant runtime is missing.');
  return value;
}
