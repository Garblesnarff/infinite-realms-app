/**
 * #2291: what a resolved healing spell of a story turn does to the DM's request and reply. No
 * database here: the generate route loads this module, and story-healing.ts only when it is needed.
 */
import { isStoryHealingSpellId } from '../../../../shared/player-combat-spells.js';
import { resolveCatalogSpell } from '../../data/spellData.js';

interface Hero {
  id: string;
  name: string;
}

export type StoryHealing =
  /** The engine healed. The DM reads the line as a fact. */
  | { kind: 'healed'; line: string; hero: Hero }
  /** Nothing was spent. The player reads the line, and the DM is not asked. */
  | { kind: 'asks'; line: string }
  /**
   * The spell is for a creature of the story. The cast goes on as every other story cast: the gate
   * checks it, its slot is spent after the reply, and the DM tells the effect.
   */
  | { kind: 'tells'; slotLevel: number | null };

/** The fact for the DM, in the block shape of the other actions that the engine resolved. */
export function storyHealingDirective(line: string): string {
  return `<healing_spell>The player cast a healing spell. The engine has already resolved it: ${line} Do NOT request a roll for it. Do NOT invent a different amount of healing. Narrate the healing truthfully as part of the turn.</healing_spell>`;
}

const HEALING_ROLL =
  /\b(?:cure wounds|healing(?: word)?|hit points? (?:restored|regained|recovered)|hp (?:restored|regained|recovered)|health (?:restored|regained|recovered)|(?:restores?|regains?|recovers?|heals?) \S+)\b|^\W*heal\W*$/i;
/** "Potion of healing" and "the wound cannot heal" are not the hero's spell. */
const OTHER_ROLL = /\b(?:potion|not|cannot|never|prevents?|necrotic)\b|n['’]t\b/i;
/** "The priest's Cure Wounds", "Cure Wounds cast by the priest". */
const CASTER =
  /(\S+)['’]s (?:cure wounds|healing word|mass healing word|prayer|spell)|\bcast by (.+)/i;

const wordsOf = (text: string): string[] =>
  (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(
    (word) => !/^(?:the|an?|of)$/.test(word),
  );

/**
 * Drops the healing that the DM still declares for the hero: the engine rolled it, and the slot is
 * spent. The cast and the roll of somebody else stay.
 */
export function dropResolvedHealing(envelope: Record<string, unknown>, hero: Hero): void {
  const isHero = (who: string): boolean =>
    who === hero.id ||
    wordsOf(who).some((word) => [...wordsOf(hero.name), 'player', 'hero'].includes(word));
  const drop = (field: string, isDone: (entry: Record<string, unknown>) => boolean): void => {
    const entries = envelope[field];
    if (Array.isArray(entries)) {
      envelope[field] = entries.filter((entry) => !entry || !isDone(entry));
    }
  };
  drop('roll_requests', (roll) => {
    const purpose = String(roll.purpose ?? '');
    const caster = CASTER.exec(purpose);
    return (
      roll.type === 'damage' &&
      HEALING_ROLL.test(purpose) &&
      !OTHER_ROLL.test(purpose) &&
      (!caster || isHero(caster[1] ?? caster[2]))
    );
  });
  // The reply can start a fight, and the engine would cast the spell a second time in it.
  drop(
    'combat_actions',
    (action) =>
      action.action_type === 'cast_spell' &&
      isHero(String(action.actor_id ?? '')) &&
      isStoryHealingSpellId(resolveCatalogSpell(String(action.spell_id ?? ''))?.id),
  );
}
