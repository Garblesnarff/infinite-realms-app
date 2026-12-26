/**
 * Combat Encounter Service
 *
 * Handles the lifecycle of combat encounters, including starting, ending,
 * and retrieving encounter state.
 *
 * Extracted from CombatInitiativeService.
 */

import { desc, eq, and, or, sql, exists, inArray } from 'drizzle-orm';

import { findAuthoredMonster, findBibleNameInProse } from './campaign-monster-index.js';
import { loadCampaignMonsterIndex } from './campaign-monster-resolution.js';
import { verifyCharactersAccessBatch, verifyNPCsAccessBatch } from './combat-authorization.js';
import { abilityModifier } from './combat-rules.js';
import { clearFightFlags } from './combat-turn-flags.js';
import {
  assignBestiaryDisplayNames,
  bestiaryDisplayName,
  resolveCombatantStats,
} from './combatant-stat-resolution.js';
import { appendActiveCompanionInputs } from './companion-seating.js';
import { expandParticipantInputs, normalizeEncounterDifficulty } from './encounter-sizing.js';
import { InitiativeMechanics, rollD20 } from './initiative-mechanics.js';
import { normalizeMonsterKey } from './monster-key.js';
import {
  deriveNpcFallbackProfile,
  logNpcStatFallback,
  type NpcStatFallbackSeat,
} from './npc-stat-fallback.js';
import {
  resolveParticipantArmorClass,
  seatParticipantArmorClass,
} from './participant-armor-class.js';
import { resolveParticipantType } from './participant-type.js';
import { scaleMonsterForParty } from './party-scaling.js';
import { armorBonusOf, spellMarksOf } from './spell-effect-rules.js';
import { spellEffectsIn } from './spell-effect-store.js';
import { GENERIC_NPC_STATS } from './srd-monster-resolution.js';
import { loadActiveTacticalMap } from './tactical-map-store.js';
import {
  DEATH_SAVE_SUCCESSES_TO_STABILIZE,
  vitalStateOf,
  type VitalsInput,
} from './vital-state.js';
import { db } from '../../../../db/client';
import {
  combatEncounters,
  combatParticipants,
  gameSessions,
  campaigns,
  characters,
  characterStats,
  characterEquipment,
  npcs,
  sessionCompanions,
  combatParticipantStatus,
  starterCampaigns,
  type CombatEncounter,
  type CombatParticipant,
} from '../../../../db/schema/index';
import { classLevelOf } from '../../../../shared/class-level';
import { jackOfAllTradesBonus } from '../../../../shared/class-roll-features';
import { racialTraitsOf } from '../../../../shared/racial-traits';
import {
  applyMovementSpeedModifiers,
  isExplicitStoredSpeed,
  resolveCharacterCombatSpeed,
} from '../../../../shared/srd-race-speed-data';
import { isCompanionsEnabled } from '../../lib/companion-feature.js';
import { BusinessLogicError, NotFoundError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import {
  isPlayerCharacterName,
  isUnresolvedNpcName,
  resolveSceneCombatant,
  UNKNOWN_CREATURE,
  uniqueCollidedSeatNames,
} from '../../tactical/seating.js';

import type { EntitySize } from '../../tactical/types.js';
import type {
  CombatEndReason,
  CombatState,
  CreateParticipantInput,
  TurnOrderEntry,
} from '../../types/combat.js';
import type { VitalsTx } from '../character-vitals-service.js';

/** Initiative is a Dexterity check, so a Halfling rolls a 1 again (#2327). */
function rollInitiativeDie(
  hero: { race: string | null; subrace: string | null } | null | undefined,
): number {
  const roll = rollD20();
  return roll === 1 && racialTraitsOf(hero?.race, hero?.subrace).lucky ? rollD20() : roll;
}

function authoredDisposition(stats: unknown): string | undefined {
  if (!stats || typeof stats !== 'object' || Array.isArray(stats)) return undefined;
  const disposition = (stats as Record<string, unknown>).disposition;
  return typeof disposition === 'string' ? disposition : undefined;
}

/** What a creature does about a downed player, as its authored stats (the campaign bible) say. */
function authoredDownedBehavior(stats: unknown): string | undefined {
  if (!stats || typeof stats !== 'object' || Array.isArray(stats)) return undefined;
  const behavior = (stats as Record<string, unknown>).downedTargetBehavior;
  return typeof behavior === 'string' ? behavior : undefined;
}

/**
 * An authored number from a creature's stat block, e.g. `passivePerception` or `parleyDc`.
 *
 * Flattened onto the participant the same way {@link authoredDisposition} is, because
 * `getCombatState` destructures the joined `npc` row away — a participant carries `npcId`, not
 * `npc`. Reading `participant.npc.stats` therefore finds nothing on every row and silently
 * downgrades every authored value to a recomputed one.
 */
function authoredNumbers(stats: unknown): Record<string, number> {
  if (!stats || typeof stats !== 'object' || Array.isArray(stats)) return {};
  const source = stats as Record<string, unknown>;
  const flattened: Record<string, number> = {};
  for (const key of AUTHORED_STAT_NUMBERS) {
    const value = source[key];
    if (typeof value === 'number' && Number.isFinite(value)) flattened[key] = value;
  }
  return flattened;
}

/** The stat-block numbers the engine honours verbatim rather than recomputing (see #2420). */
const AUTHORED_STAT_NUMBERS = ['passivePerception', 'parleyDc'] as const;

/** Which of the characters about to be seated are dead (`character_stats.vital_state`). */
async function deadCharacterIds(inputs: CreateParticipantInput[]): Promise<Set<string>> {
  const ids = inputs.flatMap((input) => (input.characterId ? [input.characterId] : []));
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ characterId: characterStats.characterId })
    .from(characterStats)
    .where(and(inArray(characterStats.characterId, ids), eq(characterStats.vitalState, 'dead')));
  return new Set(rows.map((row) => row.characterId));
}

/**
 * How a character at 0 hit points comes into a fight (#2359): unconscious, and with the death
 * saves he already has. A stable one has the full tally of successes, which is how a stable
 * participant reads (`vitalStateOf`).
 */
