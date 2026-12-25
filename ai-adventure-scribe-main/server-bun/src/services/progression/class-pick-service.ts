/**
 * Fighting Style, Expertise and Metamagic when a hero levels into them (#2261). The rule is in
 * shared/class-picks.ts. Each pick goes to the column where hero creation puts it.
 *
 * @module server/services/progression/class-pick-service
 */
import { eq } from 'drizzle-orm';

import { db } from '../../../../db/client';
import { characters } from '../../../../db/schema/index';
import {
  classPickRefusal,
  type ClassLevel,
  type ClassPick,
  type ClassPickHero,
  type OwedClassPick,
} from '../../../../shared/class-picks';
import { isMetamagicOptionId, METAMAGIC_OPTION_IDS } from '../../../../shared/metamagic-options';
import { BusinessLogicError } from '../../lib/errors.js';
import { parseProficiencyList } from '../../lib/parse-proficiency-list.js';
import { recomputeStoredArmorClass } from '../character/character-armor-class.js';
import { parseEnvelopeObject } from '../character-envelope.js';

import type { Character } from '../../../../db/schema/index';

const storedMetamagic = (character: Character): string[] => {
  const stored = parseEnvelopeObject(character.personalityNotes)?.metamagicOptions;
  return Array.isArray(stored) ? stored.filter(isMetamagicOptionId) : [];
};

export const classPickHeroOf = (
  character: Character,
  classLevels: readonly ClassLevel[],
): ClassPickHero => ({
  classLevels,
  fightingStyles: character.fightingStyles,
  skills: parseProficiencyList(character.skillProficiencies),
  expertise: parseProficiencyList(character.expertiseProficiencies),
  metamagic: storedMetamagic(character),
});

/** The columns that one pick changes. */
function changesOf(character: Character, pick: ClassPick): Partial<Character> {
  if (pick.kind === 'fighting-style') {
    const styles = Array.isArray(character.fightingStyles) ? character.fightingStyles : [];
    return { fightingStyles: [...styles, pick.style] };
  }
  if (pick.kind === 'expertise') {
    const expertise = parseProficiencyList(character.expertiseProficiencies);
    return { expertiseProficiencies: [...expertise, ...pick.skills].join(',') };
  }
  const known = [...storedMetamagic(character), ...pick.options];
  // The sheet knows the envelope by its lists. Older notes are plain text: they are kept in it.
  const stored =
    parseEnvelopeObject(character.personalityNotes) ??
    (character.personalityNotes ? { legacyNotes: character.personalityNotes } : {});
  const envelope = {
    traits: [],
    ideals: [],
    bonds: [],
    flaws: [],
    ...stored,
    metamagicOptions: METAMAGIC_OPTION_IDS.filter((id) => known.includes(id)),
  };
  return { personalityNotes: JSON.stringify(envelope) };
}

/** Write one owed pick. The caller holds the hero row. */
export async function takeClassPick(
  character: Character,
  owed: OwedClassPick,
  pick: ClassPick,
): Promise<void> {
  const refusal = classPickRefusal(owed, pick);
  if (refusal) throw new BusinessLogicError(refusal, { reason: 'not_allowed' });
  await db
    .update(characters)
    .set({ ...changesOf(character, pick), updatedAt: new Date() })
    .where(eq(characters.id, character.id));
  // Defense changes the armor class.
  if (pick.kind === 'fighting-style') {
    await recomputeStoredArmorClass(character.id, { heroChanged: true });
  }
}
