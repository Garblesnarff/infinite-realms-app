import React, { useCallback, useEffect, useRef, useState } from 'react';

import { AbilityScorePicker } from './AbilityScorePicker';
import { SpellPicker } from './SpellPicker';
import { SubclassPicker } from './SubclassPicker';

import type {
  LevelChoices as LevelChoicesData,
  OwedLevelChoice,
} from '../../../../shared/level-up-choices';

import { Button } from '@/components/ui/button';
import logger from '@/lib/logger';
import { userDataApi } from '@/services/user-data-api';

const headline = (entry: OwedLevelChoice): string => {
  if (entry.kind === 'subclass') return 'choose your subclass';
  if (entry.kind === 'ability-score') return 'raise your ability scores';
  const noun = entry.kind === 'cantrips' ? 'cantrip' : 'spell';
  return entry.count === 1 ? `learn a new ${noun}` : `learn ${entry.count} new ${noun}s`;
};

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

  const owed = choices?.owed ?? [];
  const next = owed[0];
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

  const picker = (entry: OwedLevelChoice): React.ReactNode => {
    const form = {
      characterId,
      level: entry.level,
      onDone: finish,
      onLater: () => setOpen(false),
      onRefused: refreshHero,
    };
    const key = `${entry.kind}-${entry.level}`;
    if (entry.kind === 'subclass') {
      return (
        choices?.subclass && <SubclassPicker key={key} {...form} subclass={choices.subclass} />
      );
    }
    if (entry.kind !== 'ability-score') {
      const offer = choices?.[entry.kind];
      // The count in the key: after a part of the picks, the picker starts empty again.
      return (
        offer && (
          <SpellPicker
            key={`${key}-${entry.count}`}
            {...form}
            kind={entry.kind}
            count={entry.count}
            offer={offer}
          />
        )
      );
    }
    return (
      choices?.abilityScores && (
        <AbilityScorePicker key={key} {...form} abilityScores={choices.abilityScores} />
      )
    );
  };

  return (
    <>
      {done && (
        <p role="status" className="mt-2 text-sm text-foreground/90">
          {done}
        </p>
      )}
      {next && (
        <section
          aria-label={`Level ${next.level} choice`}
          className="mt-2 rounded-lg border border-infinite-gold/40 p-3"
        >
          <p className="text-sm font-semibold text-foreground">
            From level {next.level}: {headline(next)}
          </p>
          {waiting > 0 && (
            <p className="text-sm text-muted-foreground">
              {waiting === 1
                ? 'One more choice waits after this one.'
                : `${waiting} more choices wait after this one.`}
            </p>
          )}
          {open ? (
            picker(next)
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
