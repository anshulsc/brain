import { Notification } from 'electron';
import type { OrchEvent, OrchRun } from '../../../shared/ipc/orchestration.js';

const runStatuses = new Map<string, OrchRun['status']>();
let muted = false;

export function setOrchestrationNotificationsMuted(next: boolean): boolean {
  muted = next;
  return muted;
}

export function handleOrchestrationNotification(event: OrchEvent, run: OrchRun | null, focused: boolean): void {
  if (muted || focused || !Notification.isSupported()) return;
  if (event.kind === 'gate-opened') {
    new Notification({ title: 'Agent approval required', body: 'A Brain agent is waiting for a decision.' }).show();
    return;
  }
  if (event.kind !== 'run-updated') return;
  const previous = runStatuses.get(event.runId);
  if (!run) {
    runStatuses.delete(event.runId);
    return;
  }
  runStatuses.set(event.runId, run.status);
  if (previous === 'active' && run.status !== 'active') {
    new Notification({
      title: run.status === 'completed' ? 'Agent run completed' : 'Agent run needs attention',
      body: run.objective.slice(0, 180),
    }).show();
  }
}
