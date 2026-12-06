import { useSyncExternalStore } from 'react';

/**
 * #1883: whether the fight board in the left rail is open at full size. The rail
 * (GameLeftPanel) and the plaque's "Open fight board" (GameMainContent) are separate trees, so
 * the flag lives here, as the open region map does in story-map-state.ts.
 */
let expanded = false;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function setFightBoardExpanded(next: boolean): void {
  if (expanded === next) return;
  expanded = next;
  listeners.forEach((listener) => listener());
}

export function useFightBoardExpanded(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => expanded,
    () => false,
  );
}
