import { useState, useEffect, useMemo, useCallback } from 'react';

import type { SpellFilters } from '@/components/spells/SpellFilterPanel';
import type { Spell, Character } from '@/types/character';
import type { SpellValidationResult } from '@/utils/spell-validation';

import { useCharacter } from '@/contexts/CharacterContext';
import { getClassSpells, getSpellById } from '@/data/spellOptions';
import { useAvailableSpells } from '@/hooks/useAvailableSpells';
import { useSpellSelectionValidation } from '@/hooks/useSpellSelectionValidation';
import logger from '@/lib/logger';
import { characterSpellService } from '@/services/characterSpellApi';
import { getSpellcastingInfo, getRacialSpells } from '@/utils/spell-validation';

interface UseSpellSelectionReturn {
  // Character and class info
  character: Character | null;
  isSpellcaster: boolean;
  spellcastingInfo: ReturnType<typeof getSpellcastingInfo>;

  // Available spells
  availableCantrips: Spell[];
  availableSpells: Spell[];
  racialSpells: ReturnType<typeof getRacialSpells>;

  // Loading states
  isLoadingSpells: boolean;
  spellsError: string | null;

  // Current selections
  selectedCantrips: string[];
  selectedSpells: string[];
  // #212 QA-042: racial bonus cantrips are a separate pool from class cantrips.
  selectedBonusCantrips: string[];

  // Selection actions
  toggleCantrip: (cantripId: string) => void;
  toggleSpell: (spellId: string) => void;
  toggleBonusCantrip: (cantripId: string) => void;
  clearSelections: () => void;

  // Filtering
  searchTerm: string;
  setSearchTerm: (term: string) => void;
  filters: SpellFilters;
  setFilters: (filters: SpellFilters) => void;
  filteredCantrips: Spell[];
  filteredSpells: Spell[];
  /** #320 CR-008: options for the racial bonus-cantrip pick (source list, not the class list). */
  bonusCantripOptions: Spell[];

  // Validation
  validation: SpellValidationResult;
  canProceed: boolean;

  // Save to character and database
  updateCharacterSpells: () => Promise<void>;
  isSavingSpells: boolean;

  // Retry functionality
  refetchSpells: () => Promise<void>;
}

/** Whether the catalog has the spell, but not on the list of this class. */
function isOffClassList(className: string | undefined, spellId: string): boolean {
  const id = getSpellById(spellId)?.id;
  if (!id) return false;
  const list = getClassSpells(className ?? '');
  return ![...list.cantrips, ...list.spells].some((spell) => spell.id === id);
}

/**
 * useSpellSelection - Custom hook for managing spell selection
 * Features:
 * - Centralized spell selection state management
 * - Real-time validation with D&D 5E rules
 * - Search and filtering functionality
 * - Integration with character context
 * - Racial spell handling
 * - Validation feedback
 */
