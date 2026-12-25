/**
 * #2291: what a resolved healing spell of a story turn does to the DM's request and reply. No
 * database here: the generate route loads this module, and story-healing.ts only when it is needed.
 */
import { isStoryHealingSpellId } from '../../../../shared/player-combat-spells.js';
import { resolveCatalogSpell } from '../../data/spellData.js';

export type StoryHealing =
  /** The engine healed. The DM reads the line as a fact. */
  | { kind: 'healed'; line: string }
  /** Nothing was spent. The player reads the line, and the DM is not asked. */
  | { kind: 'asks'; line: string }
  /**
   * The spell is for a creature of the story. The cast goes on as every other story cast: the gate
   * checks it, its slot is spent after the reply, and the DM tells the effect.
   */
  | { kind: 'tells' };

/** The fact for the DM, in the block shape of the other actions that the engine resolved. */
export function storyHealingDirective(line: string): string {
  return `<healing_spell>The player cast a healing spell. The engine has already resolved it: ${line} Do NOT request a roll for it. Do NOT invent a different amount of healing. Narrate the healing truthfully as part of the turn.</healing_spell>`;
}

/** Drops the healing that the DM still declares: the engine rolled it, and the slot is spent. */
export function dropResolvedHealing(envelope: Record<string, unknown>): void {
  const keep = (field: string, isHealing: (entry: Record<string, unknown>) => boolean): void => {
    const entries = envelope[field];
    if (Array.isArray(entries)) {
      envelope[field] = entries.filter((entry) => !entry || !isHealing(entry));
    }
  };
  keep(
    'roll_requests',
    (roll) =>
      roll.type === 'damage' && /heal|cure|restor|regain|recover/i.test(String(roll.purpose ?? '')),
  );
  // The reply can start a fight, and the engine would cast the spell a second time in it.
  keep(
    'combat_actions',
    (action) =>
      action.action_type === 'cast_spell' &&
      isStoryHealingSpellId(resolveCatalogSpell(String(action.spell_id ?? ''))?.id),
  );
}
