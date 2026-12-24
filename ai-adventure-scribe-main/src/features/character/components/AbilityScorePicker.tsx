import React, { useState } from 'react';

import { abilityModifier } from '../../../../shared/ability-modifier';
import {
  ABILITY_SCORE_CAP,
  abilityScoreIncreaseError,
  type LevelChoices,
} from '../../../../shared/level-up-choices';
import { SRD_ABILITY_NAMES, type SrdAbilityName } from '../../../../shared/srd-class-data';

import { Button } from '@/components/ui/button';
import { userDataApi } from '@/services/user-data-api';

const title = (ability: SrdAbilityName): string => ability[0].toUpperCase() + ability.slice(1);
const signed = (modifier: number): string => (modifier < 0 ? `${modifier}` : `+${modifier}`);

/** #2232: +2 to one ability score or +1 to two, with the result shown before the player confirms. */
export const AbilityScorePicker: React.FC<{
  characterId: string;
  level: number;
  abilityScores: NonNullable<LevelChoices['abilityScores']>;
  onDone: (line: string) => void;
  onLater: () => void;
  onRefused: () => void;
}> = ({ characterId, level, abilityScores, onDone, onLater, onRefused }) => {
  const { scores, constitutionHitPoints } = abilityScores;
  /** 2 = +2 to one score; 1 = +1 to two scores. */
  const [amount, setAmount] = useState<1 | 2>(2);
  const [picked, setPicked] = useState<SrdAbilityName[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const increases = Object.fromEntries(picked.map((ability) => [ability, amount]));
  const ready = abilityScoreIncreaseError(scores, increases) === null;
  const hitPoints = picked.includes('constitution') ? constitutionHitPoints[amount - 1] : 0;

  const setMode = (next: 1 | 2): void => {
    setAmount(next);
    setPicked([]);
  };
  const toggle = (ability: SrdAbilityName): void => {
    setPicked((current) => {
      if (current.includes(ability)) return current.filter((entry) => entry !== ability);
      // A pick past the limit replaces the oldest one.
      return [...current, ability].slice(amount === 2 ? -1 : -2);
    });
  };

  const confirm = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      const { raised, hitPointsGained } = await userDataApi.makeLevelChoice(characterId, {
        kind: 'ability-score',
        level,
        increases,
      });
      // The server's scores, not the ones this screen loaded: another tab may have changed them.
      const lines = picked.map((ability) => `${title(ability)} is now ${raised[ability]}`);
      onDone(
        `${lines.join('. ')}.${hitPointsGained > 0 ? ` You gain ${hitPointsGained} hit points.` : ''}`,
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The choice was not saved');
      setBusy(false);
      onRefused();
    }
  };

  return (
    <div className="mt-2 max-w-xl">
      <p className="mb-2 text-sm text-foreground/90">
        Add 2 to one ability score, or add 1 to two of them. No score can pass {ABILITY_SCORE_CAP}.
      </p>
      <div role="group" aria-label="How to raise" className="grid grid-cols-2 gap-2">
        {([2, 1] as const).map((option) => (
          <Button
            key={option}
            type="button"
            variant={amount === option ? 'default' : 'outline'}
            className="min-h-11 px-2"
            aria-pressed={amount === option}
            disabled={busy}
            onClick={() => setMode(option)}
          >
            {option === 2 ? '+2 to one' : '+1 to two'}
          </Button>
        ))}
      </div>
      <div role="group" aria-label="Ability scores" className="mt-2 grid grid-cols-2 gap-2">
        {SRD_ABILITY_NAMES.map((ability) => {
          const isPicked = picked.includes(ability);
          const tooHigh = scores[ability] + amount > ABILITY_SCORE_CAP;
          return (
            <Button
              key={ability}
              type="button"
              variant={isPicked ? 'default' : 'outline'}
              className="h-auto min-h-11 flex-col gap-0 px-2 py-2"
              aria-pressed={isPicked}
              disabled={busy || tooHigh}
              onClick={() => toggle(ability)}
            >
              <span>{title(ability)}</span>
              <span className="text-sm">
                {isPicked ? `${scores[ability]} → ${scores[ability] + amount}` : scores[ability]}
                {tooHigh ? ` (limit ${ABILITY_SCORE_CAP})` : ''}
              </span>
            </Button>
          );
        })}
      </div>
      <div aria-live="polite" className="mt-2 text-sm text-foreground/90">
        {picked.length === 0 && (
          <p>{amount === 2 ? 'Pick one ability score.' : 'Pick two ability scores.'}</p>
        )}
        {picked.map((ability) => {
          const before = abilityModifier(scores[ability]);
          const after = abilityModifier(scores[ability] + amount);
          return (
            <p key={ability}>
              {title(ability)} modifier:{' '}
              {before === after
                ? `stays ${signed(before)}`
                : `${signed(before)} → ${signed(after)}`}
            </p>
          );
        })}
        {amount === 1 && picked.length === 1 && <p>Pick one more ability score.</p>}
        {hitPoints > 0 && <p>Hit points: +{hitPoints}</p>}
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        Confirm is permanent. With Later, the choice waits for you here.
      </p>
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="mt-2 grid grid-cols-2 gap-2">
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          disabled={busy}
          onClick={onLater}
        >
          Later
        </Button>
        <Button type="button" className="min-h-11" disabled={!ready || busy} onClick={confirm}>
          {busy ? 'Saving…' : 'Confirm'}
        </Button>
      </div>
    </div>
  );
};