function downedSeatStatus(stats: typeof characterStats.$inferSelect | null | undefined): {
  isConscious: boolean;
  deathSavesSuccesses: number;
  deathSavesFailures: number;
} {
  if (stats?.vitalState === 'stabilized') {
    return {
      isConscious: false,
      deathSavesSuccesses: DEATH_SAVE_SUCCESSES_TO_STABILIZE,
      deathSavesFailures: 0,
    };
  }
  return {
    isConscious: false,
    deathSavesSuccesses: stats?.deathSavesSuccesses ?? 0,
    deathSavesFailures: stats?.deathSavesFailures ?? 0,
  };
}

export class CombatEncounterService {
  /**
   * Start a new combat encounter
   * @param sessionId - Game session ID
   * @param participantInputs - Array of participants to add
   * @param surpriseRound - Whether this is a surprise round
   * @returns The created encounter with participants
   */
  static async startCombat(
    sessionId: string,
    participantInputs: CreateParticipantInput[],
    surpriseRound: boolean = false,
    userId?: string,
  ): Promise<CombatState> {
    if (userId) {
      const characterIds = [
        ...new Set(
          participantInputs
            .map((input) => input.characterId)
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      const npcIds = [
        ...new Set(
          participantInputs.map((input) => input.npcId).filter((id): id is string => Boolean(id)),
        ),
      ];

      // ⚡ Bolt: Parallelize independent authorization checks for participants to reduce database latency.
      // Session ownership is verified atomically in the subsequent INSERT ... SELECT query.
      await Promise.all([
        verifyCharactersAccessBatch(characterIds, userId),
        verifyNPCsAccessBatch(npcIds, userId),
      ]);
    }

    // Session-ownership check split out of the insert.
    //
    // This call site was repaired in 33537a67 by extending the projection to all 13
    // columns of combat_encounters -- correct, but load-bearing on a comment: adding
    // a column to the table silently re-broke it, and the failure only ever showed up
    // as a 500 in production. The check is separable, so it is now separate, and the
    // insert-select ban in eslint.config.js stops the pattern coming back.
    const [session] = await db
      .select({
        id: gameSessions.id,
        starterCampaignId: gameSessions.starterCampaignId,
        campaignId: gameSessions.campaignId,
      })
      .from(gameSessions)
      .leftJoin(campaigns, eq(gameSessions.campaignId, campaigns.id))
      .leftJoin(characters, eq(gameSessions.characterId, characters.id))
      .where(
        and(
          eq(gameSessions.id, sessionId),
          userId
            ? or(
                eq(campaigns.userId, userId),
                eq(characters.userId, userId),
                eq(characters.ownerId, userId),
              )
            : sql`true`,
        ),
      )
      .limit(1);

    if (!session) {
      // 🛡️ Sentinel: Throw NotFoundError for unauthorized access to mask resource existence.
      throw new NotFoundError('Session', sessionId);
    }

    let participantsToSeat = participantInputs;
    if (isCompanionsEnabled()) {
      const activeCompanions = await db
        .select({ characterId: sessionCompanions.characterId, name: characters.name })
        .from(sessionCompanions)
        .innerJoin(characters, eq(sessionCompanions.characterId, characters.id))
        .where(
          and(eq(sessionCompanions.sessionId, sessionId), eq(sessionCompanions.status, 'active')),
        );
      participantsToSeat = appendActiveCompanionInputs(participantInputs, activeCompanions);
    }

    // #2359: the dead take no seat. Checked before any write, so a refused start leaves nothing.
    const dead = await deadCharacterIds(participantsToSeat);
    if (participantInputs.some((input) => input.characterId && dead.has(input.characterId))) {
      throw new BusinessLogicError('Your hero is dead and cannot fight.', { reason: 'hero_dead' });
    }
    participantsToSeat = participantsToSeat.filter(
      (input) => !input.characterId || !dead.has(input.characterId),
    );

    const [encounter] = await db
      .insert(combatEncounters)
      .values({
        sessionId: session.id,
        status: 'active',
        currentRound: surpriseRound ? 0 : 1,
        currentTurnOrder: 0,
        version: 1,
        location: null,
        difficulty: null,
        experienceAwarded: null,
      })
      .returning();

    if (!encounter) {
      throw new NotFoundError('Session', sessionId);
    }

    let participants: CombatParticipant[] = [];
    let openingTurn = 0;
    const participantSizes: Record<string, EntitySize> = {};

    // Batch insert all participants (single query instead of N queries)
    if (participantsToSeat.length > 0) {
      const characterIds = participantsToSeat.flatMap((input) =>
        input.characterId ? [input.characterId] : [],
      );
      const npcIds = participantsToSeat.flatMap((input) => (input.npcId ? [input.npcId] : []));
      const [characterRows, npcRows, equipmentRows] = await Promise.all([
        characterIds.length
          ? db
              .select({ character: characters, stats: characterStats })
              .from(characters)
              .leftJoin(characterStats, eq(characters.id, characterStats.characterId))
              .where(inArray(characters.id, characterIds))
          : [],
        npcIds.length ? db.select().from(npcs).where(inArray(npcs.id, npcIds)) : [],
        characterIds.length
          ? db
              .select()
              .from(characterEquipment)
              .where(
                and(
                  inArray(characterEquipment.characterId, characterIds),
                  userId
                    ? exists(
                        db
                          .select({ id: characters.id })
                          .from(characters)
                          .where(
                            and(
                              eq(characters.id, characterEquipment.characterId),
                              or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
                            ),
                          ),
                      )
                    : undefined,
                ),
              )
          : [],
      ]);
      const charactersById = new Map(characterRows.map((row) => [row.character.id, row]));
      const npcsById = new Map(npcRows.map((row) => [row.id, row]));

      // One indexed, memoized query per campaign for the whole encounter -- never one per
      // combatant. A campaign with no starter bible yields an empty index and the ladder
      // starts at the SRD rung, exactly as it did before authored stats existed.
      const campaignIndex = await loadCampaignMonsterIndex(session.starterCampaignId);

      // #2514: encounter sizing backstop. The entry gate and the turn
      // pipeline size the encounter first; this re-applies the same rule
      // for any caller that seats directly (sheet Strike via /enter with
      // an old or forged body), so the number of hostile creatures placed
      // follows the campaign difficulty no matter which path started the
      // fight. The partySize/4 scaler below is untouched: it fits each
      // creature to the party, this decides how many creatures there are.
      // No migration: difficulty already lives on starter_campaigns /
      // campaigns, and the encounter row's own difficulty column stays
      // as it was (null at creation).
      try {
        let difficultyRaw: string | null = null;
        if (session.starterCampaignId) {
          const [row] = await db
            .select({ difficulty: starterCampaigns.difficulty })
            .from(starterCampaigns)
            .where(eq(starterCampaigns.id, session.starterCampaignId))
            .limit(1);
          difficultyRaw = row?.difficulty ?? null;
        }
        if (!difficultyRaw && session.campaignId) {
          const [row] = await db
            .select({ difficultyLevel: campaigns.difficultyLevel })
            .from(campaigns)
            .where(eq(campaigns.id, session.campaignId))
            .limit(1);
          difficultyRaw = row?.difficultyLevel ?? null;
        }
        const difficulty = normalizeEncounterDifficulty(difficultyRaw);
        const before = participantsToSeat.filter((input) => !input.characterId).length;
        // Unknown difficulty still sizes: the solo cap (#2083) covers it, and for a party of
        // two or more, seats that share a name are numbered as they are on every difficulty.
        participantsToSeat = expandParticipantInputs(participantsToSeat, {
          difficulty,
          index: campaignIndex,
          partySize: participantsToSeat.filter((input) => Boolean(input.characterId)).length,
        });
        const after = participantsToSeat.filter((input) => !input.characterId).length;
        if (after !== before) {
          logger.info({
            msg: 'COMBAT_ENCOUNTER_SIZED',
            sessionId,
            encounterId: encounter.id,
            difficulty,
            hostileCount: after,
          });
        }
      } catch (sizingError) {
        logger.warn({
          msg: 'COMBAT_ENCOUNTER_SIZING_UNAVAILABLE',
          sessionId,
          encounterId: encounter.id,
          error: sizingError,
        });
      }

      /**
       * The party the stat blocks are about to be fitted to.
       *
       * Counted from the encounter's own player-type participants — the same derivation
       * `participantType` uses below — rather than assumed to be one. Every combatant is
       * living at the moment combat starts, so "living player-type participants" is exactly
       * this count today; when AI party members ship they arrive as further `characterId`
       * inputs and this reads 2, 3 or 4 with no change here.
       */
      const partySize = Math.max(
        1,
        participantsToSeat.filter((input) => Boolean(input.characterId)).length,
      );

      // Every name a player character answers to, from the stored row and from the input. No
      // other combatant may be seated under one of them (#2438).
      const playerNames = [
        ...participantsToSeat.filter((input) => input.characterId).map((input) => input.name),
        ...characterRows.map((row) => row.character.name),
      ];

      // A seat that collides with a PC's name is renamed. The bible creature its prose names, word
      // for word, comes first; no two seats share a name (#2444).
      const collidesWithPlayer = (input: CreateParticipantInput): boolean =>
        !input.characterId && isPlayerCharacterName(input.name, playerNames);
      const takenNames = new Set(
        participantsToSeat
          .filter((input) => !collidesWithPlayer(input))
          .map((i) => normalizeMonsterKey(i.name)),
      );
      const bibleSeatNames = new Map<CreateParticipantInput, string>();
      for (const input of participantsToSeat.filter(collidesWithPlayer)) {
        const named = findBibleNameInProse(
          campaignIndex,
          [input.sceneEntityName, input.sceneDescription].filter(Boolean).join('\n'),
          (name) =>
            isPlayerCharacterName(name, playerNames) || takenNames.has(normalizeMonsterKey(name)),
        );
        if (!named) continue;
        bibleSeatNames.set(input, named);
        takenNames.add(normalizeMonsterKey(named));
      }

      // ⚡ Bolt: Calculate initiative and turn order in-memory to avoid redundant DB round-trips.
      const npcFallbackSeats: NpcStatFallbackSeat[] = [];
      const participantsWithInitiative = participantsToSeat.map((input) => {
        const character = input.characterId ? charactersById.get(input.characterId) : undefined;
        // A creature carrying a player's name (a prose-derived "Apprentice" for the PC "The
        // Apprentice") is unnamed, not the player: it is resolved from the scene like any other
        // unresolved label.
        const inputName = collidesWithPlayer(input)
          ? (bibleSeatNames.get(input) ?? UNKNOWN_CREATURE)
          : input.name;
        if (inputName !== input.name) {
          logger.warn({
            msg: 'COMBAT_SEAT_NAME_IS_PLAYER_NAME',
            encounterId: encounter.id,
            source: input.source ?? 'combat-entry',
          });
        }
        const npc = input.npcId ? npcsById.get(input.npcId) : undefined;
        const npcStats = (npc?.stats ?? {}) as Record<string, unknown>;
        const sceneResolution = resolveSceneCombatant({
          candidateName: inputName,
          sceneEntityName: input.sceneEntityName,
          sceneDescription: input.sceneDescription,
          playerNames,
        });
        const lookupName =
          !input.characterId && isUnresolvedNpcName(inputName) ? sceneResolution.name : inputName;
        // Structured DM combatants carry an id instead of a database row. Resolving it walks
        // the ladder -- campaign-authored bible stats, then the SRD catalog, then generic NPC
        // numbers -- and every rung down is logged rather than silently swallowed.
        const monster =
          !input.characterId && !input.npcId
            ? resolveCombatantStats(campaignIndex, input.monsterId, lookupName, { sessionId })
            : null;
        const participantName =
          !input.characterId && isUnresolvedNpcName(inputName)
            ? resolveSceneCombatant({
                candidateName: inputName,
                sceneEntityName: npc?.name ?? monster?.monsterName ?? sceneResolution.name,
                fallbackName: sceneResolution.name,
                playerNames,
              }).name
            : inputName;
        // `participantName` stays the DM's label: targeting, the entry gate and per-seat HP key
        // on it. Players read the bible heading instead (see `bestiaryDisplayName`).
        const bestiaryName = bestiaryDisplayName(participantName, monster);
        // Characters and NPCs keep historical HP/speed placeholders. AC 10 is a legal
        // unarmored value, so a missing AC source writes NULL rather than inventing 10
        // (#1871). Monsters still fall through to SRD or generic-NPC numbers.
        const fallback =
          input.characterId || input.npcId
            ? { maxHp: 10, speed: 30 }
            : (monster ?? GENERIC_NPC_STATS);
        const dexterity = Number(
          character?.stats?.dexterity ?? npcStats.dexterity ?? npcStats.dex ?? 10,
        );
        const dexterityInitiativeModifier = Number.isFinite(dexterity)
          ? abilityModifier(dexterity)
          : 0;
        const initiativeModifier = Number(
          input.characterId
            ? // Player initiative is server-authoritative: derive it from the same joined
              // character_stats row that supplies AC and HP. The client field is intentionally
              // not a fallback because a caller can otherwise alter turn order.
              // Initiative is a Dexterity check, so Jack of All Trades counts (#2261).
              dexterityInitiativeModifier +
                (character
                  ? jackOfAllTradesBonus(
                      classLevelOf(character.character, 'Bard'),
                      character.character.level ?? 1,
                    )
                  : 0)
            : (npcStats.initiativeModifier ??
                monster?.initiativeModifier ??
                (Number.isFinite(input.initiativeModifier)
                  ? input.initiativeModifier
                  : undefined) ??
                dexterityInitiativeModifier),
        );
        const armorClass = seatParticipantArmorClass({
          characterArmorClass: character?.stats?.armorClass ?? null,
          npcArmorClass:
            npcStats.armorClass != null
              ? Number(npcStats.armorClass)
              : npcStats.ac != null
                ? Number(npcStats.ac)
                : null,
          monsterArmorClass:
            input.characterId || input.npcId
              ? null
              : (monster?.armorClass ?? GENERIC_NPC_STATS.armorClass),
        });
        const rawMaxHp = Number(
          character?.stats?.maxHitPoints ??
            npcStats.maxHp ??
            npcStats.hitPoints ??
            input.hpMax ??
            fallback.maxHp,
        );
        const rawCurrentHp = Number(
          character?.stats?.currentHitPoints ??
            npcStats.currentHp ??
            npcStats.hitPoints ??
            input.hpCurrent ??
            rawMaxHp,
        );

        /**
         * Party scaling applies to combatants the stat ladder resolves that have neither a
         * character row nor an NPC row, and whose hit points were priced for four
         * adventurers: the SRD catalog, the CR table, the hit points and attack a campaign
         * bible authors, or a DM-supplied `hpMax` written with the same party-sized instinct.
         *
         * A bible block is written for a party of four too, so it takes the same `partySize / 4`
         * factor as every other monster (#2062). A party of four gets the authored numbers
         * unchanged; the attack's name, reach, range and to-hit text are never touched.
         *
         * Player characters and database NPCs are untouched. A PC's hit points are the
         * player's own, and an NPC row is a specific creature somebody authored for this
         * world rather than an encounter-budget number.
         *
         * The generic rung is untouched too, and for the same reason read the other way
         * round: `GENERIC_NPC_STATS.maxHp` is a placeholder for a combatant nobody wrote at
         * all — a Doorkeeper, a Hostile Patron — not a number priced against four
         * adventurers. Scaling it would take an improvised bystander to 3 hit points on the
         * strength of an assumption its author never made. So the requirement is a resolved
         * stat block OR hit points the DM stated outright, both of which are party-sized;
         * neither is the fallback default.
         */
        const scalable =
          !input.characterId && !input.npcId && (monster !== null || input.hpMax != null);
        const npcHasAuthoredAttacks =
          Boolean(Array.isArray(npcStats.actions) && npcStats.actions.length) ||
          Boolean(Array.isArray(npcStats.attacks) && npcStats.attacks.length);
        // An NPC row owns its HP and any explicit attacks. For a missing attack list,
        // look up the stored NPC name, since the encounter label may be an alias.
        const npcBlock =
          npc && !input.characterId && !npcHasAuthoredAttacks
            ? findAuthoredMonster(campaignIndex, input.monsterId, npc.name)
            : null;
        const npcProfile =
          npcBlock && (npcBlock.coverage !== 'none' || npcBlock.parsed.creatureType)
            ? resolveCombatantStats(campaignIndex, input.monsterId, npcBlock.entityName, {
                sessionId,
              })?.attackProfile
            : null;
        // Neither a character nor a bible/SRD stat block, and no authored attack on its NPC
        // row: an NPC with no block. Its scene weapon carries +0 to hit, so it fights on HP.
        // Derived from RAW hit points, before party scaling, and scaled below the same way a
        // monster's profile is; deriving from scaled HP would scale the damage twice.
        const suppliedHp = Number(npcStats.maxHp ?? npcStats.hitPoints ?? input.hpMax);
        const npcFallback =
          !input.characterId && monster === null && !npcHasAuthoredAttacks && !npcProfile
            ? deriveNpcFallbackProfile({
                npcId: input.npcId,
                npcName: participantName,
                knownMaxHp: Number.isFinite(suppliedHp) && suppliedHp > 0 ? rawMaxHp : null,
                grounded: sceneResolution.attackProfile ?? null,
              })
            : null;
        if (npcFallback) npcFallbackSeats.push(npcFallback.seat);
        const scaled = scalable
          ? scaleMonsterForParty({
              rawMaxHp,
              rawCurrentHp,
              attackProfile: npcFallback?.profile ?? monster?.attackProfile ?? null,
              partySize,
            })
          : null;
        const maxHp = scaled ? scaled.maxHp : rawMaxHp;
        const currentHp = scaled ? scaled.currentHp : rawCurrentHp;
        // Scene details enter through npcFallback only. Even a derived attack belongs
        // to the resolved stat block when the creature has one.
        const attackProfile =
          scaled?.attackProfile ??
          npcProfile ??
          npcFallback?.profile ??
          monster?.attackProfile ??
          null;

        if (!input.characterId && participantName === UNKNOWN_CREATURE) {
          logger.warn({
            msg: 'COMBAT_SEAT_UNNAMED',
            encounterId: encounter.id,
            source: input.source ?? 'combat-entry',
          });
        }

        if (npcFallback && sceneResolution.attackProfile) {
          logger.info({
            msg: 'NPC_LOADOUT_GROUNDED',
            encounterId: encounter.id,
            npc: participantName,
            source: sceneResolution.attackSource ?? 'scene',
            weapon: sceneResolution.attackProfile.attacks[0]?.name ?? null,
          });
        }

        if (monster) {
          // One line per combatant naming the attack it will actually swing and the rung that
          // supplied it. `derived` is the one that matters: it says the engine INFERRED these
          // numbers from the creature's hit points because nobody wrote an attack down, which
          // is a materially weaker claim than reading a printed stat block. A log that called
          // all three "resolved" would make an inference indistinguishable from a fact.
          //
          // The attack reported is the SCALED one, because that is the attack the creature
          // will actually make. The raw expression it was fitted from travels beside it under
          // `partyScaling`, so the adjustment can be undone by a reader rather than guessed at.
          const profile = attackProfile ?? monster.attackProfile;
          const primary = profile.attacks[0];
          logger.info({
            msg: 'COMBAT_MONSTER_ATTACK_PROFILE',
            sessionId,
            combatantName: participantName,
            monsterId: input.monsterId ?? null,
            resolvedAs: monster.monsterName,
            statSource: monster.source,
            attackSource: profile.source,
            attackCount: profile.attacks.length,
            attack: primary
              ? `${primary.name} +${primary.attackBonus}, ${primary.damageDice}${
                  primary.damageBonus ? `+${primary.damageBonus}` : ''
                } ${primary.damageType}`
              : null,
            ...(profile.derivation ? { derivation: profile.derivation } : {}),
            ...(profile.multiattack ? { multiattackNotExpressed: profile.multiattack.desc } : {}),
            ...(profile.unsupported?.length ? { unsupportedActions: profile.unsupported } : {}),
          });
        }
        if (!input.characterId && !input.npcId) {
          // #1102: one line per monster seat naming WHERE its template came from. The
          // Glass Prowler incident was undiagnosable because neither the stored reply nor
          // the log said whether `srd:glass-hide-ape` came from the DM's reply or the
          // server's name-to-monster lookup: `templateSource` is `campaign` when the
          // campaign block won, `lookup` when the server resolved an SRD block by name
          // or by a DM id the name corroborated (#1115 round 2), and `generic` when no
          // rung supplied a template. An ignored DM id is never echoed as the template:
          // on a generic seat `templateId` is null, while `dmMonsterId` below still
          // records what the DM sent. Fires for generic seats too, so a seat with no
          // template at all still leaves a line saying so.
          logger.info({
            msg: 'COMBAT_PARTICIPANT_SEATED',
            sessionId,
            encounterId: encounter.id,
            combatantName: participantName,
            templateId: monster?.monsterId ?? null,
            templateSource:
              monster === null ? 'generic' : monster.source === 'campaign' ? 'campaign' : 'lookup',
            statSource: monster?.source ?? 'generic',
            resolvedAs: monster?.monsterName ?? null,
            dmMonsterId: input.monsterId ?? null,
          });
        }
        if (scaled && scaled.factor < 1) {
          // Logged separately from the profile line and only when it changes something. A
          // scaler that rewrites a stat block in silence is the same class of problem as the
          // silent stat fallbacks this project spent weeks eliminating.
          logger.info({
            msg: 'COMBAT_PARTY_SCALING',
            sessionId,
            combatantName: participantName,
            monsterId: input.monsterId ?? null,
            partySize: scaled.partySize,
            baseline: scaled.scaling.baseline,
            factor: scaled.factor,
            hp: `${scaled.scaling.rawMaxHp} -> ${scaled.maxHp}`,
            damage: scaled.scaling.rawAttacks.map(
              (raw, index) =>
                `${raw} -> ${scaled.attackProfile?.attacks[index]?.damageDice ?? '?'}${
                  scaled.attackProfile?.attacks[index]?.damageBonus
                    ? `+${scaled.attackProfile.attacks[index].damageBonus}`
                    : ''
                }`,
            ),
          });
        }
        // #1251: the combat budget reads the character's speed. The sheet's SPD
        // tile derives from race (getBaseSpeed), but character_stats.speed is only
        // ever written by an explicit character edit or left at its 30 default —
        // so a gnome's row holds 30 and seating showed Move 30 ft. A stored
        // non-default speed is an explicit speed and wins; otherwise the race base
        // (subrace, then race, then 30) wins, matching the sheet. NPCs and monsters
        // keep the existing chain untouched.
        const speed = Number(
          input.characterId
            ? isExplicitStoredSpeed(character?.stats?.speed)
              ? Number(character?.stats?.speed)
              : applyMovementSpeedModifiers(
                  resolveCharacterCombatSpeed(
                    character?.stats?.speed,
                    character?.character?.race,
                    character?.character?.subrace,
                  ),
                  {
                    className: character?.character?.class,
                    level: character?.character?.level,
                    classLevels: character?.character?.classLevels,
                    classFeatures: character?.character?.classFeatures,
                    strength: character?.stats?.strength,
                    race: character?.character?.race,
                    equipment: equipmentRows
                      .filter((item) => item.characterId === input.characterId)
                      .map((item) => ({
                        item_name: item.itemName,
                        item_type: item.itemType,
                        equipped: item.equipped,
                      })),
                  },
                )
            : (npcStats.speed ?? fallback.speed),
        );
        // A player who explicitly rolled at the entry prompt owns this d20. Every other seat,
        // including companions appended above and all NPC/monster inputs, remains engine-rolled.
        const requestedRoll = input.initiativeRoll;
        const roll =
          requestedRoll !== undefined &&
          Number.isInteger(requestedRoll) &&
          requestedRoll >= 1 &&
          requestedRoll <= 20
            ? requestedRoll
            : rollInitiativeDie(character?.character);
        const initiative = InitiativeMechanics.calculateInitiative(roll, initiativeModifier);
        return {
          encounterId: encounter.id,
          characterId: input.characterId || null,
          npcId: input.npcId || null,
          name: participantName,
          initiative,
          initiativeModifier,
          armorClass,
          maxHp,
          speed,
          currentHp,
          damageResistances: monster?.damageResistances ?? [],
          damageImmunities: monster?.damageImmunities ?? [],
          damageVulnerabilities: monster?.damageVulnerabilities ?? [],
          // 'monster' (not 'other') is what the combat UI filters on for enemies;
          // the monsterId branch collapsed into the helper's fallback, which
          // returns the same 'monster'. See participant-type.ts.
          participantType: resolveParticipantType(input),
          creatureType: input.characterId
            ? 'humanoid'
            : (monster?.creatureType ??
              (typeof npcStats.type === 'string' ? npcStats.type.toLowerCase() : null)),
          // Stored, not re-derived at attack time. A participant carries no monster id, so
          // an attack-time lookup would have to work from the display name -- and combat
          // numbers duplicates ("Shadow Roach 2"), which normalizes to a key no catalog
          // holds. Resolving once here, where the campaign index and the catalog are both
          // in hand, is also what lets the row record WHICH rung supplied the numbers.
          monsterAttack:
            attackProfile && monster?.abilityScores
              ? { ...attackProfile, abilityScores: monster.abilityScores }
              : attackProfile,
          // #374: the monster's XP, persisted at seating for exact 2014 awards on
          // last_hostile_defeated. From the authored stat block's XP field, else the SRD
          // catalog entry it resolved to, else NULL. Never re-derived from the display name.
          xpValue: monster?.xp ?? null,
          // #728: a mook has no HP track (house rule); a boss carries its three authored moves.
          isMook: monster?.mook === true,
          bossMoves: monster?.bossMoves ?? null,
          // Which rung of the resolution ladder the XP came from (SRD catalog id or bible
          // key), for auditing. Null when no rung supplied a template: an ignored DM id
          // is never recorded as the template here either (#1115 round 2, same reason
          // as templateId above).
          monsterRef: monster?.monsterId ?? null,
          bestiaryName: monster?.source === 'campaign' ? bestiaryName : null,
          tacticalSize: monster?.size ?? GENERIC_NPC_STATS.size,
        };
      });

      const seatNames = uniqueCollidedSeatNames(
        participantsWithInitiative.map((seat) => seat.name),
        participantsToSeat.map(collidesWithPlayer),
      );
      participantsWithInitiative.forEach((seat, i) => {
        seat.name = seatNames[i];
      });

      logNpcStatFallback(encounter.id, npcFallbackSeats);
      assignBestiaryDisplayNames(participantsWithInitiative);

      // Sort by initiative (desc), then by modifier (desc) for ties to match calculateTurnOrder logic
      const sortedValues = InitiativeMechanics.sortParticipants(participantsWithInitiative);

      const participantValues = sortedValues.map(
        (
          { currentHp: _currentHp, tacticalSize: _tacticalSize, bestiaryName: _bestiaryName, ...p },
          index,
        ) => ({
          ...p,
          turnOrder: index,
          isActive: true,
          resourcesRound: surpriseRound ? 0 : 1,
        }),
      );

      const insertedParticipants = await db
        .insert(combatParticipants)
        .values(participantValues)
        .returning();
      // combat_participants has no monster column, so the SRD size resolved above cannot be
      // re-derived from the row. Carry it out by participant id for tactical map generation.
      // Keyed on turnOrder rather than array position so it never depends on RETURNING order.
      const sizeByTurnOrder = new Map(
        sortedValues.map((participant, index) => [index, participant.tacticalSize]),
      );
      for (const inserted of insertedParticipants) {
        participantSizes[inserted.id] =
          sizeByTurnOrder.get(inserted.turnOrder) ?? GENERIC_NPC_STATS.size;
      }
      const currentHpByEntity = new Map(
        sortedValues.map((participant) => [
          participant.characterId ?? participant.npcId ?? participant.name,
          participant.currentHp,
        ]),
      );
      const statuses = insertedParticipants.map((participant) => {
        const stats = characterRows.find(
          (row) => row.character.id === participant.characterId,
        )?.stats;
        const currentHp =
          currentHpByEntity.get(participant.characterId ?? participant.npcId ?? participant.name) ??
          participant.maxHp;
        return {
          participantId: participant.id,
          currentHp,
          maxHp: participant.maxHp,
          // Temporary hit points last until a long rest, so they come into the fight (#2261).
          tempHp: stats?.temporaryHitPoints ?? 0,
          isConscious: true,
          deathSavesSuccesses: 0,
          deathSavesFailures: 0,
          ...(participant.characterId && currentHp <= 0 ? downedSeatStatus(stats) : {}),
        };
      });
      await db.insert(combatParticipantStatus).values(statuses);
      const statusById = new Map(statuses.map((status) => [status.participantId, status]));
      // Ensure participants are sorted by turnOrder to match getCombatState behavior
      participants = insertedParticipants
        .sort((a, b) => a.turnOrder - b.turnOrder)
        .map((participant) => {
          const disposition = authoredDisposition(npcsById.get(participant.npcId ?? '')?.stats);
          const authored = authoredNumbers(npcsById.get(participant.npcId ?? '')?.stats);
          return {
            ...participant,
            status: statusById.get(participant.id),
            ...(disposition ? { disposition } : {}),
            ...authored,
          };
        });

      // A stable hero has no turn to take (SRD 5.1), so the fight opens on the next in the order,
      // as `settleDownedTurns` does on every later turn. A dying one keeps his: it is a death save.
      openingTurn = Math.max(
        0,
        participants.findIndex(
          (participant) => vitalStateOf(participant as unknown as VitalsInput) !== 'stabilized',
        ),
      );
      if (openingTurn > 0) {
        await db
          .update(combatEncounters)
          .set({ currentTurnOrder: openingTurn })
          .where(eq(combatEncounters.id, encounter.id));
        encounter.currentTurnOrder = openingTurn;
      }
    }

    // ⚡ Bolt: Construct CombatState in-memory to avoid redundant fetch of just-inserted data.
    // This reduces database round-trips from 6 down to 3.
    const activeParticipants = participants.filter((p) => p.isActive);
    const currentParticipant = activeParticipants[openingTurn] || null;

    const turnOrder: TurnOrderEntry[] = InitiativeMechanics.getTurnOrderEntries(
      activeParticipants,
      openingTurn,
      currentParticipant?.id || null,
    );

    return {
      encounter: encounter as CombatEncounter,
      participants,
      turnOrder,
      currentParticipant,
      participantSizes,
    };
  }

  /**
   * End a combat encounter.
   *
   * `reason` is required, and it is required *by the type* rather than defaulted, because the
   * only way an encounter reached a terminal state with nothing to say for itself was that the
   * three callers outside `endCombatIfResolved` were not asked. Every caller now names which
   * ending this is, and the same statement that writes `completed` writes the reason.
   *
   * @param encounterId - Combat encounter ID
   * @param reason - Which ending this is; stored on the row and reported in telemetry
   * @returns Updated encounter, or null when the encounter was already terminal
   */
  static async endCombat(
    encounterId: string,
    userId: string | undefined,
    reason: CombatEndReason,
    executor: Pick<VitalsTx, 'update' | 'select' | 'delete'> = db,
  ): Promise<CombatEncounter | null> {
    // 🛡️ Sentinel: Refactored to perform ownership check atomically in the UPDATE query.
    // This ensures that combat encounters can only be ended by authorized users in a single round-trip.
    // The active-status predicate is also the idempotency claim: exactly one caller can own the
    // terminal transition, so the ending facts and broadcasts cannot be duplicated by a retry.
    // The executor is `db` outside a transaction; concludeEncounter passes its transaction so
    // the claim and the party_defeated session completion commit together (#2517).
    const [updated] = await executor
      .update(combatEncounters)
      .set({
        status: 'completed',
        endedReason: reason,
        endedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(combatEncounters.id, encounterId),
          eq(combatEncounters.status, 'active'),
          userId
            ? exists(
                executor
                  .select()
                  .from(gameSessions)
                  .leftJoin(campaigns, eq(gameSessions.campaignId, campaigns.id))
                  .leftJoin(characters, eq(gameSessions.characterId, characters.id))
                  .where(
                    and(
                      eq(gameSessions.id, combatEncounters.sessionId),
                      or(
                        eq(campaigns.userId, userId),
                        eq(characters.userId, userId),
                        eq(characters.ownerId, userId),
                      ),
                    ),
                  ),
              )
            : sql`true`,
        ),
      )
      .returning();

    if (!updated) {
      // Distinguish an authorized retry of an already-completed encounter from an unknown or
      // unauthorized one without exposing either resource. A concurrent winner also lands here
      // after the active-status claim has changed the row.
      const existing = await this.getEncounterById(encounterId, userId);
      if (!existing) {
        // 🛡️ Sentinel: Throw NotFoundError for unauthorized access to mask resource existence.
        throw new NotFoundError('Combat encounter', encounterId);
      }
      if (existing.status !== 'active') return null;
      // The guarded update should only miss an active row if a concurrent transition won between
      // the two statements. Treat that the same as an already-completed retry.
      return null;
    }

    // #1637: a fight's Hide marks end with the fight, in the same transaction as the claim.
    await clearFightFlags(executor, encounterId);
    // Lazy: spell-effects reads the board, and the board's service imports this file (#2271).
    const { endFightSpells } = await import('./spell-effects.js');
    await endFightSpells(executor, encounterId);
    return updated;
  }

  /**
   * Mark a participant as having left the fight without dying (#2524): the row leaves
   * the turn order (`isActive` false) while HP and consciousness stay exactly as the
   * engine last wrote them, so an exit can never read back as a kill.
   */
  static async markParticipantExited(encounterId: string, participantId: string): Promise<void> {
    await db
      .update(combatParticipants)
      .set({ isActive: false, updatedAt: new Date() })
      .where(
        and(
          eq(combatParticipants.encounterId, encounterId),
          eq(combatParticipants.id, participantId),
        ),
      );
  }

  /**
   * Get complete combat state
   * @param encounterId - Combat encounter ID
   * @returns Complete combat state with participants and turn order
   */
  static async getCombatState(
    encounterId: string,
    userId?: string,
    options?: { includeCharacterClass?: boolean },
  ): Promise<CombatState> {
    // 🛡️ Sentinel: Combined authorization and retrieval into a single relational query.
    // This ensures atomic verification and masks resource existence for unauthorized users.
    const encounterWithParticipants = await db.query.combatEncounters.findFirst({
      where: (ce, { eq, and, exists }) =>
        and(
          eq(ce.id, encounterId),
          userId
            ? exists(
                db
                  .select()
                  .from(gameSessions)
                  .leftJoin(campaigns, eq(gameSessions.campaignId, campaigns.id))
                  .leftJoin(characters, eq(gameSessions.characterId, characters.id))
                  .where(
                    and(
                      eq(gameSessions.id, ce.sessionId),
                      or(
                        eq(campaigns.userId, userId),
                        eq(characters.userId, userId),
                        eq(characters.ownerId, userId),
                      ),
                    ),
                  ),
              )
            : sql`true`,
        ),
      with: {
        session: { columns: { sessionState: true } },
        participants: {
          orderBy: (cp, { asc }) => [asc(cp.turnOrder)],
          with: {
            character: { columns: { class: true, level: true, classLevels: true } },
            npc: { columns: { stats: true } },
            status: true,
            // A condition that ended is no condition: the page and the storyteller read this list.
            conditions: {
              where: (condition, { eq }) => eq(condition.isActive, true),
              with: { condition: true },
            },
          },
        },
      },
    });

    if (!encounterWithParticipants) {
      throw new NotFoundError('Combat encounter', encounterId);
    }

    // Extract participants from the joined result
    const { participants: participantRows, session, ...encounter } = encounterWithParticipants;
    const marks = (
      session?.sessionState as {
        raging?: Record<string, { encounterId?: unknown; expiresRound?: unknown }>;
      } | null
    )?.raging;
    const map = await loadActiveTacticalMap(encounter.sessionId);
    const positions = new Map(
      map?.entities.map((entity) => [entity.id, { x: entity.x, y: entity.y, sceneId: map.id }]),
    );
    const { effects } = spellEffectsIn(session?.sessionState, encounterId);
    const participants = participantRows.map(({ npc, character, ...participant }) => {
      const spellMarks = spellMarksOf(effects, participant.id);
      const armorBonus = armorBonusOf(effects, participant.id);
      const disposition = authoredDisposition(npc?.stats);
      const position = positions.get(participant.id);
      const downedBehavior = authoredDownedBehavior(npc?.stats);
      const authored = authoredNumbers(npc?.stats);
      const rage = marks?.[participant.id];
      const raging =
        encounter.status === 'active' &&
        participant.isActive &&
        participant.participantType === 'player' &&
        rage?.encounterId === encounterId &&
        typeof rage.expiresRound === 'number' &&
        encounter.currentRound < rage.expiresRound;
      const view = {
        ...participant,
        ...(raging ? { raging: true } : {}),
        ...(spellMarks.length ? { spellMarks } : {}),
        ...(armorBonus
          ? {
              armorClass:
                resolveParticipantArmorClass(participant.armorClass, {
                  participantId: participant.id,
                  encounterId,
                }) + armorBonus,
            }
          : {}),
        ...(position ? { position } : {}),
        ...(disposition ? { disposition } : {}),
        ...authored,
        ...(downedBehavior ? { downedBehavior } : {}),
        // The persisted state machine, stamped on the wire so the client (tracker, dying panel,
        // roll prompt) reads it instead of re-deriving it from raw columns (#2518).
        vitalState: vitalStateOf(participant as unknown as VitalsInput),
      };
      // Legal-action generation may request the server-only class fields; ordinary combat-state
      // reads keep the established participant wire shape unchanged.
      if (options?.includeCharacterClass && character) {
        Object.assign(view, {
          characterClass: character.class,
          characterLevel: character.level,
          characterClassLevels: character.classLevels,
        });
      }
      return view;
    });

    // Filter active participants and determine current turn in-memory
    const activeParticipants = participants.filter((p) => p.isActive);
    const currentParticipant = activeParticipants[encounter.currentTurnOrder] || null;
    if (currentParticipant?.participantType === 'player' && currentParticipant.characterId) {
      const { attackBudgetPlan } = await import('./attack-budget-service.js');
      const budget = await attackBudgetPlan(encounterId, currentParticipant.id);
      const remaining = !budget.plan
        ? 0
        : budget.plan.payment === 'remaining'
          ? budget.plan.budget.remaining + 1
          : budget.plan.budget.capacity;
      if (currentParticipant.actionUsed && remaining > 0) {
        Object.assign(currentParticipant, { attackSwingsRemaining: remaining });
      }
    }

    // Build turn order entries in-memory
    const turnOrder: TurnOrderEntry[] = InitiativeMechanics.getTurnOrderEntries(
      activeParticipants,
      encounter.currentTurnOrder,
      currentParticipant?.id || null,
    );

    return {
      encounter: encounter as CombatEncounter,
      participants,
      turnOrder,
      currentParticipant,
    };
  }

  /**
   * Get encounter by ID
   */
  static async getEncounterById(
    encounterId: string,
    userId?: string,
  ): Promise<CombatEncounter | undefined> {
    // 🛡️ Sentinel: Refactored to incorporate ownership verification directly into the query
    // for both authenticated and internal/legacy paths to ensure consistent behavior and existence masking.
    const [result] = await db
      .select({ encounter: combatEncounters })
      .from(combatEncounters)
      .innerJoin(gameSessions, eq(combatEncounters.sessionId, gameSessions.id))
      .leftJoin(campaigns, eq(gameSessions.campaignId, campaigns.id))
      .leftJoin(characters, eq(gameSessions.characterId, characters.id))
      .where(
        and(
          eq(combatEncounters.id, encounterId),
          userId
            ? or(
                eq(campaigns.userId, userId),
                eq(characters.userId, userId),
                eq(characters.ownerId, userId),
              )
            : sql`true`,
        ),
      )
      .limit(1);

    return result?.encounter;
  }

  /**
   * Get active encounter for a session
   */
  static async getActiveEncounter(
    sessionId: string,
    userId?: string,
  ): Promise<CombatEncounter | undefined> {
    // 🛡️ Sentinel: Refactored to incorporate ownership verification directly into the query.
    const [result] = await db
      .select({ encounter: combatEncounters })
      .from(combatEncounters)
      .innerJoin(gameSessions, eq(combatEncounters.sessionId, gameSessions.id))
      .leftJoin(campaigns, eq(gameSessions.campaignId, campaigns.id))
      .leftJoin(characters, eq(gameSessions.characterId, characters.id))
      .where(
        and(
          eq(combatEncounters.sessionId, sessionId),
          eq(combatEncounters.status, 'active'),
          userId
            ? or(
                eq(campaigns.userId, userId),
                eq(characters.userId, userId),
                eq(characters.ownerId, userId),
              )
            : sql`true`,
        ),
      )
      .limit(1);

    return result?.encounter;
  }

  /**
   * #2456: Get the most recently concluded encounter for a session.
   *
   * A concluded encounter no longer appears in `getActiveEncounter`, so the
   * terminal `endedReason` (e.g. `party_defeated`) would otherwise be invisible
   * to the chat route. This lets `/v1/llm/generate` detect that the party was
   * defeated and return a handled terminal state instead of running ordinary
   * generation for a dead character.
   */
  static async getLatestConcludedEncounter(
    sessionId: string,
    userId?: string,
  ): Promise<CombatEncounter | undefined> {
    // 🛡️ Sentinel: ownership verification is part of the query, matching
    // getActiveEncounter, so a user cannot probe another user's sessions.
    const [result] = await db
      .select({ encounter: combatEncounters })
      .from(combatEncounters)
      .innerJoin(gameSessions, eq(combatEncounters.sessionId, gameSessions.id))
      .leftJoin(campaigns, eq(gameSessions.campaignId, campaigns.id))
      .leftJoin(characters, eq(gameSessions.characterId, characters.id))
      .where(
        and(
          eq(combatEncounters.sessionId, sessionId),
          eq(combatEncounters.status, 'completed'),
          userId
            ? or(
                eq(campaigns.userId, userId),
                eq(characters.userId, userId),
                eq(characters.ownerId, userId),
              )
            : sql`true`,
        ),
      )
      .orderBy(desc(combatEncounters.endedAt))
      .limit(1);

    return result?.encounter;
  }
}
