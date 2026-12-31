/**
 * Character Creation Wizard Spellcasting Step Validators
 *
 * Split out of wizard-validators.ts: validators specific to spell/cantrip
 * selection and class-specific spellcasting mechanics (prepared spells,
 * metamagic, pact magic).
 */

import { type ValidationResult } from './wizard-validators';

import type { Character } from '@/types/character';

import { calculateSpellsKnown } from '@/data/spellcastingFeatures';
import { wizardSpellcastingModifier } from '@/utils/character/spellcasting-modifier';
import { getAlwaysPreparedSpells } from '@/utils/character/subclass-grants';
import { getSpellcastingInfo, getRacialSpells } from '@/utils/spell-validation';

const VALID: ValidationResult = { isValid: true, message: '' };

function invalid(message: string, at: string): ValidationResult {
  return { isValid: false, message, at };
}

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** #2327: a hero does not leave this step with fewer cantrips or spells than the rules give. */
export function validateSpells(character: Character): ValidationResult {
  const info = character.class?.spellcasting
    ? getSpellcastingInfo(character.class, character.level || 1)
    : null;
  const racial = getRacialSpells(character.race?.name || '', character.subrace ?? undefined);
  const missing: string[] = [];

  // The cantrips that the race gives come by themselves. The bonus one of a High Elf is a pick.
  const own = new Set(character.cantrips ?? []);
  racial.cantrips.forEach((id) => own.delete(id));
  const classCantrips = info?.cantripsKnown ?? 0;
  const cantrips = classCantrips + racial.bonusCantrips - own.size;
  if (cantrips > 0) {
    const where = racial.bonusCantrips
      ? classCantrips > 0
        ? `One of your ${classCantrips + racial.bonusCantrips} comes from your race: pick it on the Racial tab.`
        : 'Pick it on the Racial tab.'
      : 'Pick on the Cantrips tab.';
    missing.push(
      `You need ${plural(cantrips, classCantrips ? 'more cantrip' : 'cantrip')}. ${where}`,
    );
  }

  const spells = (info?.spellsKnown ?? 0) - new Set(character.knownSpells ?? []).size;
  if (spells > 0) {
    missing.push(`You need ${plural(spells, 'more spell')}. Pick on the 1st Level tab.`);
  }

  return missing.length ? invalid(missing.join(' '), 'spells') : VALID;
}

export function validateAdvancedSpellcasting(character: Character): ValidationResult {
  const spellcasting = character.class?.spellcasting;
  if (!spellcasting) return VALID;

  const classId = character.class?.id?.toLowerCase() || '';
  const level = character.level || 1;

  // Spell preparation (Cleric, Druid, Paladin, Wizard)
  if (['cleric', 'druid', 'paladin', 'wizard'].includes(classId)) {
    const needed = calculateSpellsKnown(classId, level, wizardSpellcastingModifier(character));
    // The spells of a domain are always prepared, on top of the player's picks.
    const granted = getAlwaysPreparedSpells(character);
    const picked = (character.preparedSpells ?? []).filter((name) => !granted.includes(name));
    if (picked.length !== needed) {
      return invalid(
        `Please prepare ${plural(needed, 'spell')} for your ${character.class?.name}${
          picked.length ? `. You have ${picked.length}` : ''
        }`,
        'advancedSpells',
      );
    }
  }

  // Metamagic (Sorcerer level 3+)
  if (classId === 'sorcerer' && level >= 3) {
    const maxMetamagicOptions = level < 10 ? 2 : level < 17 ? 3 : 4;
    const metamagicCount = character.metamagicOptions?.length || 0;
    if (metamagicCount < maxMetamagicOptions) {
      return invalid(
        `Please select ${maxMetamagicOptions} metamagic option${maxMetamagicOptions > 1 ? 's' : ''} for your ${character.class?.name}`,
        'advancedSpells',
      );
    }
  }

  // Pact Magic (Warlock)
  if (classId === 'warlock') {
    const pactProgression =
      level === 1
        ? { spellsKnown: 2 }
        : level === 2
          ? { spellsKnown: 3 }
          : level === 3
            ? { spellsKnown: 4 }
            : { spellsKnown: Math.min(15, 2 + level) };
    const pactSpellCount = character.pactMagicSpells?.length || 0;
    if (pactSpellCount < pactProgression.spellsKnown) {
      return invalid(
        `Please select ${pactProgression.spellsKnown} pact magic spell${pactProgression.spellsKnown > 1 ? 's' : ''} for your ${character.class?.name}`,
        'advancedSpells',
      );
    }
  }

  return VALID;
}
