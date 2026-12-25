/** The conflict prompt of this tab, once sync has started: the player and the dialog find it here. */
import type { ConflictPrompt } from './conflict-prompt';

let prompt: ConflictPrompt | null = null;
const listeners = new Set<() => void>();

export const getConflictPrompt = () => prompt;

export function setConflictPrompt(next: ConflictPrompt | null): void {
  prompt = next;
  for (const listener of listeners) listener();
}

export function subscribeConflictPrompt(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
