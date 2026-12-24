/**
 * The layout worker — a thin shell around `createSimSession`, which holds all
 * the logic and is exercised directly by the tests. This file only knows how
 * to talk to `self`.
 */
import { createSimSession, type WorkerIn, type WorkerOut } from './simulationSession';

// lib.dom types `self` as the window; inside a module worker the global is a
// dedicated-worker scope. Nothing else in the app touches `self`, so the
// shape it needs is declared here and the cast stays local to this file.
interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerIn>) => void) | null;
  postMessage: (message: WorkerOut, transfer: Transferable[]) => void;
}
const ctx = self as unknown as WorkerScope;

const session = createSimSession((msg) => {
  ctx.postMessage(msg, [msg.positions.buffer]);
});

ctx.onmessage = (event) => {
  session.handle(event.data);
};
