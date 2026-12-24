import { useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';

import {
  FLEXIBLE_CASTING_CREATE_COSTS,
  METAMAGIC_COSTS,
  METAMAGIC_OPTION_LABELS,
} from '../../../../../../shared/limited-feature-counts';
import {
  ENGINE_METAMAGIC_IDS,
  ENGINE_METAMAGIC_LINES,
  isEngineMetamagic,
  METAMAGIC_OPTION_IDS,
  metamagicOptionCap,
  type MetamagicOptionId,
} from '../../../../../../shared/metamagic-options';
import { slotOrdinal } from '../../../../../../shared/slot-ordinal';

import type { Character } from '@/types/character';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import logger from '@/lib/logger';
import {
  type CharacterFeatureRow,
  type UseCharacterFeatureBody,
  spendCharacterFeature,
} from '@/services/class-features-api';

interface VariableSpendPanelProps {
  characterId: string;
  rows: CharacterFeatureRow[];
  spellSlots?: Character['spellSlots'];
  /** The game session the sheet runs in, when it does; the route then posts the engine row. */
  sessionId?: string;
  /** Called after a spend lands, so the sheet reloads the slot counts it shows. */
  onSpent?: () => void;
  /**
   * #1233: the Metamagic options the Sorcerer knows, from the stored envelope. Absent or empty
   * means none stored: the panel offers the one-time picker instead of a list.
   */
  knownMetamagic?: string[] | null;
  /** #1233: the Sorcerer's class level, which sets how many options the picker allows. */
  sorcererLevel?: number;
  /** #1233: saves the chosen Metamagic options (the sheet writes them to the envelope). */
  onChooseMetamagic?: (options: MetamagicOptionId[]) => void;
}

/** One choice the player can pick, with the exact body the use route takes for it (#1233). */
interface SpendOption {
  value: string;
  label: string;
  body: UseCharacterFeatureBody;
}

const slotLevels = (spellSlots: Character['spellSlots'], minLevel: number, maxLevel: number) =>
  Array.from({ length: maxLevel - minLevel + 1 }, (_, index) => minLevel + index).filter(
    (level) => (spellSlots?.[level]?.current ?? 0) > 0,
  );

/**
 * The picker options for one variable-cost feature row, or null when the row is not one
 * of these features (#1233). Divine Smite offers only slot levels the character has
 * slots for; a Flexible Casting direction carries its slot level as the use route's `option`.
 * Metamagic is not here: the cast pays for it (#2261).
 */
export const variableSpendOptions = (
  row: CharacterFeatureRow,
  spellSlots: Character['spellSlots'],
): SpendOption[] | null => {
  const feature = row.feature;
  if (!feature) return null;
  const name = feature.featureName.toLowerCase();

  if (feature.className.toLowerCase() === 'paladin' && name === 'divine smite') {
    return slotLevels(spellSlots, 1, 9).map((level) => ({
      value: String(level),
      label: `${slotOrdinal(level)}-level slot`,
      body: { slotLevel: level },
    }));
  }

  if (
    feature.className.toLowerCase() === 'sorcerer' &&
    name === 'flexible casting: creating spell slots'
  ) {
    return Object.keys(FLEXIBLE_CASTING_CREATE_COSTS).map((level) => ({
      value: level,
      label: `Create a ${slotOrdinal(Number(level))}-level slot (${FLEXIBLE_CASTING_CREATE_COSTS[Number(level)]} SP)`,
      body: { option: level },
    }));
  }

  if (
    feature.className.toLowerCase() === 'sorcerer' &&
    name === 'flexible casting: converting spell slot'
  ) {
    return slotLevels(spellSlots, 1, 9).map((level) => ({
      value: String(level),
      label: `Convert a ${slotOrdinal(level)}-level slot into ${level} SP`,
      body: { option: String(level) },
    }));
  }

  return null;
};

/**
 * Spend a variable-cost class feature (Divine Smite, Flexible Casting) through
 * the use route, sending the slot level or option the player picked (#1233). The use route
 * is the authority for the spend; this panel only chooses the body.
 */
export const VariableSpendPanel: React.FC<VariableSpendPanelProps> = ({
  characterId,
  rows,
  spellSlots,
  sessionId,
  onSpent,
  knownMetamagic,
  sorcererLevel = 0,
  onChooseMetamagic,
}) => {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<string | null>(null);
  const [picked, setPicked] = useState<MetamagicOptionId[]>([]);

  const isMetamagicRow = (row: CharacterFeatureRow) =>
    row.feature?.className.toLowerCase() === 'sorcerer' &&
    row.feature?.featureName.toLowerCase() === 'metamagic';
  // One picker for the sheet, however many Metamagic rows the character holds.
  const noneStored = !knownMetamagic || knownMetamagic.length === 0;
  const metamagicPickerRow = rows.find(isMetamagicRow);
  const showPicker = Boolean(metamagicPickerRow) && noneStored;
  const cap = metamagicOptionCap(sorcererLevel);

  const panels = rows.flatMap((row) => {
    const options = variableSpendOptions(row, spellSlots);
    return options ? [{ row, options }] : [];
  });
  if (panels.length === 0 && !metamagicPickerRow) return null;

  const togglePick = (option: MetamagicOptionId) =>
    setPicked((current) =>
      current.includes(option)
        ? current.filter((id) => id !== option)
        : current.length < cap
          ? [...current, option]
          : current,
    );

  const spend = async (row: CharacterFeatureRow, options: SpendOption[]) => {
    const picked = options.find((option) => option.value === choice[row.featureId]);
    if (!picked) return;
    setPending(row.featureId);
    try {
      const body = sessionId ? { ...picked.body, sessionId } : picked.body;
      const result = await spendCharacterFeature(characterId, row.featureId, body);
      await queryClient.invalidateQueries({ queryKey: ['class-features', characterId] });
      if (result.success) onSpent?.();
      toast({ title: result.success ? 'Feature used' : 'Not spent', description: result.message });
    } catch (error) {
      logger.error('Failed to spend class feature', error);
      toast({
        title: 'Spend failed',
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      });
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="space-y-4">
      {showPicker && cap > 0 && (
        <div className="border-l-4 border-infinite-teal pl-4 space-y-2">
          <h4 className="font-semibold">Choose your Metamagic</h4>
          <p className="text-sm text-muted-foreground">
            Pick up to {cap} option{cap === 1 ? '' : 's'}. You can use only the options you know.
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {METAMAGIC_OPTION_IDS.map((option) => (
              <label key={option} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={picked.includes(option)}
                  disabled={!isEngineMetamagic(option)}
                  onCheckedChange={() => togglePick(option)}
                  aria-label={`Know ${METAMAGIC_OPTION_LABELS[option]}`}
                />
                {METAMAGIC_OPTION_LABELS[option]}
                {isEngineMetamagic(option)
                  ? `: ${ENGINE_METAMAGIC_LINES[option]}`
                  : ' (not in the game yet)'}
              </label>
            ))}
          </div>
          <Button
            size="sm"
            disabled={picked.length === 0 || !onChooseMetamagic}
            // Saved in the canonical id order, so the stored list does not depend on click order.
            onClick={() =>
              onChooseMetamagic?.(METAMAGIC_OPTION_IDS.filter((id) => picked.includes(id)))
            }
          >
            Save Metamagic
          </Button>
        </div>
      )}
      {metamagicPickerRow && !noneStored && (
        <div className="border-l-4 border-infinite-teal pl-4 space-y-2">
          <h4 className="font-semibold">Metamagic</h4>
          <ul className="text-sm" aria-label="Metamagic you know">
            {knownMetamagic.map((option) => (
              <li key={option}>
                {METAMAGIC_OPTION_LABELS[option] ?? option}
                {isEngineMetamagic(option)
                  ? ` (${METAMAGIC_COSTS[option]} sorcery point${METAMAGIC_COSTS[option] === 1 ? '' : 's'}): ${ENGINE_METAMAGIC_LINES[option]}`
                  : ': not in the game yet'}
              </li>
            ))}
          </ul>
          {onChooseMetamagic &&
            knownMetamagic
              .filter((option) => !isEngineMetamagic(option))
              .map((option) => {
                const name = METAMAGIC_OPTION_LABELS[option] ?? option;
                const swap = choice[`swap-${option}`];
                return (
                  <div key={option} className="space-y-2">
                    <p className="text-sm">
                      You can swap {name} for an option that is in the game. A swap is final.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <Select
                        value={swap ?? ''}
                        onValueChange={(value) =>
                          setChoice((prev) => ({ ...prev, [`swap-${option}`]: value }))
                        }
                      >
                        <SelectTrigger
                          className="h-auto min-h-11 w-full max-w-lg text-left [&>span]:line-clamp-none"
                          aria-label={`Swap ${name} for`}
                        >
                          <SelectValue placeholder="Choose" />
                        </SelectTrigger>
                        <SelectContent className="max-w-[calc(100vw-2rem)]">
                          {ENGINE_METAMAGIC_IDS.filter((id) => !knownMetamagic.includes(id)).map(
                            (id) => (
                              <SelectItem
                                key={id}
                                value={id}
                                className="min-h-11 whitespace-normal"
                              >
                                {METAMAGIC_OPTION_LABELS[id]}: {ENGINE_METAMAGIC_LINES[id]}
                              </SelectItem>
                            ),
                          )}
                        </SelectContent>
                      </Select>
                      <Button
                        size="sm"
                        className="min-h-11"
                        disabled={!swap || knownMetamagic.includes(swap)}
                        onClick={() =>
                          onChooseMetamagic(
                            METAMAGIC_OPTION_IDS.filter(
                              (id) => id === swap || (id !== option && knownMetamagic.includes(id)),
                            ),
                          )
                        }
                      >
                        Swap
                      </Button>
                    </div>
                  </div>
                );
              })}
          <p className="text-sm text-muted-foreground">
            {knownMetamagic.some(isEngineMetamagic)
              ? 'In a fight, choose an option under More, then cast. The cast pays the points.'
              : 'The options that you know are not in the game yet. They take no sorcery points.'}
          </p>
        </div>
      )}
      {panels.map(({ row, options }) => (
        <div key={row.featureId} className="border-l-4 border-infinite-teal pl-4 space-y-2">
          <h4 className="font-semibold">{row.feature?.featureName}</h4>
          {options.length === 0 ? (
            <p className="text-sm text-muted-foreground">No spell slots left to spend.</p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={choice[row.featureId] ?? ''}
                onValueChange={(value) =>
                  setChoice((prev) => ({ ...prev, [row.featureId]: value }))
                }
              >
                <SelectTrigger className="w-64" aria-label={`${row.feature?.featureName} choice`}>
                  <SelectValue placeholder="Choose" />
                </SelectTrigger>
                <SelectContent>
                  {options.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                size="sm"
                disabled={!choice[row.featureId] || pending === row.featureId}
                onClick={() => void spend(row, options)}
              >
                Spend
              </Button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
};

export default VariableSpendPanel;
