import React, { useCallback, useEffect, useRef, useState } from 'react';

import { AbilityScorePicker } from './AbilityScorePicker';

import type { LevelChoices as LevelChoicesData } from '../../../../shared/level-up-choices';

import { Button } from '@/components/ui/button';
import logger from '@/lib/logger';
import { userDataApi } from '@/services/user-data-api';

/**
 * #2232: the choices a hero's levels gave and that the player has not made, one at a time. The
 * server says what is owed; nothing owed shows nothing. Used on the table sheet and on the
 * character page.
 */
export const LevelChoices: React.FC<{ characterId: string }> = ({ characterId }) => {
  const [choices, setChoices] = useState<LevelChoicesData>();
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<string>();
  const latestLoad = useRef(0);

  const load = useCallback(async (): Promise<void> => {
    const thisLoad = ++latestLoad.current;
    try {
      const next = await userDataApi.levelChoices(characterId);
      if (thisLoad === latestLoad.current) setChoices(next);
    } catch (error) {
      logger.warn('Level choices did not load', { characterId, error });
    }
  }, [characterId]);

  useEffect(() => {
    void load();
    window.addEventListener('character-state-updated', load);
    return () => {
      latestLoad.current += 1;
      window.removeEventListener('character-state-updated', load);
    };
  }, [load]);

  const owed = (choices?.owed ?? []).filter((entry) => entry.kind === 'ability-score');
  const next = owed[0];
  const abilityScores = choices?.abilityScores;
  const waiting = owed.length - 1;

  /** The sheet and this section both read the hero again. */
  const refreshHero = (): void => {
    window.dispatchEvent(new CustomEvent('character-state-updated'));
  };

  const finish = (line: string): void => {
    setDone(line);
    setOpen(false);
    refreshHero();
  };

  return (
    <>
      {done && (
        <p role="status" className="mt-2 text-sm text-foreground/90">
          {done}
        </p>
      )}
      {next && abilityScores && (
        <section
          aria-label={`Level ${next.level} choice`}
          className="mt-2 rounded-lg border border-infinite-gold/40 p-3"
        >
          <p className="text-sm font-semibold text-foreground">
            From level {next.level}: raise your ability scores
          </p>
          {waiting > 0 && (
            <p className="text-sm text-muted-foreground">
              {waiting === 1
                ? 'One more choice waits after this one.'
                : `${waiting} more choices wait after this one.`}
            </p>
          )}
          {open ? (
            <AbilityScorePicker
              key={next.level}
              characterId={characterId}
              level={next.level}
              abilityScores={abilityScores}
              onDone={finish}
              onLater={() => setOpen(false)}
              onRefused={refreshHero}
            />
          ) : (
            <Button
              type="button"
              className="mt-2 min-h-11 w-full max-w-xl"
              onClick={() => setOpen(true)}
            >
              Choose
            </Button>
          )}
        </section>
      )}
    </>
  );
};
