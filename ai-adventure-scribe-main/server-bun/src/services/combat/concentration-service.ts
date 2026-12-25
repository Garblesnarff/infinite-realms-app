/**
 * Server-side concentration tracking (2014 5e, #621 Round 4).
 *
 * While a caster concentrates on a spell, every hit forces a Constitution
 * saving throw: DC 10 or half the damage taken, whichever is higher. A failed
 * save ends concentration. This module owns the table, the DC math, and the
 * save; POST /v1/characters/:id/damage calls `checkConcentrationOnDamage`
 * after every hit (combat and out-of-combat) via `applyNonAttackDamage`.
 *
 * @module server/services/combat/concentration-service
 */
import { and, desc, eq, or, sql } from 'drizzle-orm';

import { BLESS_SPELL_ID, BLESS_SPELL_NAME } from './bless-rider.js';
import { auraOfProtectionForCharacter } from './hero-save-features.js';
import { HEX_SPELL_NAME } from './hex-rider.js';
import { db } from '../../../../db/client';
import { characterConcentration, characterStats } from '../../../../db/schema/index';
import { abilityModifier } from '../../../../shared/ability-modifier.js';
import { auraOfProtectionWords } from '../../../../shared/class-roll-features.js';
import { hideCheckTargetNumbers } from '../../../../shared/show-target-numbers.js';
import { rollD20 } from '../../lib/dice.js';

export interface ConcentrationState {
  id: string;
  characterId: string;
  spellName: string;
  spellId: string | null;
  /**
   * The combat participant the spell was cast on, when it has a single target (#754).
   * Hex's extra 1d6 necrotic only applies to this participant; null for untargeted spells.
   */
  targetParticipantId: string | null;
  blessTargetParticipantIds: string[] | null;
  startedAt: Date | null;
}

/**
 * The 2014 concentration DC: 10 or half the damage taken, whichever is higher.
 * Pure, so the exact table the strategist asked for is pinned by unit test.
 */
export function concentrationSaveDc(damageTaken: number): number {
  return Math.max(10, Math.floor(Math.max(0, Math.trunc(damageTaken)) / 2));
}

/**
 * Start concentrating on a spell. 2014: a caster holds one concentration at a
 * time, so this replaces any existing row for the character.
 */
export async function startConcentration(
  characterId: string,
  spell: { name: string; id?: string },
  targets?: string | null | readonly string[],
): Promise<void> {
  const targetIds = typeof targets === 'string' ? [targets] : (targets ?? []);
  const spellId = spell.id?.toLowerCase();
  const spellName = spell.name.trim().toLowerCase();
  const singleTarget =
    spellId === 'hex' ||
    spellId === 'hunters-mark' ||
    (!spellId && (spellName === HEX_SPELL_NAME.toLowerCase() || spellName === "hunter's mark"));
  const bless =
    spellId === BLESS_SPELL_ID || (!spellId && spellName === BLESS_SPELL_NAME.toLowerCase());
  const values = {
    spellName: spell.name,
    spellId: spell.id ?? null,
    targetParticipantId: singleTarget ? (targetIds[0] ?? null) : null,
    blessTargetParticipantIds:
      bless && targetIds.length ? [...new Set(targetIds)].slice(0, 3) : null,
    startedAt: new Date(),
    updatedAt: new Date(),
  };
  await db
    .insert(characterConcentration)
    .values({ characterId, ...values })
    .onConflictDoUpdate({ target: characterConcentration.characterId, set: values });
}

/** The spell the character is concentrating on, or null when they are not. */
export async function getConcentration(characterId: string): Promise<ConcentrationState | null> {
  const [row] = await db
    .select({
      id: characterConcentration.id,
      characterId: characterConcentration.characterId,
      spellName: characterConcentration.spellName,
      spellId: characterConcentration.spellId,
      targetParticipantId: characterConcentration.targetParticipantId,
      blessTargetParticipantIds: characterConcentration.blessTargetParticipantIds,
      startedAt: characterConcentration.startedAt,
    })
    .from(characterConcentration)
    .where(eq(characterConcentration.characterId, characterId))
    .limit(1);
  return row ?? null;
}

