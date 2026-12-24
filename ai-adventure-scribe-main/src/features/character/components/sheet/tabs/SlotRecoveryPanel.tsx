import { useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';

import {
  SLOT_RECOVERY_FEATURES,
  slotRecoveryChoices,
  slotRecoveryOption,
  slotRecoveryWords,
} from '../../../../../../shared/slot-recovery';

import type { Character } from '@/types/character';

import { Button } from '@/components/ui/button';
import { useIsInCombatOptional } from '@/contexts/in-combat-flag';
import { useToast } from '@/hooks/use-toast';
import logger from '@/lib/logger';
import { type CharacterFeatureRow, spendCharacterFeature } from '@/services/class-features-api';

interface SlotRecoveryPanelProps {
  character: Character;
  rows: CharacterFeatureRow[];
  /** The server's reason why no slot can come back now, or null. */
  blocked: string | null;
  /** Called after slots came back, so the sheet reloads the counts it shows. */
  onRecovered: () => void;
}

/**
 * Arcane Recovery and Natural Recovery on the sheet (#2261): one button for each set of spent slots
 * that can come back. The server checks the short rest, the use and the pick.
 */
export const SlotRecoveryPanel: React.FC<SlotRecoveryPanelProps> = ({
  character,
  rows,
  blocked,
  onRecovered,
}) => {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const inFight = useIsInCombatOptional();
  const [pending, setPending] = useState(false);

  const row = rows.find((entry) =>
    SLOT_RECOVERY_FEATURES.some(
      (feature) =>
        feature.featureName === entry.feature?.featureName &&
        feature.className === entry.feature.className,
    ),
  );
  if (!row?.feature || !character.id) return null;
  const { className, featureName } = row.feature;
  const characterId = character.id;
  const classLevel =
    character.classLevels?.find((entry) => entry.className === className)?.level ??
    character.level ??
    1;
  const spent = Object.fromEntries(
    Object.entries(character.spellSlots ?? {}).map(([level, slot]) => [
      level,
      slot.max - slot.current,
    ]),
  );
  const choices = slotRecoveryChoices(spent, classLevel);

  const recover = async (levels: number[]): Promise<void> => {
    setPending(true);
    try {
      const result = await spendCharacterFeature(characterId, row.featureId, {
        option: slotRecoveryOption(levels),
      });
      await queryClient.invalidateQueries({ queryKey: ['class-features', characterId] });
      if (result.success) onRecovered();
      toast({
        title: result.success ? 'Spell slots are back' : 'Not used',
        description: result.message,
      });
    } catch (error) {
      logger.error('Slot recovery failed', error);
      toast({
        title: 'Not used',
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      });
    } finally {
      setPending(false);
    }
  };

  let state = 'Choose the spell slots that come back:';
  let offered = choices;
  if (row.usesRemaining === 0) state = 'Used. You can use it again after a long rest.';
  else if (choices.length === 0) state = 'You have no spent spell slots to bring back.';
  else if (inFight) state = 'You cannot rest in a fight.';
  else if (blocked) state = blocked;
  if (row.usesRemaining === 0 || inFight || blocked) offered = [];
  const [best, ...others] = offered;

  const button = (levels: number[]): React.ReactElement => (
    <Button
      key={slotRecoveryOption(levels)}
      size="sm"
      variant={levels === best ? 'default' : 'outline'}
      className="h-auto min-h-11 py-1.5 whitespace-normal text-left"
      disabled={pending}
      onClick={() => void recover(levels)}
    >
      <span className="inline-block first-letter:uppercase">{slotRecoveryWords(levels)}</span>
    </Button>
  );

  return (
    <div className="border-l-4 border-infinite-teal pl-4 space-y-2">
      <h4 className="font-semibold">{featureName}</h4>
      <p className="text-sm text-muted-foreground">{state}</p>
      {best && button(best)}
      {others.length > 0 && (
        <>
          <p className="text-sm text-muted-foreground">Or one of these:</p>
          <div className="flex flex-wrap gap-2">{others.map(button)}</div>
        </>
      )}
    </div>
  );
};
