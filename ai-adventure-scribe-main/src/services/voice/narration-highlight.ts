import { useEffect, useState } from 'react';

/** The narration segment whose audio is playing. Speech synthesis does not publish this. */
export type NarrationHighlight = { index: number; text: string } | null;

let current: NarrationHighlight = null;
const listeners = new Set<(highlight: NarrationHighlight) => void>();

const publish = (highlight: NarrationHighlight): void => {
  current = highlight;
  listeners.forEach((listener) => listener(highlight));
};

export const setNarrationHighlight = (index: number, text: string): void => {
  publish({ index, text });
};

export const clearNarrationHighlight = (): void => {
  if (current === null) return;
  publish(null);
};

export const readNarrationHighlight = (): NarrationHighlight => current;

export const resetNarrationHighlightForTests = (): void => {
  current = null;
  listeners.clear();
};

export const useNarrationHighlight = (): NarrationHighlight => {
  const [highlight, setHighlight] = useState<NarrationHighlight>(current);

  useEffect(() => {
    listeners.add(setHighlight);
    setHighlight(current);
    return () => {
      listeners.delete(setHighlight);
    };
  }, []);

  return highlight;
};