/** The first active Bless naming this creature, including rows written before #895. */
export async function getConcentrationTargetingParticipant(
  participantId: string,
): Promise<ConcentrationState | null> {
  const [row] = await db
    .select({
      id: characterConcentration.id,
      characterId: characterConcentration.characterId,
      spellName: characterConcentration.spellName,
      spellId: characterConcentration.spellId,
      targetParticipantId: characterConcentration.targetParticipantId,
      blessTargetParticipantIds: characterConcentration.blessTargetParticipantIds,
      startedAt: characterConcentration.startedAt,
    })
    .from(characterConcentration)
    .where(
      and(
        sql`${participantId}::uuid = ANY(COALESCE(${characterConcentration.blessTargetParticipantIds}, ARRAY[${characterConcentration.targetParticipantId}]))`,
        or(
          eq(characterConcentration.spellId, BLESS_SPELL_ID),
          eq(characterConcentration.spellName, BLESS_SPELL_NAME),
        ),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Drop concentration. The delete is scoped to the exact row that was read, so
 * a new spell started between the check and the drop is never removed by a
 * stale failed save. Returns the spell name that was dropped, or null when
 * nothing matched.
 */
export async function dropConcentration(
  characterId: string,
  expectedId?: string,
): Promise<string | null> {
  const current = await getConcentration(characterId);
  if (!current) return null;
  if (expectedId && current.id !== expectedId) return null;
  await db
    .delete(characterConcentration)
    .where(
      expectedId
        ? and(
            eq(characterConcentration.characterId, characterId),
            eq(characterConcentration.id, expectedId),
          )
        : eq(characterConcentration.characterId, characterId),
    );
  return current.spellName;
}

async function constitutionModifier(characterId: string): Promise<number> {
  // character_stats has no unique constraint on character_id; order by
  // creation so the read is deterministic if duplicates ever exist.
  const [row] = await db
    .select({ constitution: characterStats.constitution })
    .from(characterStats)
    .where(eq(characterStats.characterId, characterId))
    .orderBy(desc(characterStats.createdAt))
    .limit(1);
  // One owner for the modifier rule (#616): shared/ability-modifier.ts.
  return abilityModifier(row?.constitution ?? 10);
}

/** Player-facing line for a broken concentration, in the engine-lines style. */
export function describeConcentrationBroken(name: string, spellName: string): string {
  return `${name} loses concentration on ${spellName}.`;
}

/** Player-facing line for a maintained concentration, so the DM can narrate the save. */
export function describeConcentrationMaintained(
  name: string,
  spellName: string,
  total: number,
  dc: number,
  showTargetNumbers = true,
  auraBonus = 0,
): string {
  const aura = auraBonus > 0 ? ` with ${auraOfProtectionWords(auraBonus)}` : '';
  const line = `${name} maintains concentration on ${spellName} (CON save ${total}${aura} vs DC ${dc}).`;
  return showTargetNumbers ? line : hideCheckTargetNumbers(line);
}

export interface ConcentrationCheckResult {
  /** Whether the character was concentrating when the damage landed. */
  hadConcentration: boolean;
  /** Whether a CON save was rolled (false when no concentration, no damage, or incapacitated). */
  saveTriggered: boolean;
  dc?: number;
  roll?: number;
  /** d20 + CON modifier + Aura of Protection. */
  total?: number;
  /** What Aura of Protection added, when it did (#2261). */
  auraBonus?: number;
  success?: boolean;
  dropped?: boolean;
  droppedSpell?: string;
  /** The spell being concentrated on, when there was one. */
  spellName?: string;
  /** True when concentration ended because the character was incapacitated, not from a failed save. */
  incapacitated?: boolean;
}

/**
 * After damage: when the character is concentrating and actually took damage,
 * roll a CON save against `concentrationSaveDc(damageTaken)`. A failed save
 * drops concentration. An incapacitated character (dying or dead) loses
 * concentration outright, no save — 2014 PHB. `rollD20Fn` exists so tests can
 * pin the die; production passes nothing and gets the server-owned `rollD20`.
 */
export async function checkConcentrationOnDamage(
  characterId: string,
  damageTaken: number,
  opts: { rollD20Fn?: () => number; incapacitated?: boolean } = {},
): Promise<ConcentrationCheckResult> {
  const current = await getConcentration(characterId);
  if (!current) return { hadConcentration: false, saveTriggered: false };
  if (opts.incapacitated) {
    const droppedSpell = (await dropConcentration(characterId, current.id)) ?? current.spellName;
    return {
      hadConcentration: true,
      saveTriggered: false,
      dropped: true,
      droppedSpell,
      spellName: current.spellName,
      incapacitated: true,
    };
  }
  const damage = Math.max(0, Math.trunc(damageTaken));
  // No damage taken, no save: a hit fully absorbed before it touches the
  // character does not threaten concentration.
  if (damage <= 0)
    return { hadConcentration: true, saveTriggered: false, spellName: current.spellName };

  const dc = concentrationSaveDc(damage);
  const roll = (opts.rollD20Fn ?? rollD20)();
  const auraBonus = await auraOfProtectionForCharacter(characterId);
  const total = roll + (await constitutionModifier(characterId)) + auraBonus;
  const success = total >= dc;
  let droppedSpell: string | undefined;
  if (!success) {
    droppedSpell = (await dropConcentration(characterId, current.id)) ?? current.spellName;
  }
  return {
    hadConcentration: true,
    saveTriggered: true,
    dc,
    roll,
    total,
    ...(auraBonus > 0 ? { auraBonus } : {}),
    success,
    dropped: !success,
    droppedSpell,
    spellName: current.spellName,
  };
}
