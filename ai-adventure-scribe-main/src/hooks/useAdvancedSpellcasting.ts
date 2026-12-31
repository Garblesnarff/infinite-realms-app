/* eslint-disable max-lines */
import { useState, useEffect, useCallback, useMemo } from 'react';

import { canonicalSpellId } from '../../shared/spell-aliases';

import type { Spell, Character } from '@/types/character';

import { useCharacter } from '@/contexts/CharacterContext';
import {
  getPactMagicProgression,
  calculateSpellsKnown,
  canCastRituals,
  hasPactMagic,
  hasMetamagic,
  getSorceryPoints,
  getMetamagicOptionsKnown,
} from '@/data/spellcastingFeatures';
import { useToast } from '@/hooks/use-toast';
import logger from '@/lib/logger';
import { spellApi } from '@/services/spellApi';
import { wizardSpellcastingModifier } from '@/utils/character/spellcasting-modifier';
import { getAlwaysPreparedSpells } from '@/utils/character/subclass-grants';

export interface UseAdvancedSpellcastingReturn {
  characterClass: Character['class'] | undefined;
  level: number;
  spellcastingAbility: string | undefined;
  abilityModifier: number;
  preparedSpells: string[];
  selectedMetamagic: string[];
  ritualSpells: string[];
  pactMagicSpells: string[];
  allSpells: Spell[];
  isLoadingSpells: boolean;
  hasSpellcasting: boolean;
  canPrepareSpells: boolean;
  usesRitualCasting: boolean;
  usesPactMagic: boolean;
  usesMetamagic: boolean;
  maxPreparedSpells: number;
  /** Subclass-granted spells that are always prepared (cleric domain spells); never counted against maxPreparedSpells. */
  alwaysPreparedSpells: string[];
  availableSpells: Spell[];
  availableRitualSpells: Spell[];
  pactProgression: ReturnType<typeof getPactMagicProgression> | null;
  maxPactSpells: number;
  sorceryPoints: number;
  maxMetamagicOptions: number;
  allSelectionsComplete: boolean;
  handleSpellPreparation: (spellId: string, checked: boolean) => void;
  handleMetamagicSelection: (optionId: string, checked: boolean) => void;
  handlePactSpellSelection: (spellId: string, checked: boolean) => void;
  applySpellcastingFeatures: () => void;
}

type SpellcastingUpdates = Partial<Character> & { advancedSpellcastingComplete?: boolean };

/**
 * useAdvancedSpellcasting hook - Extracted from AdvancedSpellcastingSelection.tsx
 * Handles state and logic for advanced spellcasting features during character creation
 */
