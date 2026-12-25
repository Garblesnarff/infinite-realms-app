import { abilityModifier } from '../../../shared/ability-modifier';
import { preparedSpellLimit, preparesFromClassList } from '../../../shared/prepared-spells';
import { highestSpellLevel } from '../../../shared/spell-slot-tables';
import { findSrdClass } from '../../../shared/srd-class-data';

import type { Character, Spell } from '@/types/character';

import { getClassSpells } from '@/data/spellOptions';

type Hero = Pick<Character, 'class' | 'level' | 'classLevels' | 'abilityScores'>;

export interface ClassSpellList {
  className: string;
  /** Each spell on the class list that the hero has a slot for. */
  spells: Spell[];
  /** How many of them the hero can prepare. */
  limit: number;
}

/**
 * #2327: a cleric, druid or paladin prepares from the whole class list (2014 5e). Null for every
 * other class. The server has the same rule in `prepareSpell`.
 */
export function classSpellListOf(character: Hero): ClassSpellList | null {
  const srdClass = findSrdClass(character.class?.name);
  if (!srdClass?.spellcasting || !preparesFromClassList(srdClass.name)) return null;
  const { name, spellcasting } = srdClass;
  const classLevels = character.classLevels ?? [];
  const level =
    (classLevels.length > 1 && classLevels.find((entry) => entry.className === name)?.level) ||
    character.level ||
    1;
  const highest = highestSpellLevel(name, level);
  const score = character.abilityScores?.[spellcasting.ability]?.score ?? 10;
  return {
    className: name,
    spells: getClassSpells(name).spells.filter((spell) => spell.level <= highest),
    limit: preparedSpellLimit(name, level, abilityModifier(score)) ?? 0,
  };
}
