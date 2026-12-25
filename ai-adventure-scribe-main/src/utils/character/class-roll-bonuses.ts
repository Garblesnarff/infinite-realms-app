import { parseClassLevels } from './data-transformers';
import { abilityModifier } from '../../../shared/ability-modifier';
import { classLevelOf } from '../../../shared/class-level';
import {
  auraOfProtectionBonus,
  dangerSenseApplies,
  jackOfAllTradesBonus,
} from '../../../shared/class-roll-features';

/** A loaded sheet, or the raw session character: `class` is an object or a name. */
interface ClassedHero {
  class?: unknown;
  level?: unknown;
  classLevels?: unknown;
  class_levels?: unknown;
}

const levelOf = (hero: ClassedHero): number => (typeof hero.level === 'number' ? hero.level : 1);

/** The hero's levels in one class, from either shape. */
export function heroClassLevel(hero: ClassedHero, className: string): number {
  const own = hero.class;
  const name = typeof own === 'string' ? own : (own as { name?: string } | null | undefined)?.name;
  return classLevelOf(
    {
      class: name ?? null,
      level: levelOf(hero),
      classLevels: hero.classLevels ?? parseClassLevels(hero.class_levels),
    },
    className,
  );
}

export const jackOfAllTradesOf = (hero: ClassedHero): number =>
  jackOfAllTradesBonus(heroClassLevel(hero, 'Bard'), levelOf(hero));

export const hasDangerSense = (
  hero: ClassedHero & { conditions?: ReadonlyArray<{ name: string }> },
): boolean =>
  dangerSenseApplies(
    heroClassLevel(hero, 'Barbarian'),
    hero.conditions?.map((condition) => condition.name),
  );

/** The hero's own Aura of Protection. Outside a fight the sheet knows no other Paladin. */
export function ownAuraOfProtection(
  hero: ClassedHero & {
    abilityScores?: { charisma?: { score?: number; modifier?: number } } | null;
  },
): number {
  const charisma = hero.abilityScores?.charisma;
  return auraOfProtectionBonus(
    heroClassLevel(hero, 'Paladin'),
    charisma?.modifier ?? abilityModifier(charisma?.score ?? 10),
  );
}
