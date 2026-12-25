/**
 * Healing spells in a fight (#2271): Cure Wounds, Healing Word, Mass Healing Word (2014 SRD 5.1).
 *
 * The dice, the number of creatures and the creatures it does not work on stand in the spell data.
 */
import { vitalStateOf } from './vital-state.js';
import { discipleOfLifeBonus, hasSupremeHealing } from '../../../../shared/class-healing-features';
import { rollDie } from '../../lib/rng.js';
import { checkLineOfSight, getDistance } from '../../tactical/engine.js';

import type { VitalsInput } from './vital-state.js';
import type { Spell } from '../../data/spellData.js';
import type { TacticalMap } from '../../tactical/types.js';

export interface HealingRoll {
  /** The dice of the slot, e.g. "2d8". */
  dice: string;
  rolls: number[];
  modifier: number;
  /** Disciple of Life, in `total`. */
  disciple: number;
  /** Supreme Healing: the dice are at their highest. */
  supreme: boolean;
  total: number;
}

/** The caster's level in Cleric when the caster is a Life cleric, else 0. */
export async function lifeClericLevel(characterId: string | null | undefined): Promise<number> {
  if (!characterId) return 0;
  const { subclassLevelOf } = await import('../character/subclass-level.js');
  return subclassLevelOf(characterId, 'Cleric', 'Life Domain');
}

/**
 * How many hit points one target of a healing spell regains, before the cap at its maximum. This is
 * the one place that computes the amount: a feature that changes it (Disciple of Life) belongs here.
 */
export function rollHealingSpell(
  spell: Spell,
  slotLevel: number,
  spellcastingModifier: number,
  lifeLevel: number,
): HealingRoll {
  const match = /^(\d+)d(\d+) \+ MOD$/.exec(spell.healingByLevel?.[String(slotLevel)] ?? '');
  if (!match) throw new Error(`${spell.id} has no healing dice for a level ${slotLevel} slot`);
  const sides = Number(match[2]);
  const supreme = hasSupremeHealing(lifeLevel);
  const disciple = discipleOfLifeBonus(lifeLevel, slotLevel);
  const rolls = Array.from({ length: Number(match[1]) }, () => (supreme ? sides : rollDie(sides)));
  return {
    dice: `${match[1]}d${match[2]}`,
    rolls,
    modifier: spellcastingModifier,
    disciple,
    supreme,
    total:
      Math.max(
        0,
        rolls.reduce((sum, roll) => sum + roll, spellcastingModifier),
      ) + disciple,
  };
}

export type HealingTarget = VitalsInput & { name?: string | null; creatureType?: string | null };

/** Whether a creature type ("Undead (shapechanger)") is one of these kinds. */
export const isOfType = (
  creatureType: string | null | undefined,
  kinds: readonly string[] | undefined,
): boolean =>
  (kinds ?? []).some((kind) => (creatureType ?? '').toLowerCase().split(/\W+/).includes(kind));

const hasNoEffectOn = (spell: Spell, target: HealingTarget): boolean =>
  isOfType(target.creatureType, spell.noEffectOn);

export const missingHitPoints = (target: HealingTarget): number =>
  Math.max(0, target.maxHp - (target.status?.currentHp ?? target.maxHp));

/**
 * The party members a healing chip offers: hurt, in the spell's range and sight, the one with the
 * fewest hit points first. With no board, distance is not known and nobody is left out.
 */
export function healingChipTargets<
  P extends HealingTarget & { id: string; isActive?: boolean | null },
>(spell: Spell, casterId: string, participants: readonly P[], map: TacticalMap | null): P[] {
  const reachFeet = Number(/\d+/.exec(spell.range)?.[0] ?? 5);
  const caster = map?.entities.find((entity) => entity.id === casterId);
  return participants
    .filter((target) => {
      if (target.participantType !== 'player' || target.isActive === false) return false;
      if (healingObstacle(spell, target) || missingHitPoints(target) === 0) return false;
      if (!map || !caster || target.id === casterId) return true;
      const entity = map.entities.find((candidate) => candidate.id === target.id);
      return (
        !!entity &&
        getDistance(caster, entity) <= reachFeet &&
        checkLineOfSight(map, casterId, target.id)
      );
    })
    .sort((a, b) => (a.status?.currentHp ?? 0) - (b.status?.currentHp ?? 0));
}

/** Why this spell gives this creature nothing, or null. */
export function healingObstacle(
  spell: Spell,
  target: HealingTarget,
): { why: string; reason: string } | null {
  const name = target.name ?? 'the target';
  if (vitalStateOf(target) === 'dead') {
    return {
      why: `${name} is dead, and this spell does not bring back the dead`,
      reason: 'heal_target_dead',
    };
  }
  if (hasNoEffectOn(spell, target)) {
    return {
      why: `it does nothing for undead and constructs, and ${name} is one`,
      reason: 'heal_no_effect',
    };
  }
  return null;
}

/** Why this cast cannot heal, asked before anything is spent, or null. */
export function healingRefusal(
  spell: Spell,
  targets: readonly HealingTarget[],
): { why: string; reason: string } | null {
  if (!targets.length) {
    return { why: 'name who receives it and cast it again', reason: 'heal_no_target' };
  }
  const most = spell.healingTargets ?? 1;
  if (targets.length > most) {
    return {
      why: `it heals at most ${most === 1 ? 'one creature' : `${most} creatures`} — name fewer and cast it again`,
      reason: 'heal_too_many_targets',
    };
  }
  const able = targets.filter((target) => !healingObstacle(spell, target));
  if (!able.length) return healingObstacle(spell, targets[0]);
  if (able.every((target) => missingHitPoints(target) === 0)) {
    return {
      why:
        able.length === 1
          ? `${able[0].name ?? 'the target'} is already at full health`
          : 'everybody you named is already at full health',
      reason: 'heal_target_full',
    };
  }
  return null;
}
