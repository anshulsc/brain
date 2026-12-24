import type { AiTool } from '@/core/desktop/aiBridge';
import type { Outcome, Snapshot } from './tools';

export interface AssistantToolPlugin {
  /** JSON-schema declaration passed to cloud/local models. */
  readonly declaration: AiTool;
  /** Pure execution handler returning either an immediate result or an approval-gated Change. */
  readonly execute: (input: Record<string, unknown>, snapshot: Snapshot, allowPrivate: boolean) => Outcome;
}

const customTools = new Map<string, AssistantToolPlugin>();

/** Register an extension tool cleanly without editing the core tool switch statement. */
export function registerAssistantTool(plugin: AssistantToolPlugin): () => void {
  customTools.set(plugin.declaration.name, plugin);
  return () => {
    if (customTools.get(plugin.declaration.name) === plugin) {
      customTools.delete(plugin.declaration.name);
    }
  };
}

export function unregisterAssistantTool(name: string): void {
  customTools.delete(name);
}

export function listRegisteredAssistantTools(): AiTool[] {
  return [...customTools.values()].map((entry) => entry.declaration);
}

export function runRegisteredAssistantTool(
  name: string,
  input: Record<string, unknown>,
  snapshot: Snapshot,
  allowPrivate: boolean,
): Outcome | null {
  const plugin = customTools.get(name);
  return plugin ? plugin.execute(input, snapshot, allowPrivate) : null;
}
