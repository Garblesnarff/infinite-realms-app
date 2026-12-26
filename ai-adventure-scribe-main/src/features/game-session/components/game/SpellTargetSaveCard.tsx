import React, { useEffect, useId, useRef } from 'react';

import { RollTray } from './game-content/roll-tray-slot';
import {
  displayNameFromRoster,
  type EngineRosterEntry,
} from '../../../../../shared/engine-display-name';

import type { PendingSpellTargetSave } from '@/hooks/combat/use-spell-target-save-host';

import { Button } from '@/components/ui/button';
import { useShowTargetNumbers } from '@/features/game-session/hooks/use-show-target-numbers';
import { cn } from '@/lib/utils';

interface SpellTargetSaveCardProps {
  pending: PendingSpellTargetSave | null;
  /**
   * Combat participants for name resolution. The alert shows the same
   * player-visible name the tracker and the engine lines show (#2343 B4).
   */
  roster?: readonly EngineRosterEntry[];
}

const ABILITY_NAMES: Record<string, string> = {
  STR: 'Strength',
  DEX: 'Dexterity',
  CON: 'Constitution',
  INT: 'Intelligence',
  WIS: 'Wisdom',
  CHA: 'Charisma',
};

/** "Bram", "Bram and you", "Bram, Cato and you". */
const listed = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

const sentenceStart = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

const abilityName = (ability = ''): string => ABILITY_NAMES[ability.toUpperCase()] ?? ability;

/**
 * The target-saves card for a save spell: the target rolls, the player does not (#2392, #2418).
 *
 * It sits in the roll tray, between the story and the chat box, so it never covers a control.
 * Focus lands on Continue, which submits the spell; Cancel cast (or Escape) gives the cast up
 * before the engine spends the slot. The engine line is still the result.
 */
export const SpellTargetSaveCard: React.FC<SpellTargetSaveCardProps> = ({
  pending,
  roster = [],
}) => (pending ? <SaveCard pending={pending} roster={roster} /> : null);

const SaveCard: React.FC<{
  pending: PendingSpellTargetSave;
  roster: readonly EngineRosterEntry[];
}> = ({ pending, roster }) => {
  const { showTargetNumbers } = useShowTargetNumbers();
  const id = useId();
  const continueRef = useRef<HTMLButtonElement>(null);
  const { spec } = pending;

  useEffect(() => {
    // Back to whatever had focus (the Cast button) once the card is answered, as the sheet does.
    const opener = document.activeElement as HTMLElement | null;
    continueRef.current?.focus();
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, [spec]);

  const targetName = displayNameFromRoster(spec.targetLabel, roster);
  const { area } = spec;
  const alsoHit = area?.foes.length ? area.others : [];
  const caught = area ? [...area.foes, ...area.others] : [];
  const title = area
    ? `${spec.spellName} hits ${caught.length} creature${caught.length === 1 ? '' : 's'}`
    : `${targetName} must save`;
  const named = area?.foes.length ? area.foes : (area?.others ?? []);
  const body = !spec.saveAbility
    ? `${sentenceStart(listed(named))} can be affected. There is no saving throw.`
    : area
      ? `${sentenceStart(listed(named))} must make a ${abilityName(spec.saveAbility)} saving throw.`
      : `${targetName} makes a ${abilityName(spec.saveAbility)} saving throw against ${spec.spellName}.`;
  const youDoNotRoll =
    showTargetNumbers && spec.saveAbility && spec.saveDc !== undefined
      ? `Save DC ${spec.saveDc}. You do not roll.`
      : 'You do not roll.';

  return (
    <RollTray>
      <section
        data-testid="spell-target-save-card"
        className="border-t-2 border-infinite-gold bg-card px-4 py-3 [body.ir-table-look_&]:rounded-[14px] [body.ir-table-look_&]:border-2 [body.ir-table-look_&]:border-[#d5b070] [body.ir-table-look_&]:bg-[#0c1220] [body.ir-table-look_&]:p-4"
        role="alertdialog"
        aria-labelledby={`${id}-title`}
        aria-describedby={alsoHit.length ? `${id}-body ${id}-others` : `${id}-body`}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          pending.cancel();
        }}
      >
        <h2
          id={`${id}-title`}
          className="font-display text-xl font-semibold text-infinite-gold [body.ir-table-look_&]:text-[#f6e3b8]"
        >
          {title}
        </h2>
        <p
          id={`${id}-body`}
          className="mt-1 text-sm text-card-foreground [body.ir-table-look_&]:text-base [body.ir-table-look_&]:text-[#d4dbef]"
        >
          {body}
        </p>
        {alsoHit.length > 0 && (
          <p
            id={`${id}-others`}
            className="mt-1 text-sm font-semibold text-infinite-gold [body.ir-table-look_&]:text-base [body.ir-table-look_&]:text-[#f6e3b8]"
          >
            It also hits {listed(alsoHit)}.
          </p>
        )}
        <p className="mt-1 text-sm font-medium text-card-foreground [body.ir-table-look_&]:text-base [body.ir-table-look_&]:text-[#eaeefa]">
          {youDoNotRoll}
        </p>
        <div className={cn('mt-3 flex flex-col gap-2 sm:flex-row', area && 'sm:flex-wrap')}>
          <Button
            ref={continueRef}
            type="button"
            variant="fantasy"
            className="ir-brass-btn h-[52px] w-full sm:w-auto sm:min-w-40"
            onClick={pending.continue}
          >
            {area ? `Cast ${spec.spellName}` : 'Continue'}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-11 w-full sm:w-auto"
            onClick={pending.cancel}
          >
            Cancel cast
          </Button>
        </div>
      </section>
    </RollTray>
  );
};
