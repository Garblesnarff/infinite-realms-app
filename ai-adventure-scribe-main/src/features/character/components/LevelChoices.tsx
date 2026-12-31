import React, { useCallback, useEffect, useRef, useState } from 'react';

import { AbilityScorePicker } from './AbilityScorePicker';
import { ClassPickPicker } from './ClassPickPicker';
import { HuntersPreyPicker } from './HuntersPreyPicker';
import { InvocationPicker } from './InvocationPicker';
import { SpellPicker } from './SpellPicker';
import { SubclassPicker } from './SubclassPicker';
import { useHeroChanged } from '../hooks/use-hero-changed';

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
  if (entry.kind === 'hunters-prey') return "choose your Hunter's Prey";
  if (entry.kind === 'invocations') {
    return entry.count === 1
      ? 'learn an Eldritch Invocation'
      : `learn ${entry.count} Eldritch Invocations`;
  }
  if (entry.kind === 'fighting-style') return 'choose your Fighting Style';
  if (entry.kind === 'expertise') {
    return entry.count === 1 ? 'choose a skill for Expertise' : 'choose skills for Expertise';
  }
  if (entry.kind === 'metamagic') return 'choose your Metamagic';
  const noun = entry.kind === 'cantrips' ? 'cantrip' : 'spell';
  return entry.count === 1 ? `learn a new ${noun}` : `learn ${entry.count} new ${noun}s`;
};

const keyOf = (entry: OwedLevelChoice): string => `${entry.kind}-${entry.level}`;

/**
 * #2232: the choices a hero's levels gave and that the player has not made, one at a time. The
 * server says what is owed; nothing owed shows nothing. Used on the table sheet and on the
 * character page.
 */
export const LevelChoices: React.FC<{
  characterId: string;
  onLoad?: (choices: LevelChoicesData) => void;
}> = ({ characterId, onLoad }) => {
  const [choices, setChoices] = useState<LevelChoicesData>();
  /** The key of the open choice, so that a choice which goes away does not open the next one. */
  const [openKey, setOpenKey] = useState<string>();
  /** The choices that the player passed with Later. After the last one they come back, closed. */
  const [passed, setPassed] = useState<string[]>([]);
  const [done, setDone] = useState<string>();
  const [refused, setRefused] = useState<{ key: string; reason: string }>();
  /** Set when the control with the focus goes away; a new object moves the focus one time. */
  const [focus, setFocus] = useState<{ on: 'heading' | 'choose' | 'refusal' }>();
  const heading = useRef<HTMLParagraphElement>(null);
  const chooseButton = useRef<HTMLButtonElement>(null);
  const message = useRef<HTMLParagraphElement>(null);
  const latestLoad = useRef(0);
  const latestOnLoad = useRef(onLoad);
  latestOnLoad.current = onLoad;
  /** After Confirm, where the focus goes when the hero is read again. */
  const focusAfterLoad = useRef<'heading' | 'refusal'>();

  const load = useCallback(async (): Promise<void> => {
    const thisLoad = ++latestLoad.current;
    try {
      const next = await userDataApi.levelChoices(characterId);
      if (thisLoad === latestLoad.current) {
        setChoices(next);
        latestOnLoad.current?.(next);
      }
    } catch (error) {
      logger.warn('Level choices did not load', { characterId, error });
    }
    if (thisLoad === latestLoad.current && focusAfterLoad.current) {
      setFocus({ on: focusAfterLoad.current });
      focusAfterLoad.current = undefined;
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

  useEffect(() => {
    if (!focus) return;
    if (focus.on === 'refusal') {
      // With the picker still open, the picker shows the reason and takes the focus.
      if (message.current?.role === 'alert') message.current.focus();
      return;
    }
    const target = focus.on === 'choose' ? chooseButton.current : heading.current;
    (target ?? message.current)?.focus();
  }, [focus]);

  const owed = choices?.owed ?? [];
  const open = owed.filter((entry) => !passed.includes(keyOf(entry)));
  const next = open[0] ?? owed[0];
  const waiting = open.length - 1;
  const inCombat = choices?.inCombat === true;
  const isOpen = next !== undefined && openKey === keyOf(next) && !inCombat;
  /** The picker shows the reason; when the picker is gone, this section does. */
  const lostRefusal = refused && !(isOpen && refused.key === openKey) ? refused.reason : undefined;

  /** The sheet and this section both read the hero again. */
  const refreshHero = useHeroChanged(characterId);

  const finish = (line: string): void => {
    setDone(line);
    setRefused(undefined);
    setOpenKey(undefined);
    focusAfterLoad.current = 'heading';
    refreshHero();
  };

  const picker = (entry: OwedLevelChoice): React.ReactNode => {
    const key = keyOf(entry);
    const form = {
      characterId,
      level: entry.level,
      refusal: refused?.key === key ? refused.reason : undefined,
      onDone: finish,
      onLater: () => {
        const after = open[1];
        setPassed(after ? [...passed, key] : []);
        setOpenKey(after && keyOf(after));
        setRefused(undefined);
        setFocus({ on: after ? 'heading' : 'choose' });
      },
      onRefused: (reason: string) => {
        setRefused({ key, reason });
        focusAfterLoad.current = 'refusal';
        refreshHero();
      },
    };
    if (entry.kind === 'subclass') {
      return (
        choices?.subclass && (
          <SubclassPicker key={key} {...form} held={entry.held} subclass={choices.subclass} />
        )
      );
    }
    if (entry.kind === 'hunters-prey') {
      return <HuntersPreyPicker key={key} {...form} held={entry.held} />;
    }
    if (entry.kind === 'invocations') {
      const { count, waiting } = entry;
      return <InvocationPicker key={`${key}-${count}`} {...form} count={count} waiting={waiting} />;
    }
    if (
      entry.kind === 'fighting-style' ||
      entry.kind === 'expertise' ||
      entry.kind === 'metamagic'
    ) {
      // The offer in the key: after a part of the picks, the picker starts empty again.
      return <ClassPickPicker key={`${key}-${JSON.stringify(entry)}`} {...form} entry={entry} />;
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
            otherLists={entry.kind === 'spells' && choices?.otherLists}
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
      {(done || lostRefusal) && (
        <p
          ref={message}
          tabIndex={-1}
          role={lostRefusal ? 'alert' : 'status'}
          className={`mt-2 text-sm ${lostRefusal ? 'text-destructive' : 'text-foreground/90'}`}
        >
          {lostRefusal ?? done}
        </p>
      )}
      {next && (
        <section
          aria-label={`Level ${next.level} choice`}
          className="mt-2 rounded-lg border border-infinite-gold/40 p-3"
        >
          <p ref={heading} tabIndex={-1} className="text-sm font-semibold text-foreground">
            Level {next.level} choice: {headline(next)}
          </p>
          {waiting > 0 && (
            <p className="text-sm text-muted-foreground">
              {waiting === 1
                ? 'One more choice waits after this one.'
                : `${waiting} more choices wait after this one.`}
            </p>
          )}
          {isOpen ? (
            picker(next)
          ) : (
            <Button
              ref={chooseButton}
              type="button"
              className="mt-2 min-h-11 w-full max-w-xl"
              disabled={inCombat}
              onClick={() => {
                setRefused(undefined);
                setOpenKey(keyOf(next));
                setFocus({ on: 'heading' });
              }}
            >
              {inCombat ? 'Choose after the fight' : 'Choose'}
            </Button>
          )}
        </section>
      )}
    </>
  );
};
