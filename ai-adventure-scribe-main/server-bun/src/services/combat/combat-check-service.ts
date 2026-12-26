/**
 * The engine owner for mid-combat ability checks (#2420).
 *
 * Until this existed, a player who typed "shove the goblin" in a fight got narration with no
 * roll and no state: the attack path resolved weapons, spells and saves, and nothing resolved a
 * player's ability check. This service is that missing owner. It claims what the check costs (a
 * hero's shove or grapple takes one attack of the Attack action, every other check the action),
 * resolves the SRD contest, applies the condition, writes the engine line, and feeds the fact to
 * the DM prompt.
 *
 * The rules live in `combat-check-rules.ts`; this file is the state-changing half: roster,
 * action economy, conditions, and the words the DM reads.
 *
 * Additive: no new columns. Prone and Grappled are rows the shipped `conditions_library` seed
 * already inserts, and a shove's push moves the target on the tactical map (`pushOnBoard`).
 */
import { describeOutcome } from './combat-check-outcome-text.js';
import {
  CHECK_DEFINITIONS,
  SHOVE_PUSH_FEET,
  parleyDcFor,
  passivePerception,
  resolveContestedCheck,
  resolveDcCheck,
  resolveEscapeCheck,
  type CheckActorProfile,
  type CombatCheckKind,
  type ResolvedCombatCheck,
  type ShoveOutcome,
} from './combat-check-rules.js';
import { CombatEncounterService } from './combat-encounter-service.js';
import { isRaging, markHiddenAttacker } from './combat-turn-flags.js';
import {
  claimTurnActionAndResolve,
  claimTurnBonusActionAndResolve,
} from './combat-turn-resources.js';
import { getParticipantAbilityProfile } from './data-access.js';
import { CHECK_CONDITION_SOURCE, grappleOf, grappleSource } from './grapple-source.js';
import { isHoldingSpell, PASS_WITHOUT_TRACE } from './held-self-spell.js';
import { heroRace, withHeroLuck } from './hero-race.js';
import { isProvoked, nonHostileDisposition } from './npc-turn-runner.js';
import { recordParleyHold } from './parley-hold.js';
import { pushOnBoard } from './push-on-board.js';
import { showTargetNumbersForSession } from './session-target-numbers.js';
import { breakFree, spellHoldOn } from './spell-effects.js';
import { recordDmTacticalFact } from './tactical-action-service.js';
import { loadActiveTacticalMap } from './tactical-map-store.js';
import { abilityModifier } from '../../../../shared/ability-modifier';
import { facingName, rosterEntryForParticipant } from '../../../../shared/engine-display-name';
import { LUCKY_WORDS } from '../../../../shared/lucky';
import { rollD20Pair, type D20Dice } from '../../lib/dice.js';
import { BusinessLogicError, NotFoundError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { getDistance } from '../../tactical/engine.js';
import { entitySlug, slugify } from '../../tactical/identity.js';
import { tacticalSizeForParticipant } from '../../tactical/participant-size.js';
import { ConditionsService } from '../conditions-service.js';

import type { CombatCheckIntent as DeclaredCombatCheck } from '../../../../shared/combat-check-intent.js';
import type { EntitySize, TacticalMap } from '../../tactical/types.js';

/**
 * How long each condition a check applies lasts. Prone is the 1-round backstop to standing up on
 * the creature's own turn; Grappled has no timer, it ends by `settleCheckConditionsForTurn`.
 */
const CHECK_CONDITION_DURATION = {
  Prone: { durationType: 'rounds' as const, durationValue: 1 },
  Grappled: { durationType: 'permanent' as const, durationValue: undefined },
};

/** What the caller sent, plus the d20 the player's popup kept. */
type CombatCheckIntent = Omit<DeclaredCombatCheck, 'kind'> & {
  kind: DeclaredCombatCheck['kind'] | 'search';
};

export interface CombatCheckIntentRequest {
  encounterId: string;
  intent: CombatCheckIntent;
  actorId: string;
  /** The target's participant id, resolved from the intent's `targetName` by the caller. */
  targetId?: string;
  userId: string;
  /**
   * The encounter version the caller read, claimed under `claimTurnAction` exactly as an attack's
   * is (#2420). Passing the CURRENT version instead would make the optimistic-concurrency check
   * pass by construction and let two racing clients both resolve the same check.
   */
  expectedVersion: number;
  /** The player's own d20 from the roll dialog; absent = the engine rolls it. */
  d20?: number;
  /** Which way a successful shove lands, chosen by the player in the confirm. */
  shoveOutcome?: ShoveOutcome;
  /**
   * #1635: a Cunning Action Hide costs the bonus action instead of the Action. The claim is the
   * bonus-action wrapper; the resolution, and the hidden mark it sets, are the same.
   */
  costsBonusAction?: boolean;
}

/** The engine's answer: the numbers, the line, and what changed. */
export interface CombatCheckResult {
  kind: CombatCheckKind;
  success: boolean;
  /** The Engine line, e.g. "Shove: 14 (nat 11+3) vs Goblin Athletics 9 — success, Goblin is prone". */
  engineLine: string;
  /** The engine line as the DM reads it: without the DC when target numbers are hidden. */
  dmEngineLine: string;
  /** The fact handed to the DM prompt; always present, on success and on failure alike. */
  dmFact: string;
  actorId: string;
  targetId?: string;
  /** The condition written on a participant, when one was written. */
  conditionApplied?: { participantId: string; condition: string };
  /** The condition an escape removed, when it succeeded. */
  conditionRemoved?: { participantId: string; condition: string };
  /** The parley DC the engine set, for a parley. */
  parleyDc?: number;
  actorRoll: ResolvedCombatCheck['actor'];
  opposedBy: number | null;
}

type CombatState = Awaited<ReturnType<typeof CombatEncounterService.getCombatState>>;

/**
 * A check participant as the rules need them: their ability scores and their level.
 *
 * Read through `getParticipantAbilityProfile` so a player character resolves through
 * `character_stats` and an NPC through its authored stat block — the same profile the attack
 * resolver uses, rather than a second, subtly different reader.
 */
async function checkProfileOf(participant: unknown): Promise<CheckActorProfile> {
  const profile = await getParticipantAbilityProfile(participant);
  // A DM-structured monster has no `characterId` and no `npcId`, so the reader returns no scores
  // for it. Its printed scores were stored on the row's `monsterAttack` at seating.
  const stored = (
    participant as { monsterAttack?: { abilityScores?: Record<string, number> } } | null
  )?.monsterAttack?.abilityScores;
  const scores = Object.keys(profile.scores).length ? profile.scores : (stored ?? profile.scores);
  if (!Object.keys(scores).length) {
    // No stat block anywhere: every ability reads 10 (+0). Said in the log rather than silently.
    logger.info({
      msg: 'COMBAT_CHECK_ABILITY_DEFAULTED',
      participantId: (participant as { id?: string } | null)?.id ?? null,
      reason: 'no_stat_block',
    });
  }
  return {
    scores,
    level: profile.level,
    skillProficiencies: profile.skillProficiencies,
    expertiseProficiencies: profile.expertiseProficiencies,
    bardLevel: profile.bardLevel,
  };
}

/**
 * Whether the actor's sheet grants the check's skill.
 *
 * An NPC stat block prints no skill proficiencies, so a creature contributes the ability modifier
 * alone. A player character contributes proficiency when `skill_proficiencies` names the skill —
 * a proficient Athletics shove is a different roll from an unproficient one, and resolving both
 * as unproficient quietly costs the player their bonus.
 */
export function isProficientIn(profile: CheckActorProfile, skill: string): boolean {
  const target = skill.toLowerCase();
  return (profile.skillProficiencies ?? []).some(
    (entry) => entry.toLowerCase().replace(/[^a-z0-9]/g, '') === target.replace(/[^a-z0-9]/g, ''),
  );
}

/**
 * The highest passive Perception among the creatures searching for the player.
 *
 * SRD: a hide is measured against the searchers' passive Perception, so with two hostiles the
 * HIGHER one is the test — hiding from the ogre while the goblin can still see you is not hidden.
 * Only hostile, standing creatures count; an ally's or a neutral's Perception is not looking for them.
 */
function highestHostilePassivePerception(
  state: CombatState,
  actorId: string,
  profiles: Map<string, CheckActorProfile>,
  authored: Map<string, number | null>,
): { perception: number; watchers: string[] } {
  const watchers: string[] = [];
  let perception = 0;
  for (const participant of state.participants) {
    if (participant.id === actorId || !participant.isActive) continue;
    if (participant.participantType === 'player') continue;
    // Only creatures that are hostile to the player and still standing are searching: an ally or
    // a neutral creature, or one that is down, is not looking for the actor.
    const record = participant as unknown as Record<string, unknown>;
    if (nonHostileDisposition(record) && !isProvoked(record)) continue;
    if (((participant as { status?: { currentHp: number } | null }).status?.currentHp ?? 1) <= 0) {
      continue;
    }
    const profile = profiles.get(participant.id);
    if (!profile) continue;
    const value = passivePerception(profile, authored.get(participant.id) ?? null);
    if (value > perception) {
      perception = value;
      watchers.length = 0;
    }
    if (value === perception) watchers.push(participant.id);
  }
  return { perception, watchers };
}

/**
 * An authored `parleyDc` / `passivePerception` from a creature's stat block.
 *
 * Read from the participant row itself, because that is where `getCombatState` puts them: it
 * flattens the joined `npc` row's authored numbers onto the participant (see
 * `authoredNumbers` in combat-encounter-service), exactly as it has always flattened
 * `disposition`. Reading `participant.npc.stats` here would find nothing on every row.
 */
function authoredStatNumber(participant: unknown, key: string): number | null {
  const value = (participant as Record<string, unknown> | null)?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** "Goblin" / "The Goblin", whichever the encounter already uses for this participant. */
const labelOf = (state: CombatState, participantId: string): string => {
  const participant = state.participants.find((entry) => entry.id === participantId);
  return facingName(
    participant?.name,
    participantId,
    state.participants.map(rosterEntryForParticipant),
  );
};

/**
 * Apply a condition to a participant through the one writer that owns them.
 *
 * `ConditionsService.applyCondition` is the same path the status route uses, so the row lands in
 * `combat_participant_conditions` with the library's mechanical effects attached — which is how
 * Grappled's "speed becomes 0" reaches the rest of the engine without this file re-deriving it.
 */
async function applyCondition(
  participantId: string,
  encounterId: string,
  condition: 'Prone' | 'Grappled',
  source: string,
): Promise<{ participantId: string; condition: string }> {
  const { durationType, durationValue } = CHECK_CONDITION_DURATION[condition];
  await ConditionsService.applyCondition(
    participantId,
    encounterId,
    condition,
    durationType,
    durationValue,
    undefined,
    undefined,
    source,
  );
  return { participantId, condition };
}

/**
 * Resolve a hide or a parley: the two checks measured against a DC rather than a contest die.
 *
 * Split out of `executeCombatCheck` because the hide has to look at the whole room (the highest
 * hostile passive Perception) while the parley reads one creature's disposition — two different
 * reads of the roster, one shared resolution call.
 */
async function resolveNonContestedCheck(params: {
  intent: CombatCheckIntent;
  actorProfile: CheckActorProfile;
  actorSkillProficient: boolean;
  state: CombatState;
  actorId: string;
  target?: unknown;
  actorD20?: number;
  roll: () => number;
}): Promise<ResolvedCombatCheck> {
  const { intent, actorProfile, state, actorId, roll } = params;
  const shared = {
    actorProfile,
    actorSkillProficient: params.actorSkillProficient,
    ...(params.actorD20 !== undefined ? { actorD20: params.actorD20 } : {}),
    roll,
  };

  if (intent.kind === 'hide') {
    const profiles = new Map<string, CheckActorProfile>();
    const authored = new Map<string, number | null>();
    for (const participant of state.participants) {
      profiles.set(participant.id, await checkProfileOf(participant));
      authored.set(participant.id, authoredStatNumber(participant, 'passivePerception'));
    }
    const { perception, watchers } = highestHostilePassivePerception(
      state,
      actorId,
      profiles,
      authored,
    );
    // With nobody searching there is no Perception to beat, so the check cannot fail.
    const dc = watchers.length ? perception : 0;
    const hider = state.participants.find((participant) => participant.id === actorId);
    return resolveDcCheck({
      ...shared,
      actorProfile: {
        ...actorProfile,
        passWithoutTrace: !!hider && (await isHoldingSpell(hider, PASS_WITHOUT_TRACE)),
      },
      kind: 'hide',
      dc,
      opposedByLabel: watchers.length ? `passive Perception ${dc}` : 'no watchers',
    });
  }

  if (intent.kind === 'search') {
    return resolveDcCheck({ ...shared, kind: 'search', dc: null });
  }

  const target = params.target as { id?: string; disposition?: string | null } | undefined;
  const authored = target?.id ? authoredStatNumber(target, 'parleyDc') : null;
  const { dc, source } = parleyDcFor(target?.disposition, authored);
  logger.info({
    msg: 'COMBAT_CHECK_PARLEY_DC_SET',
    encounterId: state.encounter.id,
    targetId: target?.id ?? null,
    disposition: target?.disposition ?? null,
    dc,
    source,
  });
  return resolveDcCheck({
    ...shared,
    kind: rulesKindFor(intent) as 'persuade' | 'intimidate',
    dc,
    opposedByLabel: `DC ${dc}`,
  });
}

/**
 * What a successful check changes, per kind.
 *
 * Prone and Grappled are the two the SRD names and the two `conditions_library` already carries.
 * A hide has NO condition row in the shipped seed and `combat_participants` has no hidden
 * column, so a successful hide is recorded as a fact the DM must honour rather than as engine
 * state — see the migration proposed in the PR body. A parley likewise writes no condition: the
 * SRD grants no condition for talking, and the outcome is that the creature holds its action.
 */
/**
 * The rules check an intent resolves to.
 *
 * The two vocabularies differ on purpose: the intent says `parley` (what the player was trying to
 * do) while the rules distinguish `persuade` from `intimidate` (which Charisma skill is spent, and
 * therefore which ability and which skill proficiency apply). Everything downstream — the skill
 * the modifier is built from, the definition, the resolution — keys off this one value.
 */
function rulesKindFor(intent: CombatCheckIntent): keyof typeof CHECK_DEFINITIONS {
  if (intent.kind !== 'parley') return intent.kind;
  return intent.parleySkill === 'intimidate' ? 'intimidate' : 'persuade';
}

const SIZE_ORDER = ['tiny', 'small', 'medium', 'large', 'huge', 'gargantuan'] as const;

/**
 * SRD 5.1: the target of a shove or a grapple can be no more than one size larger than the
 * creature making it. Sizes come from the board entity, which seating filled from the resolved
 * stat block; a participant the board does not hold falls back to the catalog lookup.
 */
export function checkTargetTooLarge(
  map: TacticalMap | null | undefined,
  participants: ReadonlyArray<{
    id: string;
    name?: string | null;
    participantType?: string | null;
  }>,
  actorId: string,
  targetId: string,
): { tooLarge: boolean; actorSize: EntitySize; targetSize: EntitySize } {
  const sizeOf = (id: string): EntitySize => {
    const entity = map?.entities.find((candidate) => candidate.id === id);
    if (entity) return entity.size;
    const participant = participants.find((candidate) => candidate.id === id);
    return tacticalSizeForParticipant({
      name: participant?.name ?? '',
      participantType: participant?.participantType ?? 'monster',
    });
  };
  const actorSize = sizeOf(actorId);
  const targetSize = sizeOf(targetId);
  const tooLarge = SIZE_ORDER.indexOf(targetSize) - SIZE_ORDER.indexOf(actorSize) > 1;
  return { tooLarge, actorSize, targetSize };
}

/** #1635: a creature's natural reach for a grapple or a shove (2014 SRD). */
export const CHECK_REACH_FEET = 5;

/**
 * #1635: 2014 SRD: a grapple or a shove needs the target within the attacker's reach. Reach is 5 ft —
 * a player's natural reach. A reach weapon adds reach only "when you attack with it", and grapple
 * and shove are not weapon attacks, so it never applies here.
 *
 * When the map or either entity is missing, the distance cannot be measured and the check refuses
 * nothing: chips are still offered and the theatre-of-mind fight keeps today's behaviour.
 */
export function checkTargetOutOfReach(
  map: TacticalMap | null | undefined,
  actorId: string,
  targetId: string,
): { outOfReach: boolean; distanceFeet: number | null; reachFeet: number } {
  const reachFeet = CHECK_REACH_FEET;
  const actorEntity = map?.entities.find((candidate) => candidate.id === actorId);
  const targetEntity = map?.entities.find((candidate) => candidate.id === targetId);
  if (!map || !actorEntity || !targetEntity) {
    return { outOfReach: false, distanceFeet: null, reachFeet };
  }
  const distanceFeet = getDistance(actorEntity, targetEntity);
  return { outOfReach: distanceFeet > reachFeet, distanceFeet, reachFeet };
}

async function refuseOversizedTarget(
  state: CombatState,
  request: CombatCheckIntentRequest,
  map?: TacticalMap | null,
): Promise<void> {
  const { intent, actorId, targetId } = request;
  if ((intent.kind !== 'shove' && intent.kind !== 'grapple') || !targetId) return;
  const loadedMap =
    map === undefined ? await loadActiveTacticalMap(state.encounter.sessionId) : map;
  const { tooLarge, actorSize, targetSize } = checkTargetTooLarge(
    loadedMap,
    state.participants,
    actorId,
    targetId,
  );
  if (!tooLarge) return;
  throw new BusinessLogicError(
    `${labelOf(state, actorId)} (${actorSize}) cannot ${intent.kind} ${labelOf(state, targetId)} (${targetSize}): ` +
      'the target can be no more than one size larger.',
    { reason: 'check_target_too_large', actorSize, targetSize },
  );
}

/** The round of the target's next turn: this round if it has yet to act, otherwise the next. */
function nextTurnRound(state: CombatState, actorId: string, targetId: string): number {
  const orderOf = (id: string): number =>
    state.participants.find((entry) => entry.id === id)?.turnOrder ?? 0;
  return orderOf(targetId) > orderOf(actorId)
    ? state.encounter.currentRound
    : state.encounter.currentRound + 1;
}

async function applyCheckOutcome(params: {
  resolution: ResolvedCombatCheck;
  request: CombatCheckIntentRequest;
  state: CombatState;
}): Promise<{
  conditionApplied?: { participantId: string; condition: string };
  conditionRemoved?: { participantId: string; condition: string };
  consequence: string;
}> {
  const { resolution, request } = params;
  const { encounterId, targetId } = request;
  if (!resolution.success) return { consequence: '' };

  // A hide targets nobody: it is measured against everyone in the room, so it is settled before
  // the target guard below. Placing it after would make its branch unreachable and a won hide
  // would record nothing at all.
  if (resolution.kind === 'hide') {
    await markHiddenAttacker(encounterId, request.actorId);
    return {
      consequence: `${labelOf(params.state, request.actorId)} is hidden until an attack or discovery`,
    };
  }
  if (!targetId) return { consequence: '' };

  switch (resolution.kind) {
    case 'shove': {
      if (request.shoveOutcome === 'push') {
        const target = labelOf(params.state, targetId);
        const pushed = await pushOnBoard(
          params.state.encounter.sessionId,
          request.actorId,
          targetId,
          SHOVE_PUSH_FEET,
        );
        return {
          consequence: pushed
            ? `${target} is pushed ${SHOVE_PUSH_FEET} feet away from ${labelOf(params.state, request.actorId)}`
            : `but ${target} does not move: the space behind it is blocked`,
        };
      }
      return {
        conditionApplied: await applyCondition(
          targetId,
          encounterId,
          'Prone',
          CHECK_CONDITION_SOURCE,
        ),
        // The DM told a won shove as a step back (#2236): only a push moves the creature.
        consequence: `${labelOf(params.state, targetId)} is prone and does not move`,
      };
    }
    case 'grapple':
      return {
        conditionApplied: await applyCondition(
          targetId,
          encounterId,
          'Grappled',
          grappleSource(request.actorId),
        ),
        consequence: `${labelOf(params.state, targetId)} is grappled, speed 0`,
      };
    case 'escape': {
      const held = grappleOf(
        params.state.participants.find((entry) => entry.id === request.actorId),
      );
      if (held) await ConditionsService.removeCondition(held.conditionId, encounterId);
      return {
        conditionRemoved: { participantId: request.actorId, condition: 'Grappled' },
        consequence: `${labelOf(params.state, request.actorId)} breaks free of ${labelOf(params.state, targetId)}'s grapple`,
      };
    }
    case 'persuade':
    case 'intimidate':
      await recordParleyHold(
        params.state.encounter.sessionId,
        targetId,
        nextTurnRound(params.state, request.actorId, targetId),
      );
      return { consequence: `${labelOf(params.state, targetId)} holds its next action` };
    default:
      return { consequence: '' };
  }
}

/**
 * Turn a resolved check into everything a turn owes the player: the condition, the Engine line,
 * the DM fact, and the result the intent route returns.
 */
async function applyResolution(params: {
  resolution: ResolvedCombatCheck;
  request: CombatCheckIntentRequest;
  state: CombatState;
  target: unknown;
}): Promise<CombatCheckResult> {
  const { resolution, request, state } = params;
  const { encounterId, actorId, targetId } = request;

  // Read before the outcome is applied: a push moves the token, and a read that fails after it would
  // hand the action back for a second push.
  const showTargetNumbers = await showTargetNumbersForSession(state.encounter.sessionId);
  const map = await loadActiveTacticalMap(state.encounter.sessionId);
  const { conditionApplied, conditionRemoved, consequence } = await applyCheckOutcome({
    resolution,
    request,
    state,
  });
  const targetLabel = targetId ? labelOf(state, targetId) : null;
  const actorLabel = labelOf(state, actorId);
  const parleyDc =
    resolution.kind === 'persuade' || resolution.kind === 'intimidate'
      ? resolution.opposedBy
      : null;
  const { engineLine, dmEngineLine, dmFact, result } = describeOutcome({
    resolution,
    consequence,
    actorLabel,
    targetLabel,
    ...(parleyDc !== null ? { parleyDc } : {}),
    showTargetNumbers,
  });

  // The fact goes to the DM prompt through the same channel every other engine fact uses, so a
  // resolved check is a turn the DM was told about rather than a silent one (#2381's narration
  // gate). `recordDmTacticalFact` is a no-op when the encounter has no active board.
  const slugOnBoard = (id: string, label: string): string => {
    const entity = map?.entities.find((candidate) => candidate.id === id);
    return entity ? entitySlug(entity) : slugify(label);
  };
  await recordDmTacticalFact(state.encounter.sessionId, dmFact, {
    kind: resolution.kind,
    actorSlug: slugOnBoard(actorId, actorLabel),
    actorIsPlayer:
      state.participants.find((entry) => entry.id === actorId)?.participantType === 'player',
    ...(targetId && targetLabel ? { targetSlug: slugOnBoard(targetId, targetLabel) } : {}),
    ...(result ? { hit: resolution.success, result } : {}),
  });

  logger.info(
    {
      msg: 'COMBAT_CHECK_RESOLVED',
      encounterId,
      sessionId: state.encounter.sessionId,
      actorId,
      targetId: targetId ?? null,
      kind: resolution.kind,
      success: resolution.success,
      actorTotal: resolution.actor.total,
      opposedBy: resolution.opposedBy,
      condition: conditionApplied?.condition ?? null,
    },
    '[combat] mid-combat ability check resolved',
  );

  return {
    kind: resolution.kind,
    success: resolution.success,
    engineLine,
    dmEngineLine,
    dmFact,
    actorId,
    ...(targetId ? { targetId } : {}),
    ...(conditionApplied ? { conditionApplied } : {}),
    ...(conditionRemoved ? { conditionRemoved } : {}),
    ...(parleyDc !== null ? { parleyDc } : {}),
    actorRoll: resolution.actor,
    opposedBy: resolution.opposedBy,
  };
}

/** The sheet stores exhaustion as a condition with no level, so only the effect of level 1 is known. */
async function isExhausted(characterId?: string | null): Promise<boolean> {
  if (!characterId) return false;
  const { getActiveCharacterConditions } = await import('../dm/story-conditions.js');
  return (await getActiveCharacterConditions(characterId)).some(
    ({ name }) => name.toLowerCase() === 'exhaustion',
  );
}

/**
 * A Strength check against the save DC of the spell that holds the actor (SRD 5.1, Entangle). It
 * costs the action. On a success the actor is free.
 */
async function breakSpellHold(
  request: CombatCheckIntentRequest,
  state: CombatState,
  caught: { effectId: string; spellName: string; dc: number },
  roll?: () => number,
): Promise<CombatCheckResult> {
  const { encounterId, actorId, userId } = request;
  const { sessionId } = state.encounter;
  const actorLabel = labelOf(state, actorId);
  return claimTurnActionAndResolve(actorId, encounterId, request.expectedVersion, async () => {
    const fresh = await CombatEncounterService.getCombatState(encounterId, userId);
    const actor = fresh.participants.find((participant) => participant.id === actorId);
    const profile = await checkProfileOf(actor);
    const raging = !!actor?.characterId && (await isRaging(encounterId, actorId));
    const given = request.d20 ?? roll?.();
    const engineDice = rollD20Pair(raging, await isExhausted(actor?.characterId));
    const dice: D20Dice =
      given !== undefined
        ? { kept: given }
        : actor?.characterId
          ? await withHeroLuck(actor.characterId, engineDice, raging)
          : engineDice;
    const natural = dice.kept;
    const modifier = abilityModifier(profile.scores.str ?? 10);
    const total = natural + modifier;
    const success = total >= caught.dc;
    const versus = (await showTargetNumbersForSession(sessionId)) ? ` vs DC ${caught.dc}` : '';
    const sum = `${total} (nat ${natural}${modifier < 0 ? '-' : '+'}${Math.abs(modifier)})`;
    if (success) await breakFree(encounterId, actorId, caught.effectId);
    const consequence = success
      ? `${actorLabel} breaks free of ${caught.spellName}`
      : `${actorLabel} stays caught in ${caught.spellName}`;
    const lucky = dice.again ? ` (${LUCKY_WORDS})` : '';
    const engineLine = `Break free: STR ${sum}${lucky}${versus} — ${success ? 'success' : 'failure'}, ${consequence}.`;
    const dmFact = `${consequence}.`;
    await recordDmTacticalFact(sessionId, dmFact);
    return {
      kind: 'escape',
      success,
      engineLine,
      dmEngineLine: engineLine,
      dmFact,
      actorId,
      actorRoll: { d20: natural, modifier, total },
      opposedBy: caught.dc,
    };
  });
}

/**
 * Resolve one mid-combat check and write down what happened.
 *
 * `roll` is injected so a test can pin both dice; production leaves it undefined and the engine
 * rolls. The claim wraps the whole resolution, so a failure mid-resolution cannot strand the turn.
 * A shove or a grapple costs a player one attack; every other check costs the action.
 */
export async function executeCombatCheck(
  request: CombatCheckIntentRequest,
  roll?: () => number,
): Promise<CombatCheckResult> {
  const { encounterId, intent, actorId, userId } = request;
  const state = await CombatEncounterService.getCombatState(encounterId, userId);
  const actor = state.participants.find((participant) => participant.id === actorId);
  if (!actor) throw new NotFoundError('Combat participant', actorId);

  // An escape names no target: the creature holding the actor is the one it is tested against.
  let targetId = request.targetId;
  if (intent.kind === 'escape') {
    const held = grappleOf(actor);
    if (!held) {
      // #2271: caught by a spell (Entangle), it breaks free with a Strength check against the DC.
      const caught = await spellHoldOn(encounterId, actorId);
      if (caught) return breakSpellHold(request, state, caught, roll);
      throw new BusinessLogicError(
        `${labelOf(state, actorId)} is not grappled, so there is nothing to escape.`,
        { reason: 'not_grappled' },
      );
    }
    targetId = held.grapplerId;
  }
  const checkRequest = { ...request, ...(targetId ? { targetId } : {}) };
  // Refused before the action is claimed, so a refusal costs the player nothing.
  const needsTarget = (intent.kind === 'shove' || intent.kind === 'grapple') && targetId;
  if (needsTarget) {
    const map = await loadActiveTacticalMap(state.encounter.sessionId);
    await refuseOversizedTarget(state, checkRequest, map);
    const { outOfReach, distanceFeet, reachFeet } = checkTargetOutOfReach(
      map,
      actorId,
      targetId as string,
    );
    if (outOfReach) {
      throw new BusinessLogicError(
        `${labelOf(state, targetId as string)} is out of reach (${distanceFeet} ft); grapple and shove need a target within ${reachFeet} ft.`,
        { reason: 'check_target_out_of_reach', distanceFeet, reachFeet },
      );
    }
  }

  const resolve = async (): Promise<CombatCheckResult> => {
    const fresh = await CombatEncounterService.getCombatState(encounterId, userId);
    const actorProfile = await checkProfileOf(
      fresh.participants.find((participant) => participant.id === actorId),
    );
    const target = targetId
      ? fresh.participants.find((participant) => participant.id === targetId)
      : undefined;
    const targetProfile = target ? await checkProfileOf(target) : null;
    if (intent.kind === 'shove' || intent.kind === 'grapple' || intent.kind === 'escape') {
      if (actor.characterId) actorProfile.strengthAdvantage = await isRaging(encounterId, actorId);
      if (target?.characterId && targetProfile) {
        targetProfile.strengthAdvantage = await isRaging(encounterId, target.id);
      }
    }
    actorProfile.exhausted = await isExhausted(actor.characterId);
    if (targetProfile) targetProfile.exhausted = await isExhausted(target?.characterId);
    if (actor.characterId) actorProfile.lucky = (await heroRace(actor.characterId)).lucky;
    if (target?.characterId && targetProfile) {
      targetProfile.lucky = (await heroRace(target.characterId)).lucky;
    }
    const die = roll ?? (() => Math.floor(Math.random() * 20) + 1);
    const actorD20 = request.d20 !== undefined ? { actorD20: request.d20 } : {};

    // The sheet grants proficiency only where the character sheet names the skill; a creature's
    // stat block names none, so it contributes the ability modifier alone.
    const rulesKind = rulesKindFor(intent);
    const actorSkillProficient = isProficientIn(actorProfile, CHECK_DEFINITIONS[rulesKind].skill);

    const resolution =
      intent.kind === 'shove' || intent.kind === 'grapple'
        ? resolveContestedCheck({
            kind: intent.kind,
            actorProfile,
            actorSkillProficient,
            ...actorD20,
            targetProfile: targetProfile ?? { scores: {}, level: 1 },
            roll: die,
          })
        : intent.kind === 'escape'
          ? resolveEscapeCheck({
              actorProfile,
              athleticsProficient: isProficientIn(actorProfile, 'Athletics'),
              acrobaticsProficient: isProficientIn(actorProfile, 'Acrobatics'),
              ...actorD20,
              grapplerProfile: targetProfile ?? { scores: {}, level: 1 },
              roll: die,
            })
          : await resolveNonContestedCheck({
              intent,
              actorProfile,
              actorSkillProficient,
              state: fresh,
              actorId,
              ...(target ? { target } : {}),
              ...actorD20,
              roll: die,
            });

    return applyResolution({
      resolution,
      request: checkRequest,
      state: fresh,
      target,
    });
  };
  // SRD 5.1: a shove or a grapple takes the place of ONE attack of the Attack action (#2236), so a
  // hero with Extra Attack keeps the other one. As for a weapon attack, the claim and the result
  // are one transaction, so a failure gives the attack back.
  if (
    actor.participantType === 'player' &&
    (intent.kind === 'shove' || intent.kind === 'grapple')
  ) {
    const { claimAttackSwing } = await import('./attack-budget-service.js');
    const { withNpcActionTransaction } = await import('../../../../db/client');
    return withNpcActionTransaction(encounterId, async () => {
      await claimAttackSwing(encounterId, actorId, request.expectedVersion);
      return resolve();
    });
  }
  const claim = request.costsBonusAction
    ? claimTurnBonusActionAndResolve
    : claimTurnActionAndResolve;
  return claim(actorId, encounterId, request.expectedVersion, resolve);
}
