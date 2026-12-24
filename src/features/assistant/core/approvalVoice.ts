import type { Item } from './store';
import type { ChangeCard } from './tools';

export function pendingVoiceCalendar(items: readonly Item[]): Extract<Item, { kind: 'change' }> | null {
  const pending = items.find((item) => item.kind === 'change' && item.state === 'pending');
  return pending?.kind === 'change' && pending.change.kind === 'calendar' ? pending : null;
}

export function calendarVoiceDecision(text: string, hasActiveCalendarApproval: boolean): boolean | null {
  if (!hasActiveCalendarApproval) return null;
  const normalized = text.trim().replace(/\s+/g, ' ');
  if (/^(?:approve|confirm)(?: this| the)?(?: calendar)?(?: event| change| deletion)?[.!?]?$/i.test(normalized)) return true;
  if (/^(?:decline|reject|cancel|skip)(?: this| the)?(?: calendar)?(?: event| change| deletion)?[.!?]?$/i.test(normalized)) return false;
  return null;
}

export function speakCalendarApproval(card: ChangeCard): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const summary = card.rows
    .filter(([label]) => label === 'calendar' || label === 'when' || label === 'location')
    .map(([label, value]) => `${label}: ${value}`)
    .join('. ');
  const prompt = `${card.verb}. ${card.title}. ${summary}. Say “Approve this event” or “Decline this event”.`;
  window.speechSynthesis.speak(new SpeechSynthesisUtterance(prompt));
}

export function stopApprovalSpeech(): void {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
}
