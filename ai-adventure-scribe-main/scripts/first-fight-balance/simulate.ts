/**
 * Simulated first fights for a solo hero (#2083, #572).
 *
 * Every rule that decides a number comes from the engine: seating (`expandParticipantInputs`),
 * the stat ladder, party scaling, `resolveAttackRules`, `checkHit`, `calculateDamage`,
 * `HPMechanics` (with its per-hit ceiling on player characters), initiative order, Extra Attack
 * and the seeded dice. This file only plays the turns.
 *
 * The turns are played at contact range (or with no map, see `Geometry`), one attack action
 * each, at-will options only: no
 * healing, levelled spells, rage, smite, Second Wind, flight or talk. A hero at 0 HP has lost
 * (a solo hero has nobody to get them up). Creature special abilities and Multiattack do not
 * run, as in the engine.
 *
 * A boss with authored Boss Moves uses them after the hero's turn (#2281). The hero never spends
 * Defy and never dodges a telegraphed Finale, so the real win share is a little higher.
 */
import { rollD20Pair } from '../../server-bun/src/lib/dice.js';
import { setRngSeed } from '../../server-bun/src/lib/rng.js';
import {
  bossMoveDamage,
  chooseRoundBossMove,
  moveKey,
  rollBossMoveDamage,
  type AuthoredBossMove,
  type BossMoveAbility,
} from '../../server-bun/src/services/combat/boss-moves.js';
import {
  resolveAttackRules,
  type WeaponRuleProfile,
} from '../../server-bun/src/services/combat/combat-rules.js';
import { resolveCombatantStats } from '../../server-bun/src/services/combat/combatant-stat-resolution.js';
import { calculateDamage } from '../../server-bun/src/services/combat/damage-calculator.js';
import { expandParticipantInputs } from '../../server-bun/src/services/combat/encounter-sizing.js';
import { checkHit } from '../../server-bun/src/services/combat/hit-check.js';
import { HPMechanics } from '../../server-bun/src/services/combat/hp-mechanics.js';
import { InitiativeMechanics } from '../../server-bun/src/services/combat/initiative-mechanics.js';
import { deriveNpcFallbackProfile } from '../../server-bun/src/services/combat/npc-stat-fallback.js';
import { scaleMonsterForParty } from '../../server-bun/src/services/combat/party-scaling.js';
import { wouldRelentlessEnduranceTrigger } from '../../server-bun/src/services/combat/relentless-endurance.js';
import { GENERIC_NPC_STATS } from '../../server-bun/src/services/combat/srd-monster-resolution.js';
import { abilityModifier } from '../../shared/ability-modifier';
import { proficiencyBonus } from '../../shared/proficiency-bonus';

import type { CampaignMonsterIndex } from '../../server-bun/src/services/combat/campaign-monster-index.js';
import type { EncounterDifficulty } from '../../server-bun/src/services/combat/encounter-sizing.js';
import type { MonsterAttack } from '../../server-bun/src/services/combat/monster-attack-profile.js';
import type { DamageType } from '../../server-bun/src/types/combat.js';

export interface Cantrip {
  name: string;
  damageDice: string;
  damageType: string;
  rangeFeet: number;
  /** Absent for a save cantrip. */
  attackType?: 'ranged' | 'melee';
  /** `dex`, `con`, ... for a save cantrip. */
  saveAbility?: string;
  halfOnSave: boolean;
}

export interface HeroSheet {
  name: string;
  race: string;
  level: number;
  maxHp: number;
  armorClass: number;
  strength: number;
  dexterity: number;
  spellModifier: number;
  /** Equipped weapon profiles from `listEquippedWeaponProfiles`. */
  weapons: WeaponRuleProfile[];
  cantrips: Cantrip[];
  fightingStyles?: unknown;
  /** Weapon attacks in one Attack action (`attackActionSwings`). */
  swings: number;
  resistances: string[];
  /** The hero's save bonuses. Absent: a bare d20, as before #2281. */
  saves?: Partial<Record<BossMoveAbility, number>>;
}

export interface Foe {
  name: string;
  /** `campaign`, `srd`, or `generic` when no stat block exists. */
  source: string;
  maxHp: number;
  armorClass: number;
  initiativeModifier: number;
  attack: MonsterAttack;
  abilityScores: Record<string, number>;
  resistances: string[];
  immunities: string[];
  vulnerabilities: string[];
  mook: boolean;
  bossMoves?: AuthoredBossMove[];
}

