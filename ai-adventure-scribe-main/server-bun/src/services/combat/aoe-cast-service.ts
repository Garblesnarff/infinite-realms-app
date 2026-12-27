import { combatAttackService } from './combat-attack-service.js';
import { CombatEncounterService } from './combat-encounter-service.js';
import { executeCombatIntent } from './combat-intent-service.js';
import { getParticipantAbilityProfile, remainingSpellSlots } from './data-access.js';
import { vitalStateOf, type VitalsInput } from './death-saves-service.js';
import { distantReachFeet } from './metamagic-cast.js';
import { isProvoked, nonHostileDisposition } from './npc-turn-runner.js';
import { loadActiveTacticalMap } from './tactical-map-store.js';
import { notPreparedMessage } from './unprepared-spells.js';
import { facingName, rosterEntryForParticipant } from '../../../../shared/engine-display-name.js';
import {
  assessPlayerCombatSpell,
  isSelfCastSpell,
  noFightReason,
  resolveCatalogSpell,
} from '../../data/spellData.js';
import { BusinessLogicError } from '../../lib/errors.js';
import { calculateAoECast, seenFromPoint } from '../../tactical/aoe.js';
import { describeEntityRoster, resolveEntityRef } from '../../tactical/identity.js';
import { broadcastToRoom } from '../collaboration/room-manager.js';
import { ownedSessionCharacter } from '../dm/dm-feature-gate.js';

import type { CombatActionOrigin } from './combat-intent-service.js';
import type { Spell } from '../../data/spellData.js';
import type { AoECastGeometry } from '../../tactical/aoe.js';
import type { MapEntity, Point, TacticalMap } from '../../tactical/types.js';

export type AoECastRequest = {
  actorId: string;
  spellId: string;
  origin: Point;
  direction: Point | null;
  slotLevel: number | null;
  /** #2261: a known Metamagic option on this cast; the engine checks it and spends its points. */
  metamagic?: string;
  /**
   * Who produced the cast (#2305), forwarded to the intent gateway: the chat batch sends the
   * turn's player-input origin (`sheet_cast` for the sheet's Cast button), the repair loop sends
   * `repair`, and a player area spell no player input made is refused there like any other.
   */
  actionOrigin?: CombatActionOrigin;
};

export type AoEForcedMove = { entityId: string; path: Point[] };
export type AoETargetResult = {
  entityId: string;
  saved: boolean | null;
  finalDamage: number | undefined;
  newHp: number | undefined;
};
export type AoECastDelta = {
  type: 'aoe_cast';
  state: 'player-confirmed' | 'hostile-telegraph';
  actorId: string;
  spellId: string;
  geometry: AoECastGeometry;
  targets: AoETargetResult[];
  /** Always empty: a push sends its own `entity_moved` (#2271). A client that is open now reads it. */
  forcedMoves: AoEForcedMove[];
};
/** Who stands in the area, so the player can read it before the cast (#2271). */
export type AoEPreviewTarget = { id: string; name: string; isFoe: boolean };
export type AoEPreviewDelta = {
  type: 'aoe_preview';
  state: 'player-pending' | 'hostile-telegraph';
  actorId: string;
  spellId: string;
  slotLevel: number | null;
  geometry: AoECastGeometry;
  targets: AoEPreviewTarget[];
};

const publish = (
  sessionId: string,
  delta: AoECastDelta | AoEPreviewDelta | { type: 'aoe_cancelled' },
): void => broadcastToRoom(sessionId, null as never, { ...delta, timestamp: Date.now() });

/** Why an area spell was not cast. The message is shown to the player, so it says what to do. */
export class AoECastRefusedError extends BusinessLogicError {
  constructor(message: string, reason: string, extra: Record<string, unknown> = {}) {
    super(message, { reason, ...extra });
  }
}

const isSelfRange = (spell: Spell): boolean => /^self\b/i.test(spell.range.trim());

