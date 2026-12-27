/**
 * Combat Data Access Module
 *
 * All database queries for the combat attack system:
 * - Ownership verification
 * - Participant/creature stats fetching
 * - Weapon CRUD operations
 *
 * @module server/services/combat/data-access
 */

/* eslint-disable max-lines */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { and, asc, desc, eq, exists, gt, inArray, or, isNotNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { ammunitionForWeapon, isAmmunition } from './ammunition.js';
import { parseHealingDice } from './combat-healing-dice.js';
import { isEquippedWeaponCandidate } from './combat-weapon-options.js';
import { withRacialDefenses } from './resistance-resolver.js';
import {
  catalogWeaponIsRanged,
  findCatalogWeapon,
  findMagicAlternateBaseWeaponIds,
  findMagicBaseWeapon,
  isUnarmedWeaponClaim,
  UNARMED_STRIKE,
  weaponProfileMatches,
} from './weapon-catalog.js';
import { bestWeaponFirst } from './weapon-grounding.js';
import { db } from '../../../../db/client';
import {
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  gameSessions,
  campaigns,
  weaponAttacks,
  creatureStats,
  characters,
  characterStats,
  combatParticipantConditions,
  conditionsLibrary,
  characterSpells,
  characterSpellSlots,
  spells,
  npcs,
  inventoryItems,
  characterEquipment,
} from '../../../../db/schema/index';
import { classLevelOf } from '../../../../shared/class-level';
import { isWeaponProficientWithAny } from '../../../../shared/weapon-proficiency';
import { resolveCatalogSpell } from '../../data/spellData.js';
import { BusinessLogicError, NotFoundError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { isAlreadyOnSheet, sheetItemNameSet } from '../character/sheet-item-names.js';
import { spellsNotPrepared, withSpellNames } from '../dm/castable-spells.js';

import type { WeaponRuleProfile } from './combat-rules.js';
import type { MonsterAttack } from './monster-attack-profile.js';
import type { WeaponAttack, CreatureStats, CombatParticipant } from '../../../../db/schema/index';
import type { CreateWeaponAttackInput } from '../../types/combat.js';

type EquippedWeaponCandidate = {
  id: string;
  name: string;
  itemType: string | null | undefined;
  magicBonus: number;
  properties: Record<string, unknown>;
  /** How many of this item the row holds. A premade's two shortswords are one row of two (#1639). */
  quantity: number;
};

/** The stored character columns that decide weapon proficiency. */
type EquippedWeaponOwner = {
  class: string | null;
  race: string | null;
  subrace: string | null;
};

/**
 * Whether this character is proficient with this weapon.
 *
 * The rule itself lives in `shared/weapon-proficiency.ts`, which the character sheet reads too,
 * so a proficiency decision cannot be one number on the sheet and another in the attack dialog
 * (#2540, #2541). The engine has only the stored class/race/subrace names to give it; any
 * proficiency list the character record carries is the sheet's extra input, not the engine's.
 */
function characterCanUseWeapon(
  character: EquippedWeaponOwner | undefined,
  weaponIds: readonly string[],
): boolean {
  return isWeaponProficientWithAny(weaponIds, {
    className: character?.class,
    raceName: character?.race,
    subraceName: character?.subrace,
  });
}

function parseInventoryProperties(properties: string | null): Record<string, unknown> {
  if (!properties) return {};
  try {
    return JSON.parse(properties) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function parseEquipmentProperties(properties: string | null): Record<string, unknown> {
  if (!properties) return {};
  try {
    return JSON.parse(properties) as Record<string, unknown>;
  } catch {
    return {};
  }
}

// 2014 SRD thrown melee weapons whose catalog range was once a 5 ft placeholder.
const THROWN_PLACEHOLDER_IDS = new Set([
  'javelin',
  'dagger',
  'handaxe',
  'light-hammer',
  'spear',
  'trident',
]);

function candidateToProfile(
  candidate: EquippedWeaponCandidate,
  owner: EquippedWeaponOwner | undefined,
): WeaponRuleProfile {
  const catalog = findCatalogWeapon(candidate.name);
  // Magic weapons that name a single base weapon (Sun Blade -> longsword)
  // resolve proficiency through the base weapon. Damage/range still come from
  // the item's own properties with the old fallbacks — the base entry is only
  // consulted for the proficiency decision, never for combat stats.
  const proficiencyCatalog = catalog ?? findMagicBaseWeapon(candidate.name);
  // A magic weapon whose own text grants proficiency by alternate weapon (Sun
  // Blade: "proficient with shortswords or longswords") is proficient when the
  // owner is proficient with the base weapon or any alternate.
  const proficientIds = proficiencyCatalog
    ? [proficiencyCatalog.id, ...findMagicAlternateBaseWeaponIds(candidate.name)]
    : [];
  const damage = (candidate.properties.damage ?? {}) as Record<string, unknown>;
  const range = (candidate.properties.range ?? {}) as Record<string, unknown>;
  // Older thrown-melee inventory inherited a 5 ft placeholder range from the catalog.
  const legacyThrownRange =
    catalog?.id !== undefined &&
    THROWN_PLACEHOLDER_IDS.has(catalog.id) &&
    Number(range.normal) === 5 &&
    range.long == null;
  const normalRange = Number(
    (legacyThrownRange ? undefined : range.normal) ?? catalog?.range?.normal ?? 5,
  );
  const rangedWeapon = catalogWeaponIsRanged(candidate.name);
  return {
    id: candidate.id,
    name: candidate.name,
    damageDice: String(damage.dice ?? catalog?.damage?.dice ?? '1'),
    damageType: String(damage.type ?? catalog?.damage?.type ?? 'bludgeoning'),
    normalRange,
    longRange: Number(range.long ?? catalog?.range?.long) || undefined,
    magicBonus: candidate.magicBonus,
    finesse: Boolean(candidate.properties.finesse ?? catalog?.weaponProperties?.finesse),
    ranged: normalRange > 5,
    proficient: proficientIds.length > 0 ? characterCanUseWeapon(owner, proficientIds) : false,
    rangedWeapon,
    meleeWeapon: Boolean(catalog) && !rangedWeapon,
    twoHanded: Boolean(catalog?.weaponProperties?.twoHanded),
    light: Boolean(catalog?.weaponProperties?.light),
    quantity: candidate.quantity,
  };
}

/**
 * Every weapon the participant actually has equipped, in a stable order.
 *
 * The ordering is explicit because callers pick `[0]` when nothing was requested, and an
 * unordered `SELECT` makes that pick whatever the heap happened to hand back — a character
 * with a bow and a sword would get a different "default weapon" depending on which row was
 * last rewritten. The better weapon of a hero comes first (#2396); equal ones keep the order of the
 * rows (age or name, then the id), so the default never moves on its own.
 */
export async function listEquippedWeaponProfiles(participant: any): Promise<WeaponRuleProfile[]> {
  if (participant.characterId) {
    const [inventory, legacy, character] = await Promise.all([
      db
        .select()
        .from(inventoryItems)
        .where(
          and(
            eq(inventoryItems.characterId, participant.characterId),
            eq(inventoryItems.isEquipped, true),
            inArray(inventoryItems.itemType, ['weapon', 'equipment', 'custom']),
          ),
        )
        .orderBy(asc(inventoryItems.createdAt), asc(inventoryItems.id)),
      db
        .select()
        .from(characterEquipment)
        .where(
          and(
            eq(characterEquipment.characterId, participant.characterId),
            eq(characterEquipment.equipped, true),
            inArray(characterEquipment.itemType, ['weapon', 'equipment', 'custom']),
          ),
        )
        .orderBy(asc(characterEquipment.itemName), asc(characterEquipment.id)),
      db.query.characters.findFirst({
        where: eq(characters.id, participant.characterId),
        columns: { class: true, race: true, subrace: true },
        with: { stats: { columns: { strength: true, dexterity: true } } },
      }),
    ]);
    const sheetNames = sheetItemNameSet(legacy.map((item) => item.itemName));
    const candidates: EquippedWeaponCandidate[] = [
      ...inventory
        .filter((item) => !isAlreadyOnSheet(sheetNames, item.name))
        .map((item) => ({
          id: item.id,
          name: item.name,
          itemType: item.itemType,
          magicBonus: Number(parseInventoryProperties(item.properties).magicBonus ?? 0),
          properties: parseInventoryProperties(item.properties),
          quantity: Number(item.quantity ?? 1),
        })),
      ...legacy.map((item) => ({
        id: item.id,
        name: item.itemName,
        itemType: item.itemType,
        magicBonus: item.magicBonus ?? 0,
        properties: parseEquipmentProperties(item.magicProperties),
        quantity: Number(item.quantity ?? 1),
      })),
    ];
    const profiles = noteOtherWeapons(
      bestWeaponFirst(
        candidates
          .filter(isEquippedWeaponCandidate)
          .map((candidate) => candidateToProfile(candidate, character ?? undefined)),
        character?.stats,
      ),
    );
    if (!profiles.some((profile) => ammunitionForWeapon(profile.name))) return profiles;
    // #2383: ammunition is carried, not equipped, so the carried list says which weapon has none.
    const carried = await listCarriedWeaponProfiles(participant);
    return profiles.map((profile) => {
      const missingAmmunition = carried.find((row) => row.id === profile.id)?.missingAmmunition;
      return missingAmmunition ? { ...profile, missingAmmunition } : profile;
    });
  }

  // Scene-grounded attacks are resolved once at seating and stored on the participant. They
  // take precedence over the generic Unarmed Strike fallback even when the seat also points at
  // an NPC row that has no authored actions.
  const storedMonsterWeapons = monsterAttackProfiles(participant);
  if (storedMonsterWeapons.length) return storedMonsterWeapons;

  if (participant.npcId) {
    const npc = await db.query.npcs.findFirst({ where: eq(npcs.id, participant.npcId) });
    const stats = (npc?.stats ?? {}) as Record<string, any>;
    const attacks = (stats.actions ?? stats.attacks ?? []) as Array<Record<string, any>>;
    return attacks.map((attack) => {
      const range = Number(
        attack.range?.normal ?? attack.range ?? (String(attack.type).includes('ranged') ? 80 : 5),
      );
      return {
        id: String(attack.id ?? attack.name),
        name: String(attack.name ?? 'Natural attack'),
        damageDice: String(attack.damageDice ?? attack.damage?.dice ?? '1d4'),
        damageType: String(attack.damageType ?? attack.damage?.type ?? 'bludgeoning'),
        normalRange: range,
        longRange: Number(attack.range?.long) || undefined,
        magicBonus: Number(attack.magicBonus ?? 0),
        finesse: false,
        ranged: range > 5,
        proficient: true,
      } satisfies WeaponRuleProfile;
    });
  }

  // A structured DM combatant: no character sheet, no NPC row, and until now no weapon at
  // all. Its attack profile was resolved and stored when combat started (see
  // `combat-encounter-service.startCombat`), so this reads a decision rather than making one.
  return storedMonsterWeapons;
}

export interface HealingConsumable {
  id: string;
  name: string;
  healingDice: string;
}

/**
 * Remaining spell slots by level for a character's slot ledger, or null when the character
 * has no slot rows at all. Null means the offer path cannot know: characters whose slots
 * were never seeded (premade starter-campaign characters, #2459) have their row derived on
 * demand at commit, so the menu offers their leveled spells ungated and the commit enforces.
 */
export async function remainingSpellSlots(
  characterId: string,
): Promise<Map<number, number> | null> {
  const rows = await db
    .select()
    .from(characterSpellSlots)
    .where(eq(characterSpellSlots.characterId, characterId));
  if (rows.length === 0) return null;
  const remaining = new Map<number, number>();
  for (const row of rows) {
    remaining.set(row.spellLevel, Math.max(0, row.totalSlots - row.usedSlots));
  }
  return remaining;
}

/**
 * Every consumable on the character's sheet that the engine can resolve, in a stable order.
 *
 * #1147: only consumables whose properties carry a parseable healing-dice expression are
 * offered — the engine has no model for any other item effect, and offering one would let the
 * DM narrate an effect the engine never produced (the #1143 Fabrication fail, in reverse).
 */
export async function listHealingConsumables(characterId: string): Promise<HealingConsumable[]> {
  const rows = await db
    .select()
    .from(inventoryItems)
    .where(
      and(
        eq(inventoryItems.characterId, characterId),
        eq(inventoryItems.itemType, 'consumable'),
        gt(inventoryItems.quantity, 0),
      ),
    )
    .orderBy(asc(inventoryItems.createdAt), asc(inventoryItems.id));
  const consumables: HealingConsumable[] = [];
  for (const row of rows) {
    const healingDice = parseInventoryProperties(row.properties).healingDice;
    if (typeof healingDice !== 'string' || !parseHealingDice(healingDice)) continue;
    consumables.push({ id: row.id, name: row.name, healingDice });
  }
  return consumables;
}

/**
 * Every weapon the participant's character carries, equipped or not, in a stable order.
 *
 * #260: distinguishes "carried but not equipped" (a player-sourced intent is refused with
 * "equip it first") from "not owned at all" (a DM hallucination, which takes the ungrounded
 * substitute path and must never refuse). For participants without a character sheet the
 * attacks are intrinsic, so this is the equipped list: nothing is ever "unequipped".
 */
export async function listCarriedWeaponProfiles(participant: any): Promise<WeaponRuleProfile[]> {
  if (!participant.characterId) return listEquippedWeaponProfiles(participant);
  const [inventory, legacy, character] = await Promise.all([
    db
      .select()
      .from(inventoryItems)
      .where(and(eq(inventoryItems.characterId, participant.characterId)))
      .orderBy(asc(inventoryItems.createdAt), asc(inventoryItems.id)),
    db
      .select()
      .from(characterEquipment)
      .where(and(eq(characterEquipment.characterId, participant.characterId)))
      .orderBy(asc(characterEquipment.itemName), asc(characterEquipment.id)),
    db.query.characters.findFirst({
      where: eq(characters.id, participant.characterId),
      columns: { class: true, race: true, subrace: true },
    }),
  ]);
  const sheetNames = sheetItemNameSet(legacy.map((item) => item.itemName));
  const candidates: EquippedWeaponCandidate[] = [
    ...inventory
      .filter((item) => !isAlreadyOnSheet(sheetNames, item.name))
      .map((item) => ({
        id: item.id,
        name: item.name,
        itemType: item.itemType,
        magicBonus: Number(parseInventoryProperties(item.properties).magicBonus ?? 0),
        properties: parseInventoryProperties(item.properties),
        quantity: Number(item.quantity ?? 1),
      })),
    ...legacy.map((item) => ({
      id: item.id,
      name: item.itemName,
      itemType: item.itemType,
      magicBonus: item.magicBonus ?? 0,
      properties: parseEquipmentProperties(item.magicProperties),
      quantity: Number(item.quantity ?? 1),
    })),
  ];
  return noteOtherWeapons(
    candidates.filter(isEquippedWeaponCandidate).map((candidate) => {
      const profile = candidateToProfile(candidate, character ?? undefined);
      const ammunition = ammunitionForWeapon(profile.name);
      if (!ammunition) return profile;
      const available = [
        ...inventory
          .filter((item) => !isAlreadyOnSheet(sheetNames, item.name))
          .map((item) => ({ name: item.name, quantity: item.quantity })),
        ...legacy.map((item) => ({ name: item.itemName, quantity: item.quantity })),
      ].some((item) => Number(item.quantity) > 0 && isAmmunition(item.name, ammunition));
      return available ? profile : { ...profile, missingAmmunition: ammunition };
    }),
  );
}

/** Dueling turns off when any other equipped weapon is in hand. A shield never reaches this list. */
function noteOtherWeapons(profiles: WeaponRuleProfile[]): WeaponRuleProfile[] {
  if (profiles.length < 2) return profiles;
  return profiles.map((profile) => ({ ...profile, otherWeaponWielded: true }));
}

/**
 * The stored monster attack profile, as weapon profiles.
 *
 * `fixedAttackBonus`/`fixedDamageBonus` are what make this work: a stat block's `+10 to hit,
 * 3d8 + 6` is already finished arithmetic, and this participant has no ability scores to
 * rebuild it from. Passing the numbers through verbatim is the difference between a golem
 * that hits like a golem and one that hits at +2 for 1.
 */
function monsterAttackProfiles(participant: any): WeaponRuleProfile[] {
  const profile = participant?.monsterAttack as
    | { source?: string; attacks?: MonsterAttack[] }
    | null
    | undefined;
  const attacks = Array.isArray(profile?.attacks) ? profile.attacks : [];
  return attacks
    .filter((attack) => attack && typeof attack.damageDice === 'string' && attack.damageDice)
    .map(
      (attack) =>
        ({
          id: `monster-attack:${attack.name}`,
          name: attack.name,
          damageDice: attack.damageDice,
          damageType: attack.damageType,
          normalRange: Number(attack.normalRange) || 5,
          ...(attack.longRange ? { longRange: Number(attack.longRange) } : {}),
          // Zero, not the attack bonus: the stat block's numbers arrive through the fixed
          // fields below, and a magic bonus here would be added to them a second time.
          magicBonus: 0,
          finesse: false,
          ranged: Boolean(attack.ranged),
          ...(attack.ranged && findCatalogWeapon(attack.name) && !catalogWeaponIsRanged(attack.name)
            ? { meleeWeapon: true }
            : {}),
          proficient: true,
          fixedAttackBonus: Number(attack.attackBonus) || 0,
          fixedDamageBonus: Number(attack.damageBonus) || 0,
        }) satisfies WeaponRuleProfile,
    );
}

/** The rung a participant's attack came from, for telemetry. `generic` means it had none. */
export function monsterAttackSource(participant: any): string {
  const profile = participant?.monsterAttack as { source?: string; attacks?: unknown[] } | null;
  if (!profile?.source) return 'generic';
  return Array.isArray(profile.attacks) && profile.attacks.length ? profile.source : 'generic';
}

/** Resolve the participant's equipped weapon from inventory/equipment, never a client stand-in. */
export async function getEquippedWeaponProfile(
  participant: any,
  requestedWeaponId?: string,
): Promise<WeaponRuleProfile> {
  if (requestedWeaponId && isUnarmedWeaponClaim(requestedWeaponId)) {
    return { ...UNARMED_STRIKE };
  }
  const equipped = await listEquippedWeaponProfiles(participant);
  if (requestedWeaponId) {
    const selected = equipped.find((profile) => weaponProfileMatches(profile, requestedWeaponId));
    // A caller that names a weapon is making a claim about the character sheet. Players make
    // that claim from a picker, so a miss is a real error and stays one. Narration-derived
    // claims are grounded before they get here — see `weapon-grounding.ts`.
    if (!selected) {
      throw new BusinessLogicError('Requested weapon is not equipped', { requestedWeaponId });
    }
    return selected;
  }
  if (equipped[0]) return equipped[0];

  // Bottom of the ladder. For a player this is the correct D&D answer -- an unarmed character
  // really does make unarmed strikes -- but for a monster it is the bug this wave exists to
  // close, so it is logged with the identity needed to chase down which creature slipped
  // through with no profile at all.
  if (!participant?.characterId && !participant?.npcId) {
    logger.warn({
      msg: 'COMBAT_MONSTER_ATTACK_FALLBACK',
      participantId: participant?.id ?? null,
      encounterId: participant?.encounterId ?? null,
      combatantName: participant?.name ?? null,
      hasStoredProfile: Boolean(participant?.monsterAttack),
      consequence: `no resolved attack profile; fights with ${UNARMED_STRIKE.name} (${UNARMED_STRIKE.damageDice}) at the participant's own ability modifiers`,
    });
  }
  return { ...UNARMED_STRIKE };
}

export interface AbilityProfile {
  level: number;
  className?: string | null;
  savingThrowProficiencies: string[];
  scores: Record<string, number>;
  saveBonuses: Record<string, number>;
  /** What the hero can cast now. A spell that is held but not prepared is in the next list (#2327). */
  spellIds: string[];
  /** Catalog ids. Optional as below. */
  unpreparedSpellIds?: string[];
  /**
   * The character's `skill_proficiencies` column, parsed and lowercased (#2420).
   *
   * Read by the mid-combat ability checks, which owe the player's sheet its skill proficiencies:
   * a proficient Athletics shove adds proficiency, an unproficient one does not. Empty for an
   * NPC, whose stat block prints no skill proficiencies.
   *
   * Optional so the existing fakes of this profile keep compiling; readers must treat an absent
   * value as "no proficiencies", which is the truth for every creature anyway.
   */
  skillProficiencies?: string[];
  /** `characters.expertise_proficiencies`, and the Bard levels. Absent for a creature (#2261). */
  expertiseProficiencies?: string[];
  bardLevel?: number;
  /** `characters.fighting_styles`. Absent for an NPC or a monster. */
  fightingStyles?: unknown;
}

export async function getActiveConditionNames(participantId: string): Promise<string[]> {
  const rows = await db
    .select({ name: conditionsLibrary.name })
    .from(combatParticipantConditions)
    .innerJoin(conditionsLibrary, eq(combatParticipantConditions.conditionId, conditionsLibrary.id))
    .where(
      and(
        eq(combatParticipantConditions.participantId, participantId),
        eq(combatParticipantConditions.isActive, true),
      ),
    );
  const names = rows.map((row) => row.name.toLowerCase());
  // Unconscious is not a row anyone has to remember to write: it is what `is_conscious = false`
  // at 0 HP means (SRD 5.1), so it is read from the status row, the one place it is persisted.
  // That keeps the attack rules (advantage, automatic critical within 5 ft) and the client's
  // tracker reading one fact.
  const [status] = await db
    .select({
      isConscious: combatParticipantStatus.isConscious,
      currentHp: combatParticipantStatus.currentHp,
    })
    .from(combatParticipantStatus)
    .where(eq(combatParticipantStatus.participantId, participantId))
    .limit(1);
  // Unconscious means 0 HP AND not conscious. A creature with hit points left is on its feet,
  // whatever a stale `is_conscious` column says: this is the condition that turns a hit into an
  // automatic critical, so it must never fire on a conscious target (#2640).
  if (
    status &&
    status.isConscious === false &&
    status.currentHp <= 0 &&
    !names.includes('unconscious')
  ) {
    names.push('unconscious');
  }
  return names;
}

/** Split a persisted comma-separated proficiency column into lowercased entries (#1827). */
function parseCsvColumn(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((entry) => String(entry).trim().toLowerCase());
  if (typeof value !== 'string') return [];
  return value
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

export async function getParticipantAbilityProfile(participant: any): Promise<AbilityProfile> {
  if (participant.characterId) {
    const [result] = await db
      .select({ character: characters, stats: characterStats })
      .from(characters)
      .leftJoin(characterStats, eq(characters.id, characterStats.characterId))
      .where(eq(characters.id, participant.characterId))
      .limit(1);
    if (!result) throw new NotFoundError('Character', participant.characterId);
    const spellRows = await db
      .select({ id: spells.id, name: spells.name })
      .from(characterSpells)
      .innerJoin(spells, eq(characterSpells.spellId, spells.id))
      .where(eq(characterSpells.characterId, participant.characterId));
    const proficiencies = (result.character.savingThrowProficiencies || '')
      .split(',')
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean);
    const heldSpells = await withSpellNames(
      [
        ...[
          result.character.cantrips,
          result.character.knownSpells,
          result.character.preparedSpells,
        ]
          .filter(Boolean)
          .flatMap((value) => String(value).split(',')),
        ...spellRows.flatMap((spell) => [spell.id, spell.name]),
      ].map((value) => value.trim().toLowerCase()),
    );
    const unpreparedSpellIds = await spellsNotPrepared(result.character);
    return {
      level: result.character.level,
      className: result.character.class,
      savingThrowProficiencies: proficiencies,
      skillProficiencies: parseCsvColumn(result.character.skillProficiencies),
      expertiseProficiencies: parseCsvColumn(result.character.expertiseProficiencies),
      bardLevel: classLevelOf(result.character, 'Bard'),
      fightingStyles: result.character.fightingStyles,
      scores: {
        str: result.stats?.strength ?? 10,
        dex: result.stats?.dexterity ?? 10,
        con: result.stats?.constitution ?? 10,
        int: result.stats?.intelligence ?? 10,
        wis: result.stats?.wisdom ?? 10,
        cha: result.stats?.charisma ?? 10,
      },
      saveBonuses: {},
      spellIds: heldSpells.filter(
        (ref) => !unpreparedSpellIds.includes(resolveCatalogSpell(ref, ref)?.id ?? ref),
      ),
      unpreparedSpellIds,
    };
  }

  if (participant.npcId) {
    const npc = await db.query.npcs.findFirst({ where: eq(npcs.id, participant.npcId) });
    if (!npc) throw new NotFoundError('NPC', participant.npcId);
    const stats = (npc.stats || {}) as Record<string, any>;
    return {
      level: Number(stats.level || stats.challengeRating || 1),
      savingThrowProficiencies: [],
      skillProficiencies: [],
      scores: {
        str: Number(stats.strength ?? stats.str ?? 10),
        dex: Number(stats.dexterity ?? stats.dex ?? 10),
        con: Number(stats.constitution ?? stats.con ?? 10),
        int: Number(stats.intelligence ?? stats.int ?? 10),
        wis: Number(stats.wisdom ?? stats.wis ?? 10),
        cha: Number(stats.charisma ?? stats.cha ?? 10),
      },
      saveBonuses: (stats.savingThrows || stats.saveBonuses || {}) as Record<string, number>,
      spellIds: [],
    };
  }

  return {
    level: 1,
    savingThrowProficiencies: [],
    skillProficiencies: [],
    scores: {},
    saveBonuses: {},
    spellIds: [],
  };
}

/**
 * Verify a user owns the character (via user_id or owner_id).
 * Throws NOT_FOUND to mask unauthorized access.
 */
export async function verifyCharacterOwnership(characterId: string, userId: string): Promise<void> {
  const character = await db.query.characters.findFirst({
    where: and(
      eq(characters.id, characterId),
      or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
    ),
    columns: { id: true },
  });

  if (!character) {
    throw new NotFoundError('Character', characterId);
  }
}

/**
 * Verify encounter ownership through session campaign/character links.
 * Throws NOT_FOUND for both missing and unauthorized access.
 */
export async function verifyEncounterAccess(encounterId: string, userId: string): Promise<void> {
  const [result] = await db
    .select({ id: combatEncounters.id })
    .from(combatEncounters)
    .innerJoin(gameSessions, eq(combatEncounters.sessionId, gameSessions.id))
    .leftJoin(campaigns, eq(gameSessions.campaignId, campaigns.id))
    .leftJoin(characters, eq(gameSessions.characterId, characters.id))
    .where(
      and(
        eq(combatEncounters.id, encounterId),
        or(
          eq(campaigns.userId, userId),
          eq(characters.userId, userId),
          eq(characters.ownerId, userId),
        ),
      ),
    )
    .limit(1);

  if (!result) {
    throw new NotFoundError('Combat encounter', encounterId);
  }
}

/** The participant's own character. `characters` in these queries is the one of the session. */
const heroOfParticipant = () => alias(characters, 'participant_hero');

/**
 * Fetch participant with their base creature stats, status, and encounter
 * in a single joined query. This eliminates redundant database round-trips when
 * resolving attacks and applying damage.
 */
export async function getParticipantWithStats(
  participantId: string,
  encounterId: string,
  userId: string,
): Promise<{ participant: any; stats: CreatureStats | null } | null> {
  const hero = heroOfParticipant();
  const [result] = await db
    .select({
      participant: combatParticipants,
      stats: creatureStats,
      status: combatParticipantStatus,
      encounter: combatEncounters,
      hero: { race: hero.race, subrace: hero.subrace },
    })
    .from(combatParticipants)
    .leftJoin(
      creatureStats,
      or(
        and(
          isNotNull(combatParticipants.characterId),
          eq(combatParticipants.characterId, creatureStats.characterId),
        ),
        and(isNotNull(combatParticipants.npcId), eq(combatParticipants.npcId, creatureStats.npcId)),
      ),
    )
    .leftJoin(
      combatParticipantStatus,
      eq(combatParticipants.id, combatParticipantStatus.participantId),
    )
    .innerJoin(combatEncounters, eq(combatParticipants.encounterId, combatEncounters.id))
    .innerJoin(gameSessions, eq(combatEncounters.sessionId, gameSessions.id))
    .leftJoin(campaigns, eq(gameSessions.campaignId, campaigns.id))
    .leftJoin(characters, eq(gameSessions.characterId, characters.id))
    .leftJoin(hero, eq(combatParticipants.characterId, hero.id))
    .where(
      and(
        eq(combatParticipants.id, participantId),
        eq(combatParticipants.encounterId, encounterId),
        or(
          eq(campaigns.userId, userId),
          eq(characters.userId, userId),
          eq(characters.ownerId, userId),
        ),
      ),
    )
    .limit(1);

  if (!result) return null;

  return {
    participant: {
      ...withRacialDefenses(result.participant, result.hero, result.stats as CreatureStats | null),
      status: result.status,
      encounter: result.encounter,
    },
    stats: result.stats as CreatureStats | null,
  };
}

/**
 * Batch fetch multiple participants with their base creature stats, status, and encounter.
 * Eliminates N+1 database round-trips during multi-target resolution (e.g. AoE spells)
 * by combining participant data with their active combat status in a single query.
 */
export async function getParticipantsWithStatsBatch(
  participantIds: string[],
  encounterId: string,
  userId: string,
): Promise<Map<string, { participant: any; stats: CreatureStats | null }>> {
  if (participantIds.length === 0) return new Map();

  const hero = heroOfParticipant();
  const results = await db
    .select({
      participant: combatParticipants,
      stats: creatureStats,
      status: combatParticipantStatus,
      encounter: combatEncounters,
      hero: { race: hero.race, subrace: hero.subrace },
    })
    .from(combatParticipants)
    .leftJoin(
      creatureStats,
      or(
        and(
          isNotNull(combatParticipants.characterId),
          eq(combatParticipants.characterId, creatureStats.characterId),
        ),
        and(isNotNull(combatParticipants.npcId), eq(combatParticipants.npcId, creatureStats.npcId)),
      ),
    )
    .leftJoin(
      combatParticipantStatus,
      eq(combatParticipants.id, combatParticipantStatus.participantId),
    )
    .innerJoin(combatEncounters, eq(combatParticipants.encounterId, combatEncounters.id))
    .innerJoin(gameSessions, eq(combatEncounters.sessionId, gameSessions.id))
    .leftJoin(campaigns, eq(gameSessions.campaignId, campaigns.id))
    .leftJoin(characters, eq(gameSessions.characterId, characters.id))
    .leftJoin(hero, eq(combatParticipants.characterId, hero.id))
    .where(
      and(
        inArray(combatParticipants.id, participantIds),
        eq(combatParticipants.encounterId, encounterId),
        or(
          eq(campaigns.userId, userId),
          eq(characters.userId, userId),
          eq(characters.ownerId, userId),
        ),
      ),
    );

  const resultMap = new Map<string, { participant: any; stats: CreatureStats | null }>();
  results.forEach((r) => {
    resultMap.set(r.participant.id, {
      participant: {
        ...withRacialDefenses(r.participant, r.hero, r.stats as CreatureStats | null),
        status: r.status,
        encounter: r.encounter,
      },
      stats: r.stats as CreatureStats | null,
    });
  });
  return resultMap;
}

/**
 * Fetch multiple creature statistics in a single batch query to avoid N+1 problems.
 * Includes ownership verification.
 */
export async function getCreatureStatsBatch(
  creatureIds: string[],
  userId: string,
): Promise<Map<string, CreatureStats>> {
  if (creatureIds.length === 0) return new Map();

  const statsList = await db.query.creatureStats.findMany({
    where: and(
      or(
        inArray(creatureStats.characterId, creatureIds),
        inArray(creatureStats.npcId, creatureIds),
      ),
      or(
        // Access via owned character
        exists(
          db
            .select()
            .from(characters)
            .where(
              and(
                eq(characters.id, creatureStats.characterId),
                or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
              ),
            ),
        ),
        // Access via owned campaign (NPCs)
        exists(
          db
            .select()
            .from(npcs)
            .innerJoin(campaigns, eq(npcs.campaignId, campaigns.id))
            .where(and(eq(npcs.id, creatureStats.npcId), eq(campaigns.userId, userId))),
        ),
      ),
    ),
  });

  const statsMap = new Map<string, CreatureStats>();
  statsList.forEach((stats) => {
    const id = stats.characterId || stats.npcId;
    if (id) statsMap.set(id, stats);
  });
  return statsMap;
}

/**
 * Get creature stats (AC, resistances, etc.) with ownership verification.
 */
export async function getCreatureStats(
  creatureId: string,
  userId: string,
): Promise<CreatureStats | null> {
  const stats = await db.query.creatureStats.findFirst({
    where: and(
      or(eq(creatureStats.characterId, creatureId), eq(creatureStats.npcId, creatureId)),
      or(
        // Access via owned character
        exists(
          db
            .select()
            .from(characters)
            .where(
              and(
                eq(characters.id, creatureStats.characterId),
                or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
              ),
            ),
        ),
        // Access via owned campaign (NPCs)
        exists(
          db
            .select()
            .from(npcs)
            .innerJoin(campaigns, eq(npcs.campaignId, campaigns.id))
            .where(and(eq(npcs.id, creatureStats.npcId), eq(campaigns.userId, userId))),
        ),
      ),
    ),
  });

  return stats || null;
}

/**
 * Get a specific weapon attack with ownership verification.
 */
export async function getWeaponAttack(
  weaponId: string,
  userId: string,
): Promise<WeaponAttack | null> {
  const weapon = await db.query.weaponAttacks.findFirst({
    where: and(
      eq(weaponAttacks.id, weaponId),
      exists(
        db
          .select()
          .from(characters)
          .where(
            and(
              eq(characters.id, weaponAttacks.characterId),
              or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
            ),
          ),
      ),
    ),
  });

  return weapon || null;
}

/**
 * Get all weapon attacks for a character with ownership verification.
 */
export async function getCharacterWeapons(
  characterId: string,
  userId: string,
): Promise<WeaponAttack[]> {
  const weapons = await db.query.weaponAttacks.findMany({
    where: and(
      eq(weaponAttacks.characterId, characterId),
      exists(
        db
          .select()
          .from(characters)
          .where(
            and(
              eq(characters.id, weaponAttacks.characterId),
              or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
            ),
          ),
      ),
    ),
    orderBy: [desc(weaponAttacks.createdAt)],
  });

  return weapons;
}

/**
 * Create a weapon attack for a character with ownership verification.
 */
export async function createWeaponAttack(
  input: CreateWeaponAttackInput,
  userId: string,
): Promise<WeaponAttack> {
  const {
    characterId,
    name,
    attackBonus,
    damageDice,
    damageBonus,
    damageType,
    properties = [],
    description,
  } = input;

  // Character-ownership check split out of the insert. As an insert-select this
  // projected 8 of weapon_attacks' 10 columns and Drizzle rejected it, so a custom
  // weapon could never be added to a character.
  const owned = await db
    .select({ one: sql`1` })
    .from(characters)
    .where(
      and(
        eq(characters.id, characterId),
        or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
      ),
    )
    .limit(1);

  if (owned.length === 0) {
    // 🛡️ Sentinel: Throw NotFoundError for unauthorized access to mask resource existence.
    throw new NotFoundError('Character', characterId);
  }

  const [weapon] = await db
    .insert(weaponAttacks)
    .values({
      characterId,
      name,
      attackBonus,
      damageDice,
      damageBonus,
      damageType,
      properties,
      description: description || null,
    })
    .returning();

  if (!weapon) {
    throw new NotFoundError('Character', characterId);
  }

  return weapon;
}

/**
 * Get a combat participant scoped to a specific encounter with ownership verification.
 * Used to prevent cross-encounter and unauthorized resource access.
 */
export async function getParticipantInEncounter(
  participantId: string,
  encounterId: string,
  userId: string,
): Promise<CombatParticipant> {
  // 🛡️ Sentinel: Added userId parameter and joined ownership check.
  // A user can access a participant if they own the character or are the DM (campaign owner).
  const [result] = await db
    .select({
      participant: combatParticipants,
    })
    .from(combatParticipants)
    .innerJoin(combatEncounters, eq(combatParticipants.encounterId, combatEncounters.id))
    .innerJoin(gameSessions, eq(combatEncounters.sessionId, gameSessions.id))
    .leftJoin(campaigns, eq(gameSessions.campaignId, campaigns.id))
    .leftJoin(characters, eq(combatParticipants.characterId, characters.id))
    .where(
      and(
        eq(combatParticipants.id, participantId),
        eq(combatParticipants.encounterId, encounterId),
        or(
          eq(campaigns.userId, userId),
          eq(characters.userId, userId),
          eq(characters.ownerId, userId),
        ),
      ),
    )
    .limit(1);

  if (!result) {
    // 🛡️ Sentinel: Throw NotFoundError for unauthorized access to mask resource existence.
    throw new NotFoundError('Participant', participantId);
  }

  return result.participant;
}