export interface DeclaredCreature {
  name: string;
  /** How many the DM declares. */
  count: number;
}

/**
 * The hostile seats the engine places for what the DM declares, with the numbers each one
 * fights on: the same order of steps as `CombatEncounterService.startCombat` for a hero who
 * has no database NPC rows.
 */
export function buildFoes(input: {
  index: CampaignMonsterIndex;
  declared: DeclaredCreature[];
  difficulty: EncounterDifficulty | null;
  /** Pass false to seat the declared count as it was before the solo cap (#2083). */
  soloCap?: boolean;
}): Foe[] {
  const inputs: Array<{ name: string; characterId?: string | null }> = [
    { name: 'Hero', characterId: 'hero' },
    ...input.declared.flatMap(({ name, count }) =>
      Array.from({ length: count }, (_, i) => ({
        name: count === 1 ? name : `${name} ${i + 1}`,
      })),
    ),
  ];
  const seated = expandParticipantInputs(inputs, {
    difficulty: input.difficulty,
    index: input.index,
    ...(input.soloCap === false ? {} : { partySize: 1 }),
  }) as Array<{ name: string; characterId?: string | null; monsterId?: string | null }>;

  return seated
    .filter((seat) => !seat.characterId)
    .map((seat) => {
      const monster = resolveCombatantStats(input.index, seat.monsterId, seat.name);
      const stats = monster ?? GENERIC_NPC_STATS;
      const fallback = monster
        ? null
        : deriveNpcFallbackProfile({ npcName: seat.name, knownMaxHp: null, grounded: null });
      const profile = fallback?.profile ?? monster?.attackProfile ?? null;
      const scaled = monster
        ? scaleMonsterForParty({
            rawMaxHp: monster.maxHp,
            rawCurrentHp: monster.maxHp,
            attackProfile: profile,
            partySize: 1,
          })
        : null;
      const attack = (scaled?.attackProfile ?? profile)?.attacks[0];
      if (!attack) throw new Error(`No attack for ${seat.name}`);
      return {
        name: seat.name,
        source: monster?.source ?? 'generic',
        maxHp: scaled?.maxHp ?? stats.maxHp,
        armorClass: stats.armorClass,
        initiativeModifier: monster?.initiativeModifier ?? 0,
        attack,
        abilityScores: (monster?.abilityScores ?? {}) as Record<string, number>,
        resistances: monster?.damageResistances ?? [],
        immunities: monster?.damageImmunities ?? [],
        vulnerabilities: monster?.damageVulnerabilities ?? [],
        mook: monster?.mook === true,
        ...(monster?.bossMoves?.length ? { bossMoves: monster.bossMoves } : {}),
      };
    });
}

/**
 * `contact`: a battle map with the two 5 feet apart, so a ranged attack has disadvantage.
 * `no-map`: the engine judges no distance, as in a fight whose combatants have no positions.
 */
export type Geometry = 'contact' | 'no-map';

const geometryFor = (geometry: Geometry) =>
  geometry === 'contact' ? { distanceFeet: 5, hasLineOfSight: true, cover: 0 as const } : undefined;

const averageRoll = (dice: string): number => {
  const [count = 0, sides = 0] = dice.split('d').map(Number);
  return (count * (sides + 1)) / 2;
};

/** Chance a d20 attack lands, and the chance it is a natural 20. */
function hitChance(
  attackBonus: number,
  targetAc: number,
  advantage: boolean,
  disadvantage: boolean,
): { hit: number; crit: number } {
  const hit = Math.min(0.95, Math.max(0.05, (21 + attackBonus - targetAc) / 20));
  const combine = (p: number): number => (advantage ? 1 - (1 - p) ** 2 : disadvantage ? p ** 2 : p);
  return { hit: combine(hit), crit: combine(0.05) };
}

export interface HeroOption {
  label: string;
  swings: number;
  attackBonus: number;
  saveDc?: number;
  saveAbility?: string;
  halfOnSave: boolean;
  advantage: boolean;
  disadvantage: boolean;
  damageDice: string;
  damageBonus: number;
  damageType: string;
  /** Two-Weapon Fighting's bonus-action swing, when the hero wields two light melee weapons. */
  offHand?: { damageDice: string; damageBonus: number };
  expectedDamage: number;
}