export function useAdvancedSpellcasting(): UseAdvancedSpellcastingReturn {
  const { state, dispatch } = useCharacter();
  const { toast } = useToast();
  const character = state.character;
  const characterClass = character?.class;
  const level = character?.level || 1;
  const spellcastingAbility = characterClass?.spellcasting?.ability;
  const abilityModifier = wizardSpellcastingModifier(character);

  // #2327: start from the hero's own picks, so that a second visit shows what will be saved.
  const [pickedSpells, setPreparedSpells] = useState<string[]>(
    () => character?.preparedSpellIds ?? [],
  );
  const [selectedMetamagic, setSelectedMetamagic] = useState<string[]>([]);
  const [ritualSpells] = useState<string[]>([]);
  // #763: a Warlock's pact spells are the spells picked on the earlier spell
  // step (knownSpells), so start from those, capped at the pact limit.
  const [pactMagicSpells, setPactMagicSpells] = useState<string[]>(() =>
    hasPactMagic(characterClass?.id || '')
      ? (character?.knownSpells ?? []).slice(0, getPactMagicProgression(level)?.spellsKnown ?? 0)
      : [],
  );
  const [allSpells, setAllSpells] = useState<Spell[]>([]);
  const [isLoadingSpells, setIsLoadingSpells] = useState(true);

  // Check if character has spellcasting
  const hasSpellcasting = characterClass?.spellcasting !== undefined;
  const canPrepareSpells = ['cleric', 'druid', 'paladin', 'wizard'].includes(
    characterClass?.id || '',
  );
  const usesRitualCasting = canCastRituals(characterClass?.id || '');
  const usesPactMagic = hasPactMagic(characterClass?.id || '');
  const usesMetamagic = hasMetamagic(characterClass?.id || '', level);

  // Calculate spell preparation limits
  const maxPreparedSpells = canPrepareSpells
    ? calculateSpellsKnown(characterClass?.id || '', level, abilityModifier)
    : 0;
  // #212 QA-043: only level 1+ spells are preparable; cantrips (level 0)
  // can never be prepared.
  // #320 CR-003: memoized. These were fresh array identities every render,
  // which changed applySpellcastingFeatures's identity every render and
  // re-fired the auto-apply effect forever once selections were complete
  // (toast flood + frozen page). Stable inputs keep the effect quiet.
  const maxPreparableLevel = Math.min(5, Math.ceil(level / 2));
  // #1872: a wizard prepares from their spellbook (2014 PHB), the spells picked on the spell step.
  // Offering the whole class list let a spell outside the book be prepared and show on the sheet
  // as an extra spell. With no book recorded, nothing says what is in it: the class list stands.
  const spellbook = characterClass?.id === 'wizard' ? character?.knownSpells : undefined;
  const availableSpells = useMemo(() => {
    const preparable = allSpells.filter(
      (spell: Spell) => spell.level >= 1 && spell.level <= maxPreparableLevel,
    );
    if (!spellbook?.length) return preparable;
    const book = new Set(spellbook.map(canonicalSpellId));
    return preparable.filter((spell) => book.has(canonicalSpellId(spell.id)));
  }, [allSpells, maxPreparableLevel, spellbook]);
  // #2373: a wizard casts a ritual from his book and a bard one that he knows. A cleric or a druid
  // can prepare each ritual of the class list.
  const knownRituals = ['wizard', 'bard'].includes(characterClass?.id ?? '')
    ? character?.knownSpells
    : undefined;
  const availableRitualSpells = useMemo(() => {
    const rituals = allSpells.filter(
      (spell: Spell) => spell.ritual && spell.level >= 1 && spell.level <= maxPreparableLevel,
    );
    if (!knownRituals?.length) return rituals;
    const known = new Set(knownRituals.map(canonicalSpellId));
    return rituals.filter((spell) => known.has(canonicalSpellId(spell.id)));
  }, [allSpells, maxPreparableLevel, knownRituals]);

  // A pick that the hero cannot prepare any more (another book, another class) does not count.
  const stillAvailable = useCallback(
    (ids: string[]): string[] =>
      isLoadingSpells ? ids : ids.filter((id) => availableSpells.some((spell) => spell.id === id)),
    [isLoadingSpells, availableSpells],
  );
  const preparedSpells = useMemo(
    () => (canPrepareSpells ? stillAvailable(pickedSpells) : []),
    [canPrepareSpells, stillAvailable, pickedSpells],
  );

  // Subclass-granted always-prepared spells (cleric domain spells, e.g. a
  // Life Domain cleric's Bless and Cure Wounds). They ride along with the
  // player's own picks at apply time and never consume a preparation slot.
  // Deps are the memo's actual inputs, not the whole character object: the
  // character's identity changes on this hook's own apply dispatch, and a
  // fresh array identity here would re-fire the auto-apply effect (#320).
  const classDataForGrants = character?.class;
  const classFeaturesForGrants = character?.classFeatures;
  const alwaysPreparedSpells = useMemo(
    () =>
      getAlwaysPreparedSpells({
        class: classDataForGrants,
        classFeatures: classFeaturesForGrants,
        level,
      }),
    [classDataForGrants, classFeaturesForGrants, level],
  );
  const alwaysPreparedIds = useMemo(
    () =>
      new Set(
        allSpells.filter((spell) => alwaysPreparedSpells.includes(spell.name)).map((s) => s.id),
      ),
    [allSpells, alwaysPreparedSpells],
  );
  const countChosenPreparations = useCallback(
    (ids: string[]): number => ids.filter((id) => !alwaysPreparedIds.has(id)).length,
    [alwaysPreparedIds],
  );

  // Pact Magic progression
  const pactProgression = usesPactMagic ? getPactMagicProgression(level) : null;
  const maxPactSpells = pactProgression?.spellsKnown || 0;

  // Metamagic
  const sorceryPoints = usesMetamagic ? getSorceryPoints(level) : 0;
  const maxMetamagicOptions = usesMetamagic ? getMetamagicOptionsKnown(level) : 0;

  // Check if all required selections are complete. Always-prepared domain
  // spells the player also picked by hand do not count toward the cap.
  const hasRequiredPreparations =
    !canPrepareSpells || countChosenPreparations(preparedSpells) === maxPreparedSpells;
  const hasRequiredMetamagic = !usesMetamagic || selectedMetamagic.length === maxMetamagicOptions;
  const hasRequiredPactSpells = !usesPactMagic || pactMagicSpells.length === maxPactSpells;
  const allSelectionsComplete =
    hasRequiredPreparations && hasRequiredMetamagic && hasRequiredPactSpells;

  /** What this step writes on the hero. */
  const selections = useCallback((): SpellcastingUpdates => {
    const updates: SpellcastingUpdates = {};

    if (canPrepareSpells) {
      // #2710: preparedSpells holds names (for GET /v1/characters/:id/spells
      // which checks preparedSet.has(name)). preparedSpellIds holds the
      // kebab-case ids (for the save path which needs UUIDs).
      // Fail loudly if a name is missing — silent fallback hides bugs.
      const namesById = new Map(availableSpells.map((s) => [s.id, s.name]));
      const chosenNames = preparedSpells.map((id) => {
        const name = namesById.get(id);
        if (!name) {
          throw new Error(`#2710: no spell name for prepared spell id: ${id}`);
        }
        return name;
      });
      // Always-prepared subclass spells (cleric domain spells) join the
      // prepared list on top of the player's picks; a domain spell the
      // player also picked by hand is not duplicated.
      const grantedNames = alwaysPreparedSpells.filter((name) => !chosenNames.includes(name));
      const grantedIds = [...alwaysPreparedIds].filter((id) => !preparedSpells.includes(id));
      updates.preparedSpells = [...chosenNames, ...grantedNames];
      updates.preparedSpellIds = [...preparedSpells, ...grantedIds];
    }

    if (usesMetamagic) {
      updates.metamagicOptions = selectedMetamagic;
      updates.sorceryPoints = {
        maximum: sorceryPoints,
        current: sorceryPoints,
      };
    }

    if (usesPactMagic) {
      updates.pactMagicSpells = pactMagicSpells;
      // #2327: the save and the sheet read the known spells, and nothing read the pact picks.
      updates.knownSpells = pactMagicSpells;
      updates.pactSlots = {
        maximum: pactProgression?.pactSlots || 0,
        current: pactProgression?.pactSlots || 0,
        level: pactProgression?.pactSlotLevel || 1,
      };
    }

    if (usesRitualCasting) {
      updates.ritualSpells = ritualSpells;
    }

    return updates;
  }, [
    canPrepareSpells,
    preparedSpells,
    availableSpells,
    alwaysPreparedSpells,
    alwaysPreparedIds,
    usesMetamagic,
    selectedMetamagic,
    sorceryPoints,
    usesPactMagic,
    pactMagicSpells,
    pactProgression,
    usesRitualCasting,
    ritualSpells,
  ]);

  /**
   * Apply all spellcasting selections
   */
  const applySpellcastingFeatures = useCallback((): void => {
    dispatch({
      type: 'UPDATE_CHARACTER',
      payload: { ...selections(), advancedSpellcastingComplete: true } as SpellcastingUpdates,
    });

    toast({
      title: 'Spellcasting Features Applied',
      description: 'Your advanced spellcasting features have been configured.',
    });
  }, [selections, dispatch, toast]);

  // Fetch class-specific spells on component mount
  useEffect(() => {
    const fetchSpells = async (): Promise<void> => {
      if (!characterClass?.name) {
        setAllSpells([]);
        setIsLoadingSpells(false);
        return;
      }

      try {
        const { cantrips, spells } = await spellApi.getClassSpells(characterClass.name, level);
        const allClassSpells = [...cantrips, ...spells];
        setAllSpells(allClassSpells);
      } catch (error) {
        logger.error('Failed to fetch class spells:', error);
        setAllSpells([]);
      } finally {
        setIsLoadingSpells(false);
      }
    };

    fetchSpells();
  }, [characterClass?.name, level]);

  // Auto-apply when all required selections are made
  useEffect(() => {
    // Don't auto-apply if component is still loading or has no spellcasting
    if (isLoadingSpells || !hasSpellcasting) return;

    // Auto-apply when all required features are complete
    if (allSelectionsComplete) {
      applySpellcastingFeatures();
    }
  }, [isLoadingSpells, hasSpellcasting, allSelectionsComplete, applySpellcastingFeatures]);

  // #2327: a pick taken off after that goes off the hero too, or Continue would save the old picks.
  const wasComplete = (character as SpellcastingUpdates | null)?.advancedSpellcastingComplete;
  useEffect(() => {
    if (isLoadingSpells || !hasSpellcasting || allSelectionsComplete || !wasComplete) return;
    dispatch({
      type: 'UPDATE_CHARACTER',
      payload: { ...selections(), advancedSpellcastingComplete: false } as SpellcastingUpdates,
    });
  }, [isLoadingSpells, hasSpellcasting, allSelectionsComplete, wasComplete, selections, dispatch]);

  // Auto-apply empty configuration for characters with no advanced features
  useEffect(() => {
    if (
      !isLoadingSpells &&
      (!hasSpellcasting ||
        (!canPrepareSpells && !usesMetamagic && !usesPactMagic && !usesRitualCasting))
    ) {
      const completionPayload: Partial<Character> & { advancedSpellcastingComplete?: boolean } = {};
      completionPayload.advancedSpellcastingComplete = true;
      dispatch({
        type: 'UPDATE_CHARACTER',
        payload: completionPayload,
      });
    }
  }, [
    isLoadingSpells,
    hasSpellcasting,
    canPrepareSpells,
    usesMetamagic,
    usesPactMagic,
    usesRitualCasting,
    dispatch,
  ]);

  /**
   * Handle spell preparation
   * ⚡ Bolt: Wrapped in useCallback with stable functional updates to avoid dependency on preparedSpells state array.
   */
  const handleSpellPreparation = useCallback(
    (spellId: string, checked: boolean): void => {
      if (checked) {
        setPreparedSpells((picked) => {
          const prev = stillAvailable(picked);
          if (prev.includes(spellId)) return prev;
          // Always-prepared domain spells are free: they can be picked (or
          // left to the automatic grant) without consuming a prepared slot.
          if (alwaysPreparedIds.has(spellId)) return [...prev, spellId];
          if (countChosenPreparations(prev) < maxPreparedSpells) {
            return [...prev, spellId];
          }
          return prev;
        });
      } else {
        setPreparedSpells((prev) => prev.filter((s) => s !== spellId));
      }
    },
    [maxPreparedSpells, alwaysPreparedIds, countChosenPreparations, stillAvailable],
  );

  /**
   * Handle metamagic selection
   * ⚡ Bolt: Wrapped in useCallback with stable functional updates to avoid dependency on selectedMetamagic state array.
   */
  const handleMetamagicSelection = useCallback(
    (optionId: string, checked: boolean): void => {
      if (checked) {
        setSelectedMetamagic((prev) => {
          if (prev.length < maxMetamagicOptions && !prev.includes(optionId)) {
            return [...prev, optionId];
          }
          return prev;
        });
      } else {
        setSelectedMetamagic((prev) => prev.filter((m) => m !== optionId));
      }
    },
    [maxMetamagicOptions],
  );

  /**
   * Handle pact magic spells
   * ⚡ Bolt: Wrapped in useCallback with stable functional updates to avoid dependency on pactMagicSpells state array.
   */
  const handlePactSpellSelection = useCallback(
    (spellId: string, checked: boolean): void => {
      if (checked) {
        setPactMagicSpells((prev) => {
          if (prev.length < maxPactSpells && !prev.includes(spellId)) {
            return [...prev, spellId];
          }
          return prev;
        });
      } else {
        setPactMagicSpells((prev) => prev.filter((s) => s !== spellId));
      }
    },
    [maxPactSpells],
  );

  // ⚡ Bolt: Return object wrapped in useMemo to enforce referential identity stability and prevent downstream Virtual DOM re-renders.
  return useMemo(
    () => ({
      characterClass,
      level,
      spellcastingAbility,
      abilityModifier,
      preparedSpells,
      selectedMetamagic,
      ritualSpells,
      pactMagicSpells,
      allSpells,
      isLoadingSpells,
      hasSpellcasting,
      canPrepareSpells,
      usesRitualCasting,
      usesPactMagic,
      usesMetamagic,
      maxPreparedSpells,
      alwaysPreparedSpells,
      availableSpells,
      availableRitualSpells,
      pactProgression,
      maxPactSpells,
      sorceryPoints,
      maxMetamagicOptions,
      allSelectionsComplete,
      handleSpellPreparation,
      handleMetamagicSelection,
      handlePactSpellSelection,
      applySpellcastingFeatures,
    }),
    [
      characterClass,
      level,
      spellcastingAbility,
      abilityModifier,
      preparedSpells,
      selectedMetamagic,
      ritualSpells,
      pactMagicSpells,
      allSpells,
      isLoadingSpells,
      hasSpellcasting,
      canPrepareSpells,
      usesRitualCasting,
      usesPactMagic,
      usesMetamagic,
      maxPreparedSpells,
      alwaysPreparedSpells,
      availableSpells,
      availableRitualSpells,
      pactProgression,
      maxPactSpells,
      sorceryPoints,
      maxMetamagicOptions,
      allSelectionsComplete,
      handleSpellPreparation,
      handleMetamagicSelection,
      handlePactSpellSelection,
      applySpellcastingFeatures,
    ],
  );
}