/**
 * Where the area starts and which way it points.
 *
 * A "Self" area (Burning Hands' cone) starts at the caster: that is the spell, not a choice the
 * DM gets to make. The DM still says where it is aimed, and it says so most reliably with the
 * cell it named as `origin` — so when that cell is not the caster's own, the cone points at it.
 */
function aimFor(
  spell: Spell,
  actor: MapEntity,
  request: Pick<AoECastRequest, 'origin' | 'direction'>,
): { origin: Point; direction: Point | null } {
  if (!isSelfRange(spell)) return { origin: request.origin, direction: request.direction };
  const origin = { x: actor.x, y: actor.y };
  const aimedAt = { x: request.origin.x - actor.x, y: request.origin.y - actor.y };
  const direction = aimedAt.x || aimedAt.y ? aimedAt : request.direction;
  return { origin, direction };
}

/**
 * GP-061 (#313): refuse an area spell the PC's sheet does not list, before the area is placed.
 * The solo game seats one player character per session, so a PC's cast is theirs. Fails open:
 * a sheet that cannot be read skips the check rather than blocking the cast.
 */
async function assertPcKnowsSpell(
  sessionId: string,
  userId: string,
  actor: MapEntity,
  spell: Spell,
): Promise<void> {
  let characterId: string | null = null;
  try {
    const character = await ownedSessionCharacter(sessionId, userId);
    characterId = character?.id ?? null;
  } catch {
    return;
  }
  if (!characterId) return;
  let spellIds: string[];
  let unprepared: string[];
  try {
    const profile = await getParticipantAbilityProfile({ characterId });
    spellIds = profile.spellIds ?? [];
    unprepared = profile.unpreparedSpellIds ?? [];
  } catch {
    return;
  }
  if (unprepared.includes(spell.id)) {
    throw new AoECastRefusedError(notPreparedMessage(spell.name), 'spell_not_prepared', {
      spellId: spell.id,
    });
  }
  const isKnown = spellIds.some((known) => resolveCatalogSpell(known)?.id === spell.id);
  if (!isKnown) {
    throw new AoECastRefusedError(
      `Spell refused: ${spell.name} is not on ${actor.name ?? 'the caster'}'s sheet — cast a spell you know or have prepared`,
      'spell_not_known',
      { spellId: spell.id },
    );
  }
}

/** An area that catches nobody rolls nothing, so it is refused, and the slot is kept (#2304). */
function refuseEmptyArea(spell: Spell, isWalledOff: boolean): never {
  const { sizeFeet, shape } = spell.areaOfEffect!;
  const size = `${sizeFeet}-foot ${shape}`;
  throw new AoECastRefusedError(
    isWalledOff
      ? `a wall stops the ${size} before it reaches a creature — move to where nothing stands between you and cast it again; no slot was spent`
      : isSelfRange(spell)
        ? `the ${size} catches no creature from where it was aimed — move within ${sizeFeet} feet of a target and cast it again; no slot was spent`
        : `the ${size} catches no creature there — aim it nearer to a target and cast it again; no slot was spent`,
    'aoe_no_targets',
  );
}

/** SRD 5.1: the point of a burst is within the spell's range, with a clear path from the caster. */
function whyOriginIsUnreachable(
  map: TacticalMap,
  spell: Spell,
  actor: MapEntity,
  origin: Point,
  metamagic: string | undefined,
): string | null {
  const stated = Number(/^\d+/.exec(spell.range)?.[0] ?? 0);
  const reach = metamagic === 'distant' ? distantReachFeet(spell.range, stated) : stated;
  const { distanceFeet, hasLineOfSight } = seenFromPoint(map, origin, actor);
  const cell = map.cells[origin.y]?.[origin.x];
  return !cell
    ? 'that point is off the board'
    : distanceFeet > reach
      ? `that point is out of its ${reach}-foot reach — move closer, or aim nearer`
      : !hasLineOfSight || cell.blocksSight || cell.cover === 3
        ? 'a wall stands between you and that point — move, or aim at another one'
        : null;
}