/** Every at-will thing the hero can do to this foe, best first. */
export function heroOptions(
  hero: HeroSheet,
  foe: Foe,
  geometry: Geometry = 'contact',
): HeroOption[] {
  const rulesFor = (weapon: WeaponRuleProfile, offHand = false) =>
    resolveAttackRules({
      strength: hero.strength,
      dexterity: hero.dexterity,
      level: hero.level,
      baseTargetAc: foe.armorClass,
      weapon,
      geometry: geometryFor(geometry),
      fightingStyles: hero.fightingStyles,
      offHand,
    });
  const damageOf = (dice: string, bonus: number, p: { hit: number; crit: number }): number =>
    p.hit * Math.max(0, averageRoll(dice) + bonus) + p.crit * averageRoll(dice);

  const lightMelee = hero.weapons.filter((w) => w.light === true && w.meleeWeapon === true);
  const options: HeroOption[] = [];
  for (const weapon of hero.weapons) {
    const rules = rulesFor(weapon);
    const chance = hitChance(
      rules.attackBonus,
      rules.targetAc,
      rules.advantage,
      rules.disadvantage,
    );
    const second =
      weapon.light === true && weapon.meleeWeapon === true
        ? (lightMelee.find((w) => w !== weapon) ??
          ((weapon.quantity ?? 1) > 1 ? weapon : undefined))
        : undefined;
    const offHand = second
      ? { damageDice: second.damageDice, damageBonus: rulesFor(second, true).damageBonus }
      : undefined;
    options.push({
      label: weapon.name,
      swings: hero.swings,
      attackBonus: rules.attackBonus,
      halfOnSave: false,
      advantage: rules.advantage,
      disadvantage: rules.disadvantage,
      damageDice: weapon.damageDice,
      damageBonus: rules.damageBonus,
      damageType: weapon.damageType,
      ...(offHand ? { offHand } : {}),
      expectedDamage:
        hero.swings * damageOf(weapon.damageDice, rules.damageBonus, chance) +
        (offHand ? damageOf(offHand.damageDice, offHand.damageBonus, chance) : 0),
    });
  }

  const spellAttackBonus = hero.spellModifier + proficiencyBonus(hero.level);
  for (const cantrip of hero.cantrips) {
    const base = {
      label: cantrip.name,
      swings: 1,
      attackBonus: spellAttackBonus,
      halfOnSave: cantrip.halfOnSave,
      damageDice: cantrip.damageDice,
      damageBonus: 0,
      damageType: cantrip.damageType,
    };
    if (cantrip.saveAbility) {
      const saveDc = 8 + spellAttackBonus;
      const saveBonus = abilityModifier(foe.abilityScores[cantrip.saveAbility] ?? 10);
      const saves = Math.min(1, Math.max(0, (21 + saveBonus - saveDc) / 20));
      options.push({
        ...base,
        saveDc,
        saveAbility: cantrip.saveAbility,
        advantage: false,
        disadvantage: false,
        expectedDamage:
          averageRoll(cantrip.damageDice) * (1 - saves + (cantrip.halfOnSave ? saves / 2 : 0)),
      });
      continue;
    }
    const rules = rulesFor({
      id: cantrip.name,
      name: cantrip.name,
      damageDice: '1d1',
      damageType: cantrip.damageType,
      normalRange: cantrip.rangeFeet,
      magicBonus: 0,
      finesse: false,
      ranged: cantrip.attackType !== 'melee',
      proficient: true,
    });
    const chance = hitChance(spellAttackBonus, rules.targetAc, rules.advantage, rules.disadvantage);
    options.push({
      ...base,
      advantage: rules.advantage,
      disadvantage: rules.disadvantage,
      expectedDamage: damageOf(cantrip.damageDice, 0, chance),
    });
  }
  return options.sort((a, b) => b.expectedDamage - a.expectedDamage);
}

