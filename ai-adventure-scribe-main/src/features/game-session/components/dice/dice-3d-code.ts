/**
 * The 3D dice (three.js and cannon-es, about 150 KB) come with the first roll card, or before it
 * once the story is on the screen (#2357). A roll never waits for them: without them the card
 * shows the number.
 */
import React from 'react';

import type { Dice3DSection } from './Dice3DSection';

import logger from '@/lib/logger';
import { loadChunkQuietly } from '@/routes/chunk-reload';
import { fetchWhenIdle } from '@/routes/early-code';

type Dice3D = typeof Dice3DSection;

let dice: Dice3D | null = null;
let loading: Promise<Dice3D | null> | null = null;

/** Null when the code could not be loaded. The next call tries again. */
export function loadDice3D(): Promise<Dice3D | null> {
  loading ??= loadChunkQuietly(() => import('./Dice3DSection')).then(
    (module) => (dice = module.Dice3DSection),
    (error) => {
      logger.warn('The 3D dice did not load; the roll shows its number', error);
      loading = null;
      return null;
    },
  );
  return loading;
}

/** The 3D dice for a roll card, or null while they are not here. */
export function useDice3D(): Dice3D | null {
  const [ready, setReady] = React.useState<Dice3D | null>(() => dice);
  React.useEffect(() => {
    let mounted = true;
    void loadDice3D().then((loaded) => {
      if (mounted) setReady(() => loaded);
    });
    return () => {
      mounted = false;
    };
  }, []);
  return ready;
}

/** Fetches the 3D dice once the story is on the screen, so the first roll finds them. */
export function useFetchDice3DEarly(storyShown: boolean): void {
  React.useEffect(() => (storyShown ? fetchWhenIdle(loadDice3D) : undefined), [storyShown]);
}