function refuseUnreachableOrigin(
  map: TacticalMap,
  spell: Spell,
  actor: MapEntity,
  origin: Point,
  metamagic: string | undefined,
): void {
  const why = whyOriginIsUnreachable(map, spell, actor, origin, metamagic);
  if (why)
    throw new AoECastRefusedError(
      `Spell refused: ${spell.name}: ${why}; no slot was spent`,
      'aoe_origin_unreachable',
    );
}

/**
 * Whether this area, aimed at a creature the way a press in the Cast menu aims it, catches that
 * creature. The menu asks before the press; `prepare` below refuses by the same rules after it (#2396).
 */
export function areaCatches(
  map: TacticalMap,
  spell: Spell,
  actor: MapEntity,
  target: MapEntity,
  metamagic?: string,
): boolean {
  if (!spell.areaOfEffect) return false;
  const isAtADistance = !isSelfRange(spell);
  const { origin, direction } = aimFor(spell, actor, {
    origin: { x: target.x, y: target.y },
    direction: null,
  });
  if (isAtADistance && whyOriginIsUnreachable(map, spell, actor, origin, metamagic)) return false;
  return calculateAoECast(
    map,
    actor.id,
    spell.areaOfEffect,
    origin,
    direction,
    isAtADistance,
  ).targets.some(({ id }) => id === target.id);
}

async function prepare(sessionId: string, request: AoECastRequest, userId: string) {
  const [map, spell] = await Promise.all([
    loadActiveTacticalMap(sessionId),
    resolveCatalogSpell(request.spellId),
  ]);
  if (!map)
    throw new AoECastRefusedError(
      'there is no tactical map for this fight, so the area cannot be placed — name one target and cast it again',
      'no_tactical_map',
    );
  // #902: a spell with no area that the engine acknowledges as a self cast (Detect Magic
  // is the reported case) is cast on the caster — there is no target to name, so the
  // "name its target" refusal must not fire. The cast is synthesized on the actor's own
  // cell in the return below, and the engine resolves it as a self cast. A Self-range
  // spell the engine does not resolve (False Life and its kin) refuses as what it is —
  // never with "name its target", which is the one instruction it cannot be obeyed by.
  // A no-area spell with a real range keeps the original refusal: it genuinely needs
  // a target named.
  const selfCast = !!spell && !spell.areaOfEffect && isSelfCastSpell(spell);
  if (!spell?.areaOfEffect && !selfCast) {
    if (spell && isSelfRange(spell))
      throw new AoECastRefusedError(
        `${spell.name} is cast on yourself, and it ${noFightReason(spell)} — cast another spell or take another action; no slot was spent`,
        'self_spell_not_resolved',
      );
    throw new AoECastRefusedError(
      `${spell?.name ?? request.spellId} has no area of effect — name its target and cast it again`,
      'no_area_of_effect',
    );
  }
  // The DM copies the digest slug ("the-apprentice"), the client echoes participant ids, and the
  // model sometimes writes the display name. The board answers all three; an exact-id `find`
  // answered only the second and refused the rest (#2304).
  const actor = resolveEntityRef(map.entities, request.actorId);
  if (!actor)
    throw new AoECastRefusedError(
      `the caster '${request.actorId}' is not on the tactical map (on the map: ${describeEntityRoster(map.entities)})`,
      'caster_not_on_map',
      { roster: describeEntityRoster(map.entities) },
    );
  // GP-061 (#313): the sheet check runs at propose time, not just at resolve. A spell the
  // caster does not know is refused at once — no area is placed and no "Confirm spell area"
  // is asked. Mirrors prepareSpellCast's ordering (sheet before combat-spell assessment).
  if (actor.type === 'pc') {
    await assertPcKnowsSpell(sessionId, userId, actor, spell);
  }
  // A spell with no rule in a fight (Web) is refused here, before the board asks to confirm it (#2262).
  const verdict = assessPlayerCombatSpell(spell.id, spell.name, request.slotLevel ?? spell.level);
  if (!verdict.castable) throw new AoECastRefusedError(verdict.message, verdict.reason);
  const { origin, direction } = aimFor(spell, actor, request);
  // A cone or line with no direction is an empty template: `isAoECell` answers false for every
  // cell, so the cast would reach the "catches no creature" refusal with a hint about distance
  // that is not the problem. Say what is missing instead.
  const shape = spell.areaOfEffect?.shape;
  const directional =
    shape === 'cone' || shape === 'line' || (shape === 'cube' && isSelfRange(spell));
  if (directional && (!direction || (!direction.x && !direction.y)))
    throw new AoECastRefusedError(
      `${spell.name} is a ${spell.areaOfEffect!.sizeFeet}-foot ${spell.areaOfEffect!.shape} and was given no direction — say which way you aim it (at which creature) and cast it again; no slot was spent`,
      'aoe_no_direction',
    );
  if (spell.areaOfEffect && !isSelfRange(spell)) {
    refuseUnreachableOrigin(map, spell, actor, origin, request.metamagic);
  }
  // A self cast has no template to calculate: its whole geometry is the caster's cell and its only
  // target is the caster (calculateAoECast would exclude the source by design).
  const cast = spell.areaOfEffect
    ? calculateAoECast(map, actor.id, spell.areaOfEffect, origin, direction, !isSelfRange(spell))
    : {
        geometry: {
          shape: 'sphere',
          sizeFeet: 0,
          origin,
          direction: null,
          cells: [{ x: actor.x, y: actor.y }],
        } satisfies AoECastGeometry,
        targets: [actor],
        shielded: [],
      };
  const encounter = await CombatEncounterService.getActiveEncounter(sessionId, userId);
  if (!encounter)
    throw new AoECastRefusedError('there is no active fight to cast it in', 'no_active_encounter');
  const state = await CombatEncounterService.getCombatState(encounter.id, userId);
  // The dead make no saving throw.
  const targetIds = cast.targets
    .map(({ id }) => id)
    .filter((id) => {
      const participant = state.participants.find((each) => each.id === id);
      return !participant || vitalStateOf(participant as unknown as VitalsInput) !== 'dead';
    });
  if (!targetIds.length) refuseEmptyArea(spell, cast.shielded.length > 0);
  return { spell, actor, origin, geometry: cast.geometry, state, targetIds };
}

