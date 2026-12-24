import type { HandsFreeState, HandsFreeStatus } from '@shared/ipc/handsfree';
import type { VoiceState } from '@/features/assistant/useVoice';
import type { Item } from './store';

export const isSleepCommand = (text: string): boolean =>
  /^(?:stop|stop listening|go to sleep)[.!?]?$/i.test(text.trim());

export interface HandsFreeProjection {
  active: boolean;
  voice: VoiceState;
  level: number;
  /** The owner's words while they are being transcribed. */
  heard: string;
  output: string;
  error: string | null;
  awaiting: boolean;
  items: readonly Item[];
}

export function projectHandsFree({ active, voice, level, heard, output, error, awaiting, items }: HandsFreeProjection): HandsFreeState {
  const approvals = items.flatMap((item) =>
    awaiting && item.kind === 'change' && item.state === 'pending'
      ? [{ callId: item.call.id, verb: item.card.verb, title: item.card.title, rows: item.card.rows, preview: null, voice: item.change.kind === 'calendar' }]
      : [],
  );
  const activity = items.findLast((item) => item.kind === 'activity');
  const activityNote = activity?.kind === 'activity' ? activity.note : '';
  const awake = active && voice !== 'idle' && !error;
  let status: HandsFreeStatus = 'idle';
  if (error) status = 'error';
  else if (awake && approvals.length > 0) status = 'approval';
  else if (awake) status = voice === 'transcribing' ? 'listening' : voice;

  const captions: Record<HandsFreeStatus, string> = {
    idle: 'Talk to Brain',
    connecting: 'Waking up…',
    listening: 'Listening',
    thinking: 'Thinking…',
    acting: activityNote || 'Using Brain…',
    speaking: 'Brain',
    approval: approvals.length === 1 ? 'One change needs approval' : `${String(approvals.length)} changes need approval`,
    error: 'Hands-free stopped',
  };
  const details: Record<HandsFreeStatus, string> = {
    idle: 'Tap the orb or press ⌃⌥J',
    connecting: 'Starting Gemini Live',
    listening: 'Speak naturally. Say “stop” when you’re done.',
    thinking: 'Working on your request',
    acting: 'You can keep watching here or get on with something else.',
    speaking: '',
    approval: approvals[0]?.voice === true
      ? 'Listening for “Approve this event” or “Decline this event”. Buttons work too.'
      : 'Nothing is written until you approve it. Voice approval is intentionally off.',
    error: error ?? '',
  };
  return {
    active: awake,
    status,
    level: Math.min(1, Math.max(0, level * 6)),
    caption: captions[status],
    detail: details[status],
    heard: awake ? heard : '',
    reply: awake ? output : '',
    error,
    approvals,
  };
}
