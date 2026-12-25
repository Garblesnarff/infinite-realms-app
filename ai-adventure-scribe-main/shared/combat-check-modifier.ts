import { abilityModifier } from './ability-modifier';
import { JACK_OF_ALL_TRADES, jackOfAllTradesBonus } from './class-roll-features';
import { proficiencyBonus } from './proficiency-bonus';

export type CombatCheckModifierKind =
  | 'shove'
  | 'grapple'
  | 'escape'
  | 'hide'
  | 'search'
  | 'persuade'
  | 'intimidate';

export interface CombatCheckModifierProfile {
  scores: Partial<Record<'str' | 'dex' | 'wis' | 'cha', number>>;
  level: number;
  skillProficiencies?: readonly string[];
  /** Doubles the proficiency bonus of a skill the hero is proficient in. */
  expertiseProficiencies?: readonly string[];
  bardLevel?: number;
  /** The hero concentrates on Pass Without Trace: +10 to Dexterity (Stealth) checks (#2271). */
  passWithoutTrace?: boolean;
}

const skillName = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '');

const hasSkill = (skills: readonly string[] | undefined, skill: string): boolean => {
  const target = skillName(skill);
  return (skills ?? []).some((entry) => skillName(entry) === target);
};

const scoreOf = (
  profile: CombatCheckModifierProfile,
  ability: 'str' | 'dex' | 'wis' | 'cha',
): number => {
  const score = profile.scores[ability];
  return typeof score === 'number' && Number.isFinite(score) ? score : 10;
};

/** One skill's modifier, and the class feature or spell that is part of it. */
export interface CombatCheckModifier {
  modifier: number;
  feature?: string;
}

const skillModifier = (
  profile: CombatCheckModifierProfile,
  ability: 'str' | 'dex' | 'wis' | 'cha',
  skill: string,
): CombatCheckModifier => {
  const base = abilityModifier(scoreOf(profile, ability));
  if (hasSkill(profile.skillProficiencies, skill)) {
    const bonus = proficiencyBonus(profile.level);
    return hasSkill(profile.expertiseProficiencies, skill)
      ? { modifier: base + bonus * 2, feature: 'Expertise' }
      : { modifier: base + bonus };
  }
  const jack = jackOfAllTradesBonus(profile.bardLevel ?? 0, profile.level);
  return jack > 0 ? { modifier: base + jack, feature: JACK_OF_ALL_TRADES } : { modifier: base };
};

/** The single modifier owner shared by the client trays and server check resolver. */
export function combatCheckModifierDetail(
  profile: CombatCheckModifierProfile,
  kind: CombatCheckModifierKind,
): CombatCheckModifier {
  switch (kind) {
    case 'shove':
    case 'grapple':
      return skillModifier(profile, 'str', 'Athletics');
    case 'escape': {
      const athletics = skillModifier(profile, 'str', 'Athletics');
      const acrobatics = skillModifier(profile, 'dex', 'Acrobatics');
      return acrobatics.modifier > athletics.modifier ? acrobatics : athletics;
    }
    case 'hide': {
      const stealth = skillModifier(profile, 'dex', 'Stealth');
      if (!profile.passWithoutTrace) return stealth;
      return {
        modifier: stealth.modifier + 10,
        feature: [stealth.feature, 'Pass Without Trace'].filter(Boolean).join(' and '),
      };
    }
    case 'search':
      return skillModifier(profile, 'wis', 'Perception');
    case 'persuade':
      return skillModifier(profile, 'cha', 'Persuasion');
    case 'intimidate':
      return skillModifier(profile, 'cha', 'Intimidation');
  }
}

export function combatCheckModifierFor(
  profile: CombatCheckModifierProfile,
  kind: CombatCheckModifierKind,
): number {
  return combatCheckModifierDetail(profile, kind).modifier;
}
