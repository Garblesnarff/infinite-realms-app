/**
 * The volume that the player has set now. A Listen runs over several lines, so each line asks for it
 * when it starts and hears of a change while it plays (#1941).
 */
export interface LiveSound {
  /** 0 when the sound is off. */
  level(): number;
  set(level: number): void;
  /** Called when the sound goes off or comes back. Returns the way to stop listening. */
  onSwitch(listener: () => void): () => void;
}

export function createLiveSound(level: number): LiveSound {
  const listeners = new Set<() => void>();
  return {
    level: () => level,
    set: (next) => {
      const switched = (next === 0) !== (level === 0);
      level = next;
      if (switched) [...listeners].forEach((listener) => listener());
    },
    onSwitch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