type CombatState = Awaited<ReturnType<typeof CombatEncounterService.getCombatState>>;

function previewTargets(state: CombatState, targetIds: readonly string[]): AoEPreviewTarget[] {
  const roster = state.participants.map(rosterEntryForParticipant);
  return targetIds.map((id) => {
    const participant = state.participants.find((each) => each.id === id);
    const row = (participant ?? {}) as Record<string, unknown>;
    return {
      id,
      name: facingName(participant?.name, id, roster),
      isFoe:
        participant?.participantType !== 'player' &&
        (!nonHostileDisposition(row) || isProvoked(row)),
    };
  });
}

const foesOf = (state: CombatState, targetIds: readonly string[]): string[] =>
  previewTargets(state, targetIds)
    .filter(({ isFoe }) => isFoe)
    .map(({ id }) => id);

/** What the cast itself would refuse is refused before the card asks: no action, slot or point left. */
async function assertCastIsPaidFor(
  state: CombatState,
  request: AoECastRequest,
  cast: { spell: Spell; actor: MapEntity; origin: Point; targetIds: string[] },
  userId: string,
): Promise<void> {
  const { spell, actor, origin, targetIds } = cast;
  const slotLevel = request.slotLevel ?? spell.level;
  await combatAttackService.proposeSpellAttack(
    state.encounter.id,
    {
      casterId: actor.id,
      targetIds,
      spellId: spell.id,
      spellName: spell.name,
      slotLevel,
      metamagic: request.metamagic,
      areaOrigin: origin,
      areaFoeIds: foesOf(state, targetIds),
    },
    userId,
  );
  const characterId = state.participants.find(({ id }) => id === actor.id)?.characterId;
  const remaining = characterId && spell.level ? await remainingSpellSlots(characterId) : null;
  // A level with no row yet is filled in by the cast itself.
  if (remaining?.get(slotLevel) === 0)
    throw new AoECastRefusedError(`No available level ${slotLevel} spell slots`, 'no_spell_slot');
}

