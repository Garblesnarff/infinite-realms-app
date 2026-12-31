/**
 * Resistance Resolver Module
 *
 * Extracts and deduplicates the resistance/vulnerability/immunity
 * aggregation logic that was repeated across resolveAttack and
 * resolveSpellAttack.
 *
 * Pure function - no database access.
 *
 * @module server/services/combat/resistance-resolver
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import { racialTraitsOf } from '../../../../shared/racial-traits';

import type { CreatureStats } from '../../../../db/schema/index';
import type { DamageType } from '../../types/combat.js';

/**
 * Aggregated resistance information for a target
 */
export interface AggregatedDefenses {
  resistances: DamageType[];
  vulnerabilities: DamageType[];
  immunities: DamageType[];
}

/**
 * Aggregate resistances, vulnerabilities, and immunities for a combat target.
 *
 * Prioritizes participant-level modifications (e.g., from spells or effects)
 * but falls back to base creature stats if no participant-level overrides exist.
 *
 * This logic was duplicated in resolveAttack and resolveSpellAttack.
 *
 * @param participant - The combat participant (with damageResistances, damageVulnerabilities, damageImmunities)
 * @param stats - The base creature stats (with resistances, vulnerabilities, immunities), or null
 * @returns Aggregated defenses for use in damage calculation
 */
export function aggregateResistances(
  participant: any,
  stats: CreatureStats | null,
): AggregatedDefenses {
  const resistances = (
    participant.damageResistances?.length ? participant.damageResistances : stats?.resistances || []
  ) as DamageType[];
  const vulnerabilities = (
    participant.damageVulnerabilities?.length
      ? participant.damageVulnerabilities
      : stats?.vulnerabilities || []
  ) as DamageType[];
  const immunities = (
    participant.damageImmunities?.length ? participant.damageImmunities : stats?.immunities || []
  ) as DamageType[];

  return { resistances, vulnerabilities, immunities };
}

/**
 * #2327: a participant with what the hero's race resists. It is read from the character each time, so
 * a hero who is in a fight already has it too. A creature comes back unchanged.
 */
export function withRacialDefenses<T>(
  participant: T,
  hero: { race: string | null; subrace: string | null } | null | undefined,
  stats?: Pick<CreatureStats, 'resistances' | 'immunities'> | null,
): T {
  const { resistances, immunities } = racialTraitsOf(hero?.race, hero?.subrace);
  if (!resistances.length && !immunities.length) return participant;
  const row = participant as { damageResistances?: string[]; damageImmunities?: string[] };
  // A filled list on the participant hides the one of the stats, so both go in.
  const merged = (
    stored: string[] | null | undefined,
    base: unknown,
    racial: typeof resistances,
  ): string[] => [
    ...new Set([
      ...(stored?.length ? stored : ((base as string[] | null | undefined) ?? [])),
      ...racial.map((defense) => defense.damageType),
    ]),
  ];
  return {
    ...participant,
    damageResistances: merged(row.damageResistances, stats?.resistances, resistances),
    damageImmunities: merged(row.damageImmunities, stats?.immunities, immunities),
  };
}

/** The three damage types Rage resists (2014 SRD 5.1). */
export const RAGE_RESISTANCES: DamageType[] = ['bludgeoning', 'piercing', 'slashing'];

/**
 * Adds Rage's resistances to a target's own. The types are merged, not replaced, so a racial
 * resistance survives; a type named twice is listed once, so the damage calculator halves it once.
 */
export function withRageResistances(
  defenses: AggregatedDefenses,
  raging: boolean,
): AggregatedDefenses {
  if (!raging) return defenses;
  return {
    ...defenses,
    resistances: [...new Set([...defenses.resistances, ...RAGE_RESISTANCES])],
  };
}