export function useSpellSelection(): UseSpellSelectionReturn {
  const { state, dispatch } = useCharacter();
  const character = state.character;

  // Character and spellcasting info
  const currentClass = character?.class;
  const isSpellcaster = !!currentClass?.spellcasting;
  const spellcastingInfo = useMemo(() => {
    return currentClass ? getSpellcastingInfo(currentClass, character?.level || 1) : null;
  }, [currentClass, character?.level]);

  // Racial spells (above the spell fetch: the bonus-cantrip class feeds
  // useAvailableSpells, and the init effect below splits saved cantrips
  // across the class/bonus pools and needs the automatic racial list).
  const racialSpells = useMemo(() => {
    if (!character) {
      return { cantrips: [], spells: [], bonusCantrips: 0 };
    }

    return getRacialSpells(character.race?.name || '', character.subrace || undefined);
  }, [character?.race?.name, character?.subrace]);

  // Discover available spells using the extracted hook
  const {
    availableCantrips,
    availableSpells,
    isLoadingSpells,
    spellsError,
    searchTerm,
    setSearchTerm,
    filters,
    setFilters,
    filteredCantrips,
    filteredSpells,
    filteredBonusCantrips,
    setSpellsError,
    refetchSpells,
  } = useAvailableSpells({
    isSpellcaster,
    className: currentClass?.name,
    level: character?.level || 1,
    // #320 CR-008: the racial bonus pick comes from its source list (e.g.
    // wizard for High Elf), not the character's class list.
    bonusCantripClassName: racialSpells.bonusCantripSource,
  });

  /**
   * The saved picks, one list for each pool.
   * #212: the saved cantrip list holds all three pools. Split them back: drop automatic racial
   * cantrips (they rejoin on save), fill the class pool up to cantripsKnown, and put the rest in
   * the bonus pool.
   * #320 CR-008/item 4: a non-spellcaster has no spellcastingInfo, so the class pool limit is 0 — a
   * saved bonus cantrip must land in the bonus pool, not the class pool (the old
   * `?? selectable.length` fallback put a High Elf Ranger's bonus pick in the class pool).
   */
  const savedPicks = (): { cantrips: string[]; bonusCantrips: string[]; spells: string[] } => {
    const savedCantrips = Array.isArray(character?.cantrips) ? character.cantrips : [];
    const autoRacial = new Set(racialSpells.cantrips);
    const selectable = savedCantrips.filter((id) => !autoRacial.has(id));
    const classLimit = spellcastingInfo?.cantripsKnown ?? 0;
    // #2327: a pick that this class does not have stays from another class, or it is the bonus
    // pick of a High Elf. In the class pool it would take a place that no list shows.
    const ofClass = selectable.filter((id) => !isOffClassList(currentClass?.name, id));
    const ofOther = selectable.filter((id) => isOffClassList(currentClass?.name, id));
    const bonusSource = racialSpells.bonusCantripSource;
    return {
      cantrips: ofClass.slice(0, classLimit),
      bonusCantrips: [...ofOther, ...ofClass.slice(classLimit)]
        .filter((id) => !isOffClassList(bonusSource, id))
        .slice(0, racialSpells.bonusCantrips),
      spells: (character?.knownSpells || [])
        .filter((id) => !isOffClassList(currentClass?.name, id))
        .slice(0, spellcastingInfo?.spellsKnown ?? 0),
    };
  };

  // Selection state. #2373: it starts with the saved picks. An empty first state was auto-saved over
  // the hero, and a step that closed again at once (a draft that is resumed here) lost them.
  const [firstPicks] = useState(savedPicks);
  const [selectedCantrips, setSelectedCantrips] = useState<string[]>(firstPicks.cantrips);
  const [selectedSpells, setSelectedSpells] = useState<string[]>(firstPicks.spells);
  // #212 QA-042: racial bonus cantrips are picked separately from class cantrips.
  const [selectedBonusCantrips, setSelectedBonusCantrips] = useState<string[]>(
    firstPicks.bonusCantrips,
  );
  const [isSavingSpells, setIsSavingSpells] = useState(false);

  // Initialize from character data
  useEffect(() => {
    if (character) {
      logger.debug('🎯 [useSpellSelection] Initializing spell selection from character:', {
        characterId: character.id,
        cantrips: character.cantrips,
        knownSpells: character.knownSpells,
      });
      const picks = savedPicks();
      setSelectedCantrips(picks.cantrips);
      setSelectedBonusCantrips(picks.bonusCantrips);
      setSelectedSpells(picks.spells);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [character?.id]); // Only reset when character changes

  // Selection actions
  // ⚡ Bolt: Wrapped toggleCantrip in useCallback to ensure reference stability and prevent redundant child re-renders
  // #212 QA-042: class cantrips use only the class limit now; the racial
  // bonus pool is separate (toggleBonusCantrip).
  const toggleCantrip = useCallback(
    (cantripId: string): void => {
      setSelectedCantrips((prev) => {
        if (prev.includes(cantripId)) {
          return prev.filter((id) => id !== cantripId);
        } else {
          // Check if we've reached the class limit
          const maxCantrips = spellcastingInfo?.cantripsKnown || 0;
          if (prev.length >= maxCantrips) {
            return prev; // Don't add if at limit
          }
          return [...prev, cantripId];
        }
      });
    },
    [spellcastingInfo],
  );

  // #212 QA-042: racial bonus cantrips are their own pick, on top of the
  // class cantrips. Separate pool, separate limit.
  const toggleBonusCantrip = useCallback(
    (cantripId: string): void => {
      setSelectedBonusCantrips((prev) => {
        if (prev.includes(cantripId)) {
          return prev.filter((id) => id !== cantripId);
        } else {
          const maxBonus = racialSpells.bonusCantrips;
          if (prev.length >= maxBonus) {
            return prev; // Don't add if at limit
          }
          return [...prev, cantripId];
        }
      });
    },
    [racialSpells.bonusCantrips],
  );

  // ⚡ Bolt: Wrapped toggleSpell in useCallback to ensure reference stability and prevent redundant child re-renders
  const toggleSpell = useCallback(
    (spellId: string): void => {
      logger.debug('🪄 [useSpellSelection] toggleSpell called:', spellId);
      setSelectedSpells((prev) => {
        const isRemoving = prev.includes(spellId);
        const maxSpells = spellcastingInfo?.spellsKnown || 0;

        let newSelection: string[];
        if (isRemoving) {
          newSelection = prev.filter((id) => id !== spellId);
        } else {
          // Check if we've reached the limit
          if (prev.length >= maxSpells) {
            logger.warn('🚫 [useSpellSelection] Spell limit reached, cannot add more spells');
            return prev; // Don't add if at limit
          }
          newSelection = [...prev, spellId];
        }

        logger.debug('🪄 [useSpellSelection] selectedSpells updated:', {
          action: isRemoving ? 'removed' : 'added',
          spellId,
          previousCount: prev.length,
          newCount: newSelection.length,
          newSelection,
        });

        return newSelection;
      });
    },
    [spellcastingInfo],
  );

  // ⚡ Bolt: Wrapped clearSelections in useCallback to ensure reference stability and prevent redundant child re-renders
  const clearSelections = useCallback((): void => {
    setSelectedCantrips([]);
    setSelectedSpells([]);
    setSelectedBonusCantrips([]);
  }, []);

  // #212: dedupe helper — the save joins class + bonus + automatic racial
  // cantrips, and a Drow who toggles an automatic cantrip would save it twice.
  const dedupeIds = (ids: string[]): string[] => [...new Set(ids)];

  // Validation delegated to useSpellSelectionValidation hook
  // #212 QA-042: validate the combined cantrip pools (class + bonus + racial auto).
  // Memoized: a fresh array literal here would be a new identity every render,
  // re-firing the validation effect forever (the frontend CI hang).
  const allSelectedCantrips = useMemo(
    () => dedupeIds([...selectedCantrips, ...selectedBonusCantrips, ...racialSpells.cantrips]),
    [selectedCantrips, selectedBonusCantrips, racialSpells.cantrips],
  );
  const { validation, canProceed } = useSpellSelectionValidation({
    character,
    selectedCantrips: allSelectedCantrips,
    selectedSpells,
    availableCantrips,
    availableSpells,
  });

  // Save to character and database
  // ⚡ Bolt: Wrapped updateCharacterSpells in useCallback to ensure reference stability and prevent redundant child re-renders
  const updateCharacterSpells = useCallback(async (): Promise<void> => {
    if (!character || !character.id) {
      return;
    }

    // Do not save or dispatch if current selection is invalid
    if (!validation.valid) {
      return;
    }

    setIsSavingSpells(true);
    try {
      // Combine cantrips and spells for API call.
      // #212 QA-042: class cantrips + racial bonus picks + automatic racial cantrips.
      // Deduped: a Drow who toggles an automatic cantrip would otherwise save it twice.
      const allCantrips = dedupeIds([
        ...selectedCantrips,
        ...selectedBonusCantrips,
        ...racialSpells.cantrips,
      ]);
      const allSpells = [...allCantrips, ...selectedSpells];

      // Save to database first
      await characterSpellService.saveCharacterSpells(character.id, {
        spells: allSpells,
        className: character.class?.name || '',
      });

      // Then update local context
      dispatch({
        type: 'UPDATE_CHARACTER',
        payload: {
          cantrips: allCantrips,
          knownSpells: selectedSpells,
        },
      });
    } catch (error) {
      logger.error('Failed to save character spells:', error);
      setSpellsError(error instanceof Error ? error.message : 'Failed to save spells');
      throw error; // Re-throw so calling components can handle
    } finally {
      setIsSavingSpells(false);
    }
  }, [
    character,
    validation.valid,
    selectedCantrips,
    selectedBonusCantrips,
    selectedSpells,
    racialSpells.cantrips,
    dispatch,
    setSpellsError,
  ]);

  // Auto-save selections to character immediately when they change
  useEffect(() => {
    if (character) {
      // Only log when there are actual changes to reduce noise
      // #212 QA-042: include the bonus pool in the combined cantrips.
      // Deduped for the same reason as allSelectedCantrips above.
      const combinedCantrips = dedupeIds([
        ...selectedCantrips,
        ...selectedBonusCantrips,
        ...racialSpells.cantrips,
      ]);
      const currentCantrips = character.cantrips || [];
      const currentSpells = character.knownSpells || [];
      const cantripsChanged =
        JSON.stringify([...combinedCantrips].sort()) !==
        JSON.stringify([...currentCantrips].sort());
      const spellsChanged =
        JSON.stringify([...selectedSpells].sort()) !== JSON.stringify([...currentSpells].sort());

      if (cantripsChanged || spellsChanged) {
        logger.debug('🔄 [useSpellSelection] Auto-saving spell selections to character context:', {
          characterId: character.id,
          cantrips: combinedCantrips,
          knownSpells: selectedSpells,
          cantripCount: combinedCantrips.length,
          spellCount: selectedSpells.length,
        });
        dispatch({
          type: 'UPDATE_CHARACTER',
          payload: {
            cantrips: combinedCantrips,
            knownSpells: selectedSpells,
          },
        });
      }
    }
  }, [
    selectedCantrips,
    selectedBonusCantrips,
    selectedSpells,
    racialSpells.cantrips,
    character,
    dispatch,
  ]);

  // #320 CR-012/item 3: a High Elf Wizard's bonus list IS the class list, so
  // the same cantrip could be picked in both pools; the save dedupes and the
  // count validation then mismatches. Each pool's options exclude the other
  // pool's picks. A pick never disappears from its own list.
  // #2327: nor one that the race gives, or the pick would be lost.
  const exclusiveFilteredCantrips = useMemo(
    () =>
      filteredCantrips.filter(
        (spell) =>
          !selectedBonusCantrips.includes(spell.id) && !racialSpells.cantrips.includes(spell.id),
      ),
    [filteredCantrips, selectedBonusCantrips, racialSpells.cantrips],
  );
  const exclusiveBonusCantripOptions = useMemo(
    () => filteredBonusCantrips.filter((spell) => !selectedCantrips.includes(spell.id)),
    [filteredBonusCantrips, selectedCantrips],
  );

  return useMemo(
    () => ({
      // Character and class info
      character,
      isSpellcaster,
      spellcastingInfo,

      // Available spells
      availableCantrips,
      availableSpells,
      racialSpells,

      // Loading states
      isLoadingSpells,
      spellsError,

      // Current selections
      selectedCantrips,
      selectedSpells,
      selectedBonusCantrips,

      // Selection actions
      toggleCantrip,
      toggleSpell,
      toggleBonusCantrip,
      clearSelections,

      // Filtering
      searchTerm,
      setSearchTerm,
      filters,
      setFilters,
      filteredCantrips: exclusiveFilteredCantrips,
      filteredSpells,
      // #320 CR-008: the bonus pick is drawn from its source list.
      // #320 CR-012/item 3: minus cantrips already picked in the class pool.
      bonusCantripOptions: exclusiveBonusCantripOptions,

      // Validation
      validation,
      canProceed,

      // Save to character and database
      updateCharacterSpells,
      isSavingSpells,

      // Retry functionality
      refetchSpells,
    }),
    [
      character,
      isSpellcaster,
      spellcastingInfo,
      availableCantrips,
      availableSpells,
      racialSpells,
      isLoadingSpells,
      spellsError,
      selectedCantrips,
      selectedSpells,
      selectedBonusCantrips,
      toggleCantrip,
      toggleSpell,
      toggleBonusCantrip,
      clearSelections,
      searchTerm,
      setSearchTerm,
      filters,
      setFilters,
      filteredSpells,
      exclusiveFilteredCantrips,
      exclusiveBonusCantripOptions,
      validation,
      canProceed,
      updateCharacterSpells,
      isSavingSpells,
      refetchSpells,
    ],
  );
}