export async function proposeAoECast(sessionId: string, request: AoECastRequest, userId: string) {
  const prepared = await prepare(sessionId, request, userId);
  const { spell, actor, geometry, state, targetIds } = prepared;
  const playerCast = actor.type === 'pc';
  const targets = previewTargets(state, targetIds);
  // The player's own area from Self is cast at once, unless it catches somebody who is no foe.
  const autoConfirm =
    playerCast && isSelfRange(spell) && targets.every(({ id, isFoe }) => isFoe || id === actor.id);
  // While a creature still holds the turn there is nothing to count yet: the cast itself checks.
  if (playerCast && !autoConfirm && state.currentParticipant?.id === actor.id) {
    await assertCastIsPaidFor(state, request, prepared, userId);
  }
  const preview: AoEPreviewDelta = {
    type: 'aoe_preview',
    state: playerCast ? 'player-pending' : 'hostile-telegraph',
    actorId: actor.id,
    spellId: request.spellId,
    slotLevel: request.slotLevel,
    geometry,
    targets,
  };
  publish(sessionId, preview);
  return { preview, autoConfirm, hostile: !playerCast };
}

/** The player gave the cast up. Every open tab takes the area off its board. */
export const cancelAoECast = (sessionId: string): void =>
  publish(sessionId, { type: 'aoe_cancelled' });

/** The broadcast aggregate, plus the engine's own result for the caller's transcript line. */
export type AoECastResolution = { delta: AoECastDelta; engineResult: unknown };

/**
 * Resolve damage/saves through the combat engine, then apply every failed-save
 * push against the same in-memory tactical map. Only the completed aggregate is
 * broadcast, making this safe for spectators and future co-op clients.
 *
 * An area that catches nobody is refused, not resolved as an empty cast: nothing was rolled, so
 * there is no engine line to show, and a silent success is exactly what let the DM narrate a
 * Burning Hands the engine never saw (#2304). The slot is kept, and the refusal says what to do.
 */
export async function resolveAoECast(
  sessionId: string,
  request: AoECastRequest,
  userId: string,
): Promise<AoECastResolution> {
  const { spell, actor, origin, geometry, state, targetIds } = await prepare(
    sessionId,
    request,
    userId,
  );
  const engineResult = await executeCombatIntent(
    state.encounter.id,
    {
      type: 'spell',
      actorId: actor.id,
      targetIds,
      spellId: request.spellId,
      spellName: spell.name,
      slotLevel: request.slotLevel ?? undefined,
      ...(request.metamagic ? { metamagic: request.metamagic } : {}),
      ...(spell.areaOfEffect ? { areaOrigin: origin, areaFoeIds: foesOf(state, targetIds) } : {}),
      expectedVersion: state.encounter.version,
    },
    userId,
    actor.type === 'pc' ? 'player' : 'dm',
    undefined,
    request.actionOrigin,
  );
  const outcomes =
    (
      engineResult as {
        results?: Array<{ hit?: boolean; finalDamage?: number; targetNewHp?: number }>;
      }
    ).results ?? [];
  const targets = targetIds.map((entityId, index) => ({
    entityId,
    saved: spell.saveAbility ? outcomes[index]?.hit === false : null,
    finalDamage: outcomes[index]?.finalDamage,
    newHp: outcomes[index]?.targetNewHp,
  }));
  const delta: AoECastDelta = {
    type: 'aoe_cast',
    state: actor.type === 'pc' ? 'player-confirmed' : 'hostile-telegraph',
    actorId: actor.id,
    spellId: request.spellId,
    geometry,
    targets,
    forcedMoves: [],
  };
  publish(sessionId, delta);
  return { delta, engineResult };
}