function swing(option: HeroOption, damageDice: string, damageBonus: number, foe: Foe): number {
  let critical = false;
  let saved = false;
  if (option.saveDc !== undefined) {
    const bonus = abilityModifier(foe.abilityScores[option.saveAbility as string] ?? 10);
    saved = rollD20Pair(false, false).kept + bonus >= option.saveDc;
    if (saved && !option.halfOnSave) return 0;
  } else {
    const attackRoll = rollD20Pair(option.advantage, option.disadvantage).kept;
    const result = checkHit({
      attackRoll,
      attackBonus: option.attackBonus,
      targetAC: foe.armorClass,
    });
    if (!result.hit) return 0;
    critical = result.isCritical;
  }
  const { finalDamage } = calculateDamage({
    damageDice,
    damageBonus,
    damageType: option.damageType as DamageType,
    isCritical: critical,
    resistances: foe.resistances as DamageType[],
    vulnerabilities: foe.vulnerabilities as DamageType[],
    immunities: foe.immunities as DamageType[],
  });
  return Math.max(0, saved ? Math.floor(finalDamage / 2) : finalDamage);
}

const MAX_ROUNDS = 100;

export function simulateFight(
  hero: HeroSheet,
  foes: Foe[],
  geometry: Geometry = 'contact',
): { won: boolean; rounds: number } {
  const options = foes.map((foe) => heroOptions(hero, foe, geometry)[0]);
  const foeRules = foes.map((foe) =>
    resolveAttackRules({
      strength: 10,
      dexterity: 10,
      level: 1,
      baseTargetAc: hero.armorClass,
      geometry: geometryFor(geometry),
      weapon: {
        id: foe.attack.name,
        name: foe.attack.name,
        damageDice: foe.attack.damageDice,
        damageType: foe.attack.damageType,
        normalRange: foe.attack.normalRange,
        ...(foe.attack.longRange ? { longRange: foe.attack.longRange } : {}),
        magicBonus: 0,
        finesse: false,
        ranged: foe.attack.ranged,
        proficient: true,
        fixedAttackBonus: foe.attack.attackBonus,
        fixedDamageBonus: foe.attack.damageBonus,
      },
    }),
  );

  const order = InitiativeMechanics.sortParticipants(
    [abilityModifier(hero.dexterity), ...foes.map((foe) => foe.initiativeModifier)].map(
      (initiativeModifier, seat) => ({
        seat,
        initiativeModifier,
        initiative: InitiativeMechanics.calculateInitiative(
          rollD20Pair(false, false).kept,
          initiativeModifier,
        ),
      }),
    ),
  );

  let heroHp = hero.maxHp;
  let enduranceLeft = hero.race.toLowerCase() === 'half-orc';
  const foeHp = foes.map((foe) => foe.maxHp);

  /** The hero takes one hit through the engine's HP rules. True when he falls. */
  const strikeHero = (amount: number, damageType: DamageType, isCriticalHit: boolean): boolean => {
    const hp = HPMechanics.calculateDamageResult(
      'hero',
      {
        currentHp: heroHp,
        maxHp: hero.maxHp,
        tempHp: 0,
        isConscious: true,
        deathSavesSuccesses: 0,
        deathSavesFailures: 0,
      },
      {
        damageResistances: hero.resistances as DamageType[],
        damageImmunities: [],
        damageVulnerabilities: [],
      },
      { damageAmount: Math.max(0, amount), damageType, isCriticalHit, targetIsPlayer: true },
    );
    if (
      enduranceLeft &&
      wouldRelentlessEnduranceTrigger({
        hpBefore: heroHp,
        newHp: hp.newCurrentHp,
        massiveDamage: hp.massiveDamage,
        isDead: hp.isDead,
      })
    ) {
      enduranceLeft = false;
      heroHp = 1;
      return false;
    }
    heroHp = hp.newCurrentHp;
    return heroHp <= 0;
  };

  // The Boss Move window, as `boss-move-window.ts` runs it after each hero turn.
  let frightened = false;
  let heroTurnsEnded = 0;
  let lastFiredRound: number | null = null;
  const movesUsed: string[] = [];
  const finaleTelegraph: Record<string, number> = {};
  const bossMoveWindow = (round: number): boolean => {
    heroTurnsEnded += 1;
    const choice = chooseRoundBossMove(
      foes.flatMap((foe, at) =>
        foe.bossMoves && foeHp[at]! > 0 ? [{ id: String(at), moves: foe.bossMoves }] : [],
      ),
      { round, lastFiredRound, heroTurnsEnded, movesUsed, finaleTelegraph },
      {
        currentHp: heroHp,
        maxHp: hero.maxHp,
        conditions: frightened ? ['frightened'] : [],
        isDodging: false,
        surrounded: foeHp.filter((hp) => hp > 0).length >= 4,
      },
    );
    if (!choice) return false;
    lastFiredRound = round;
    const { kind, move } = choice.decision;
    if (kind === 'telegraph') {
      finaleTelegraph[choice.bossId] = round;
      return false;
    }
    movesUsed.push(moveKey(choice.bossId, move.slot));
    const { attack } = foes[Number(choice.bossId)]!;
    const damage = (): number => rollBossMoveDamage(bossMoveDamage(attack, move.slot, hero.maxHp));
    const d20 = rollD20Pair(false, false).kept;
    if (move.effect.kind === 'strike') {
      const hit = d20 === 20 || (d20 !== 1 && d20 + attack.attackBonus >= hero.armorClass);
      return hit && strikeHero(damage(), attack.damageType, false);
    }
    const saved = d20 + (hero.saves?.[move.effect.ability] ?? 0) >= 8 + attack.attackBonus;
    if (move.effect.kind === 'frighten') {
      frightened = !saved;
      return false;
    }
    const full = damage();
    return strikeHero(saved ? Math.floor(full / 2) : full, attack.damageType, false);
  };

  for (let round = 1; round <= MAX_ROUNDS; round += 1) {
    for (const { seat } of order) {
      if (seat === 0) {
        const attacks = options[0]?.swings ?? 1;
        for (let i = 0; i <= attacks; i += 1) {
          const standing = foeHp.map((hp, at) => ({ hp, at })).filter((f) => f.hp > 0);
          const target = standing.sort((a, b) => a.hp - b.hp)[0];
          if (!target) return { won: true, rounds: round };
          const best = options[target.at] as HeroOption;
          // Frightened: disadvantage on his attacks.
          const option = frightened ? { ...best, disadvantage: true } : best;
          const isOffHand = i === attacks;
          if (isOffHand && !option.offHand) continue;
          const dealt = isOffHand
            ? swing(
                option,
                option.offHand!.damageDice,
                option.offHand!.damageBonus,
                foes[target.at]!,
              )
            : swing(option, option.damageDice, option.damageBonus, foes[target.at]!);
          foeHp[target.at] = foes[target.at]!.mook && dealt > 0 ? 0 : target.hp - dealt;
        }
        if (foeHp.every((hp) => hp <= 0)) return { won: true, rounds: round };
        frightened = false;
        if (bossMoveWindow(round)) return { won: false, rounds: round };
        continue;
      }

      const at = seat - 1;
      if ((foeHp[at] ?? 0) <= 0) continue;
      const foe = foes[at]!;
      const rules = foeRules[at]!;
      const attackRoll = rollD20Pair(rules.advantage, rules.disadvantage).kept;
      const result = checkHit({
        attackRoll,
        attackBonus: rules.attackBonus,
        targetAC: rules.targetAc,
      });
      if (!result.hit) continue;
      const damage = calculateDamage({
        damageDice: foe.attack.damageDice,
        damageBonus: rules.damageBonus,
        damageType: foe.attack.damageType,
        isCritical: result.isCritical,
      });
      const fell = strikeHero(damage.finalDamage, foe.attack.damageType, result.isCritical);
      if (fell) return { won: false, rounds: round };
    }
  }
  return { won: false, rounds: MAX_ROUNDS };
}

export interface FightResult {
  runs: number;
  winShare: number;
  dropShare: number;
  medianRounds: number;
}

/** Many fights from one seed, so the same table can be made again. */
export function simulateMany(
  hero: HeroSheet,
  foes: Foe[],
  runs: number,
  seed: number,
  geometry: Geometry = 'contact',
): FightResult {
  setRngSeed(seed);
  try {
    const fights = Array.from({ length: runs }, () => simulateFight(hero, foes, geometry));
    const rounds = fights.map((f) => f.rounds).sort((a, b) => a - b);
    const wins = fights.filter((f) => f.won).length;
    return {
      runs,
      winShare: wins / runs,
      // A fight that hits the round limit is a loss without a drop.
      dropShare: fights.filter((f) => !f.won && f.rounds < MAX_ROUNDS).length / runs,
      medianRounds: rounds[Math.floor(rounds.length / 2)] ?? 0,
    };
  } finally {
    setRngSeed(undefined);
  }
}
