/**
 * The only way an encounter is allowed to stop.
 *
 * There were four. `endCombatIfResolved` did the whole job — recorded the sentence the DM
 * narrates, ended the encounter, tore down the board, emitted `combat_ended`, republished the
 * state. The three route-level paths each did some subset of it, and the one the DM actually
 * reaches — `combat_transition: "end"`, which lands on `/tactical-map/end` — did the least:
 * it destroyed the map and flipped the row to `completed` with no reason, no telemetry, and
 * nothing written for the DM to read on its next turn.
 *
 * That is precisely what playtest run 18's encounter 2 was. The monster stood at 2 of 11 hit
 * points, no `combat_ended` was ever logged, the row said `completed`, and the next encounter
 * opened with no acknowledgement that a fight had just been walked away from. A player would
 * have watched a fight simply stop.
 *
 * So the subset-doing is gone. Every terminal transition calls `concludeEncounter`, it takes a
 * `CombatEndReason` it cannot default, and it always does all five things in the order that
 * makes the fifth one reachable: the DM fact is written BEFORE the board is torn down, because
 * `recordDmTacticalFact` writes onto the session's latest tactical map row and the teardown is
 * what makes that row stop being the active one.
 *
 * @module server/services/combat/combat-ending
 */
import { and, eq } from 'drizzle-orm';

import { recoverAmmunition } from './ammunition-recovery.js';
import { CombatEncounterService } from './combat-encounter-service.js';
import {
  combatExitsOf,
  describeCombatExit,
  describeSceneEndRefusal,
  evaluateSceneEnd,
  partyHasLeftTheFight,
  type CombatExitDeclaration,
} from './combat-end-guard.js';
import { recordCombatEndMemories } from './combat-end-memories.js';
import { trackCombatEvent } from './combat-events.js';
import { publishCombatState } from './combat-sync-service.js';
import { awardCombatVictoryXp, ensureCombatVictoryXpNotice } from './combat-xp.js';
import { vitalStateOf, type VitalsInput, type WakeOutcome } from './death-saves-service.js';
import { recordDmTacticalFact } from './tactical-action-service.js';
import { destroyTacticalCombatMap } from './tactical-combat-lifecycle.js';
import { loadActiveTacticalMap } from './tactical-map-store.js';
import { db } from '../../../../db/client';
import { characterStats, gameSessions } from '../../../../db/schema/index';
import { alert } from '../../lib/alerting.js';
import { logger } from '../../lib/logger.js';
import { slugify, entitySlug, resolveEntityRef } from '../../tactical/identity.js';
import { broadcastToRoom } from '../collaboration/room-manager.js';
import { publishStoryCharacterUpdate } from '../dm/story-broadcast.js';
import { NarrativeLedgerService } from '../narrative/narrative-ledger-service.js';

import type { CombatEndReason } from '../../types/combat.js';

/**
 * The sentence the DM is handed when the fight is over — one per reason, because "the fight
 * ended" and "you walked away from a fight you were winning" are different scenes and the DM
 * narrated neither of them for eighteen runs.
 *
 * Each is written as a completed event with an explicit instruction not to open a new fight in
 * the same breath, which is the failure mode these replace: a fresh encounter starting with no
 * narrative acknowledgement that the previous one had happened.
 */
export function describeCombatEnd(reason: CombatEndReason): string {
  switch (reason) {
    case 'last_hostile_defeated':
      return (
        'THE FIGHT IS OVER: the last hostile has fallen and the party is victorious. Narrate ' +
        'the end of the combat — the final blow, the aftermath, what the party is left standing ' +
        'in. Do not start a new encounter in the same breath.'
      );
    case 'party_defeated':
      return (
        'THE FIGHT IS OVER: no member of the party is still able to fight. Narrate the defeat ' +
        'and what becomes of them. Do not start a new encounter in the same breath.'
      );
    case 'player_down_stable':
      return describeStableWake([]);
    case 'dm_ended_scene':
      return (
        'THE FIGHT IS OVER: combat has ended by your own scene transition, with combatants ' +
        'still standing. Nobody was defeated. Narrate how the fighting stopped — a retreat, a ' +
        'surrender, a parley, an interruption — and account for every creature that was still ' +
        'up. Do not narrate a victory that did not happen, and do not start a new encounter in ' +
        'the same breath.'
      );
    case 'ended_by_request':
      return (
        'THE FIGHT IS OVER: this encounter was closed while it was still running. Narrate how ' +
        'the fighting stopped and where the surviving combatants went. Do not start a new ' +
        'encounter in the same breath.'
      );
    case 'abandoned':
      return (
        'THE FIGHT IS OVER: this encounter was abandoned mid-fight. Narrate the party breaking ' +
        'off — what they leave behind them, and what is still standing when they go. Do not ' +
        'narrate a victory that did not happen, and do not start a new encounter in the same ' +
        'breath.'
      );
    case 'player_surrendered':
      return (
        "THE FIGHT IS OVER: the party has surrendered. The fighting stops on the player's " +
        'terms — narrate the surrender itself, what the other side does with a party that ' +
        'yielded, and what becomes of everyone still standing. Do not narrate a defeat that ' +
        'did not happen, and do not start a new encounter in the same breath.'
      );
    case 'ended_idle':
      return (
        'THE FIGHT IS OVER: this encounter sat unfinished and untouched for so long that it was ' +
        'closed automatically. Nobody acted in it — not the party, not you. Narrate the fight ' +
        'breaking off and what became of everyone still standing when it did, without inventing ' +
        'a blow that was never struck. Do not narrate a victory that did not happen, and do not ' +
        'start a new encounter in the same breath.'
      );
  }
}

/**
 * The sentence for a hero who stabilised with nobody left to fight beside them: not a death, a
 * story beat. `wake` carries the hours the engine rolled; without it (the bare reason) the DM is
 * told only that the hero stabilised.
 */
export function describeStableWake(wake: WakeOutcome[]): string {
  const woke = wake
    .map(
      (entry) =>
        `${entry.name} stabilised and lay unconscious for ${entry.hours} ` +
        `hour${entry.hours === 1 ? '' : 's'} (1d4 rolled by the engine); they now wake with 1 HP`,
    )
    .join('; ');
  return (
    `THE FIGHT IS OVER, and nobody died: ${woke || 'the fallen hero stabilised'}. This is a ` +
    'story beat, not a death. Narrate what the creatures did while the hero lay stable — ' +
    'they left, looted, or dragged the body away, as the fight and the campaign suggest — ' +
    'and then the hero waking, with the elapsed time. If you say they were looted, name what ' +
    'is missing; if you say they were dragged, say where they woke. Do not narrate a death, ' +
    'and do not start a new encounter in the same breath.'
  );
}

/** A defeat on either side is a resolution; everything else stopped a fight that was still live. */
const isResolution = (reason: CombatEndReason): boolean =>
  reason === 'last_hostile_defeated' ||
  reason === 'party_defeated' ||
  reason === 'player_down_stable' ||
  // A surrender is the player's own decisive ending, named on the end line: not a fight that
  // stopped for reasons nobody recorded (#262).
  reason === 'player_surrendered';

/**
 * The fact that names the dead for the DM's next turn (#919).
 *
 * `describeCombatEnd` says a hostile fell; it never says who, and the ledger's dead
 * facts ride a different block. The DM that gets only "the last hostile has fallen"
 * still holds its own pre-kill picture of the fight — a creature it was narrating as
 * wounded — and offers another swing at it (Hark D2-006: "barely clinging to its
 * feet", "strike again at the wounded Cultist", one turn after the kill). So the
 * ending also leaves this, in the same channel and the same shape as
 * `describeCombatExit`'s "It is NOT dead": the names, the state, and the instruction
 * that follows from it.
 */
export function describeDeadCombatants(deadNames: string[]): string {
  const names = deadNames.join(', ');
  return deadNames.length === 1
    ? `${names} is DEAD. Do not narrate it as alive or merely wounded, do not let it act ` +
        'or speak, and do not offer attacks, spells, or any other action against it.'
    : `THE DEAD: ${names} are dead. Do not narrate any of them as alive or merely ` +
        'wounded, do not let them act or speak, and do not offer attacks, spells, or ' +
        'any other action against them.';
}

/**
 * Persist only facts the combat engine can prove. Ledger failures are deliberately non-fatal:
 * combat state must still close if a deployment has not applied the narrative migration yet.
 *
 * Returns the dead participants' names so the caller can leave them in the DM's
 * tactical facts as well (#919); empty when nobody died or the roster could not be
 * read — the same non-fatal terms as the ledger write itself.
 */
async function recordCombatNarrativeFacts(
  encounterId: string,
  sessionId: string,
  userId: string,
  reason: CombatEndReason,
): Promise<string[]> {
  // The roster read stands apart from the ledger writes below: the caller leaves
  // the dead in the DM's tactical facts from these names (#919), and a ledger
  // failure must not take the names down with it.
  let participants: Awaited<
    ReturnType<typeof CombatEncounterService.getCombatState>
  >['participants'];
  try {
    const state = await CombatEncounterService.getCombatState(encounterId, userId);
    participants = state.participants;
  } catch (error) {
    logger.warn({
      msg: 'NARRATIVE_FACT_WRITE_FAILED',
      encounterId,
      sessionId,
      error: error instanceof Error ? error.message : error,
    });
    alert('narrative_fact_write_failed', {
      sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
  const outcomes = participants.map((participant) => ({
    participant,
    state: vitalStateOf(participant as unknown as VitalsInput),
  }));
  try {
    for (const { participant, state } of outcomes) {
      if (state !== 'dead' && state !== 'unconscious') continue;
      await NarrativeLedgerService.assertFact(
        {
          sessionId,
          subjectType: participant.participantType === 'player' ? 'party' : 'npc',
          subjectName: participant.name,
          predicate: 'status',
          value: { state, encounterId },
          knownBy: ['dm'],
          source: 'engine',
        },
        userId,
      );
    }

    // An explicit client abandonment means the party broke off while the encounter was live.
    // Keep this separate from creature death so the DM cannot turn an unresolved retreat into
    // a victory on the next turn.
    if (reason === 'abandoned') {
      // A player exit (#2580) already wrote the party's slug (fled or surrendered) when it was
      // recorded; writing `fled` over it would turn every yield into a flight.
      const partyFacts = await NarrativeLedgerService.currentFacts(sessionId, userId, {
        subjectType: 'party',
        subjectName: 'party',
      });
      const partyStatus = partyFacts.find((fact) => fact.predicate === 'status');
      const recordedFor = (partyStatus?.value as { encounterId?: string } | undefined)?.encounterId;
      if (recordedFor !== encounterId) {
        await NarrativeLedgerService.assertFact(
          {
            sessionId,
            subjectType: 'party',
            subjectName: 'party',
            predicate: 'status',
            value: { state: 'fled', encounterId },
            knownBy: ['dm'],
            source: 'engine',
          },
          userId,
        );
      }
    }
  } catch (error) {
    logger.warn({
      msg: 'NARRATIVE_FACT_WRITE_FAILED',
      encounterId,
      sessionId,
      error: error instanceof Error ? error.message : error,
    });
    // The write is non-fatal, but a ledger that silently stops recording deaths is the exact
    // failure #1680 exists to surface: combat still closes cleanly, so nothing else in the
    // turn looks wrong. Page on it (v2 guardrail 3).
    alert('narrative_fact_write_failed', {
      sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return outcomes
    .filter(({ state }) => state === 'dead')
    .map(({ participant }) => participant.name)
    .filter(Boolean);
}

/**
 * Ends `encounterId` and leaves behind every record of the ending: a reason on the row, a
 * `combat_ended` telemetry line, a sentence in the DM's next context, a torn-down board, and a
 * republished state.
 *
 * `sessionId` is taken rather than looked up so the fact can still be written when the caller
 * has already read the encounter — and so this never has to answer what to do about a fact for
 * a session it could not find.
 */
export async function concludeEncounter(
  encounterId: string,
  sessionId: string,
  userId: string,
  requestedReason: CombatEndReason,
  options: {
    exits?: CombatExitDeclaration[];
    wake?: WakeOutcome[];
    /**
     * Filled in with whether THIS call claimed the terminal transition. `true` is returned for a
     * claim and for an encounter somebody else already concluded; only the first may go on to
     * wake anyone (the claimer owns the ending's side effects).
     */
    claim?: { claimed: boolean };
    /**
     * #570: hold the victory-XP chat line back. The award is still stored (the notice's
     * recovery source), but no chat row is written here: the caller owns a row for the
     * killing action that is only inserted after this returns, and the notice inserted
     * first would sort ahead of the blow that won the fight. The caller MUST flush with
     * `ensureCombatVictoryXpNotice` once its row exists; a caller that never does leaves
     * the notice to the recovery points (the next conclusion of this encounter re-posts
     * it from the stored award, as before).
     */
    deferVictoryNotice?: boolean;
  } = {},
): Promise<boolean> {
  // The live-hostile guard (#2524) sits at this one choke point: every path that sets
  // `dm_ended_scene` funnels through here, so a DM scene end can never close a fight
  // while a hostile stands conscious and active. Only an explicit fled / surrendered /
  // withdrew declaration accounts for a standing hostile, and it is marked as that
  // state — never as dead. The guard itself is read-only; exits are applied only
  // after the terminal claim below, so a concurrent conclusion leaves nothing behind.
  let exitDecision: ReturnType<typeof evaluateSceneEnd> | null = null;
  let exitState: Awaited<ReturnType<typeof CombatEncounterService.getCombatState>> | null = null;
  let boardSlugOf: (participant: { id: string; name?: string | null }) => string = (participant) =>
    slugify(participant.name ?? participant.id);
  // #2580: a guard cleared by the party leaving the fight (#2580) is not the DM deciding the
  // scene was over — nobody was left in it. It is recorded as the abandonment it is, so the row
  // cannot later be read as a fight the DM ended while hostiles stood.
  let reason: CombatEndReason = requestedReason;
  if (requestedReason === 'dm_ended_scene') {
    exitState = await CombatEncounterService.getCombatState(encounterId, userId);
    if (exitState.encounter.status !== 'active') return true;
    // The DM addresses participants by the board's slugs — numbered for duplicates
    // (`goblin-2`) — never by database id, so exits resolve through the tactical map
    // exactly as the turn-order block derives them.
    const map = await loadActiveTacticalMap(sessionId).catch(() => null);
    boardSlugOf = (participant: { id: string; name?: string | null }): string => {
      const entity = map ? resolveEntityRef(map.entities, participant.id) : null;
      return entity ? entitySlug(entity) : slugify(participant.name ?? participant.id);
    };
    const roster = exitState.participants as unknown as Parameters<typeof evaluateSceneEnd>[0];
    // #2580: a party that has left the fight makes the standing creatures nobody's problem, so
    // there is no live hostile left to protect a scene end from. Judged on the full roster,
    // which is what this call site has: the exited player is still a row here.
    // Only a roster that HAD a player row can have lost it to an exit: with no player row at all
    // the #2524 guard still judges the live hostiles.
    const partyLeft =
      roster.some((participant) => participant.participantType === 'player') &&
      partyHasLeftTheFight(roster);
    exitDecision = partyLeft
      ? { allowed: true as const, exits: combatExitsOf(options.exits) }
      : evaluateSceneEnd(roster, combatExitsOf(options.exits), boardSlugOf);
    // Recorded as the abandonment it is: an end the player walked out of is not the DM having
    // decided the scene was over, and the row should never be readable as one (#2524).
    if (partyLeft) reason = 'abandoned';
    if (!exitDecision.allowed) {
      logger.warn({
        msg: 'COMBAT_END_REFUSED_LIVE_HOSTILES',
        alert: true,
        encounterId,
        sessionId,
        liveHostiles: exitDecision.unaccounted.map((participant) => ({
          participantId: participant.id,
          name: participant.name ?? null,
          currentHp: participant.status?.currentHp ?? null,
        })),
      });
      alert('combat_end_refused_live_hostiles', { sessionId, error: `encounter=${encounterId}` });
      await recordDmTacticalFact(sessionId, describeSceneEndRefusal(exitDecision.unaccounted));
      return false;
    }
  }

  // #310: recover a lost victory-XP notice before the claim. A retry that returns on
  // the already-concluded encounter re-posts the notice from the stored award without
  // re-awarding; on the first call there is no stored award yet, so this is a no-op.
  // Skipped when the caller defers the notice (#570): the recovery then happens at the
  // caller's flush, so a recovered notice cannot jump ahead of the killing blow either.
  if (reason === 'last_hostile_defeated' && !options.deferVictoryNotice) {
    await ensureCombatVictoryXpNotice({ encounterId, sessionId, userId });
  }

  // Claim the terminal transition before writing any side effects. The conditional update is
  // the idempotency boundary: a post-conclusion retry returns here without another ledger fact,
  // tactical instruction, telemetry event, teardown, or publish.
  // #2517: a party defeat completes the session in the same transaction as the claim, so
  // the chronicle can be written for a dead run — but only when the hero actually died.
  // A party defeat can also mean a stabilised party (nobody standing or dying); that
  // hero's run continues in this session. The completion, the load gate and the message
  // refusal all read the same single truth: `vital_state === 'dead'`.
  let ammunitionRows: Awaited<ReturnType<typeof recoverAmmunition>> = [];
  let heroDied = false;
  const concluded = await db.transaction(async (tx) => {
    const claimed = await CombatEncounterService.endCombat(encounterId, userId, reason, tx);
    if (claimed) ammunitionRows = await recoverAmmunition(tx, encounterId, sessionId, userId);
    if (claimed && reason === 'party_defeated') {
      const [session] = await tx
        .select({ characterId: gameSessions.characterId })
        .from(gameSessions)
        .where(eq(gameSessions.id, sessionId));
      const [stats] = session?.characterId
        ? await tx
            .select({ vitalState: characterStats.vitalState })
            .from(characterStats)
            .where(eq(characterStats.characterId, session.characterId))
        : [];
      if (stats?.vitalState === 'dead') {
        heroDied = true;
        await tx
          .update(gameSessions)
          .set({ status: 'completed', endTime: new Date(), updatedAt: new Date() })
          .where(and(eq(gameSessions.id, sessionId), eq(gameSessions.status, 'active')));
      }
    }
    return claimed;
  });
  if (options.claim) options.claim.claimed = Boolean(concluded);
  if (!concluded) {
    logger.info({
      msg: 'COMBAT_END_ALREADY_CONCLUDED',
      encounterId,
      sessionId,
      reason,
    });
    return true;
  }

  if (ammunitionRows.length) {
    broadcastToRoom(sessionId, null as never, {
      type: 'chat',
      sessionId,
      engineRows: ammunitionRows.map((row) => ({
        id: row.id,
        sequence: row.sequenceNumber,
        text: row.message,
        kind: 'system',
        sessionId,
        timestamp: (row.timestamp ?? new Date()).toISOString(),
        context: row.context,
      })),
    });
  }

  if (exitDecision?.allowed && exitState) {
    for (const declaration of exitDecision.exits) {
      const participant = exitState.participants.find(
        (candidate) =>
          candidate.id === declaration.participant_id ||
          boardSlugOf(candidate) === declaration.participant_id,
      );
      if (!participant) continue;
      await CombatEncounterService.markParticipantExited(encounterId, participant.id);
      await recordDmTacticalFact(
        sessionId,
        describeCombatExit(participant.name || participant.id, declaration.exit),
      );
      try {
        await NarrativeLedgerService.assertFact(
          {
            sessionId,
            subjectType: 'npc',
            subjectName: participant.name || participant.id,
            predicate: 'status',
            value: { state: declaration.exit, encounterId },
            knownBy: ['dm'],
            source: 'engine',
          },
          userId,
        );
      } catch (error) {
        logger.warn({
          msg: 'NARRATIVE_FACT_WRITE_FAILED',
          encounterId,
          sessionId,
          error: error instanceof Error ? error.message : error,
        });
      }
    }
  }

  const deadNames = await recordCombatNarrativeFacts(encounterId, sessionId, userId, reason);
  await recordCombatEndMemories({ sessionId, userId, encounterId, reason, deadNames });
  // The encounter row is already claimed as completed, but the tactical board remains active
  // until after this write. This is the only ordering in which the reason the fight ended can
  // reach the DM at all.
  await recordDmTacticalFact(
    sessionId,
    options.wake?.length
      ? reason === 'player_down_stable'
        ? describeStableWake(options.wake)
        : `${describeCombatEnd(reason)} ${describeStableWake(options.wake)}`
      : describeCombatEnd(reason),
  );
  // #919: the fight-over sentence never names the fallen, so the DM's next turn also
  // gets the dead by name — recorded in the same window, before the teardown below,
  // for the same reason as the sentence above.
  if (deadNames.length) {
    await recordDmTacticalFact(sessionId, describeDeadCombatants(deadNames));
  }
  // #310: a won fight awards XP with a visible message. The award lands on the sheet in
  // `awardCombatVictoryXp`, which also ensures the deterministic engine chat line (the
  // player always sees it); the DM's victory narration covers the fiction. Already awarded
  // by the game, so the DM must not set xp_award for this victory on top of it. Recorded
  // after the victory sentence so the DM reads the outcome before the award.
  if (reason === 'last_hostile_defeated') {
    const { awarded } = await awardCombatVictoryXp(
      { encounterId, sessionId, userId },
      options.deferVictoryNotice ? { postNotice: false } : {},
    );
    if (awarded.length) {
      const total = awarded.reduce((sum, entry) => sum + entry.xp, 0);
      const breakdown = awarded.map((entry) => `${entry.name}: +${entry.xp} XP`).join('; ');
      await recordDmTacticalFact(
        sessionId,
        `COMBAT XP: the game awarded ${total} XP total for this victory — ${breakdown}. ` +
          'This is already on their character sheets and posted in chat. Do not set xp_award ' +
          'for this victory. Narrate the victory without restating the XP.',
      );
    }
  }
  await destroyTacticalCombatMap(sessionId);
  trackCombatEvent('combat_ended', { encounterId, sessionId, reason });
  // An encounter stopped while it was still winnable is the thing run 18 could not see. It
  // stays a distinct, alertable line rather than one `reason` value among five in a counter.
  if (!isResolution(reason)) {
    logger.warn({
      msg: 'COMBAT_ENDED_UNRESOLVED',
      alert: true,
      encounterId,
      sessionId,
      reason,
    });
    // Loud, not just logged (#1680): this was previously an `alert: true` marker nobody
    // consumed. A fight ending unresolved is exactly the "working and broken look the same"
    // continuity failure the alerting module exists for.
    alert('combat_ended_unresolved', { sessionId, error: `reason=${reason}` });
    trackCombatEvent('abandonment', { encounterId, sessionId, reason });
  }
  await publishCombatState(encounterId, userId, 'combat_ended');
  // #2373: the story is over with the hero.
  if (heroDied) {
    const { startFinishedStoryChronicle } = await import('../session-chronicle.js');
    startFinishedStoryChronicle({ sessionId, userId });
  }
  // #1356: a flee ending a fight hits the hero with the parting opportunity attack, but
  // publishCombatState only emits combat_state_updated, so the in-session header/sheet keeps
  // pre-flee HP. Re-emit the character update with the post-hit HP; never fail conclusion.
  try {
    const [session] = await db
      .select({ characterId: gameSessions.characterId })
      .from(gameSessions)
      .where(eq(gameSessions.id, sessionId));
    const [stats] = session?.characterId
      ? await db
          .select({
            currentHitPoints: characterStats.currentHitPoints,
            maxHitPoints: characterStats.maxHitPoints,
          })
          .from(characterStats)
          .where(eq(characterStats.characterId, session.characterId))
      : [];
    if (stats) {
      publishStoryCharacterUpdate(sessionId, 'combat_ended', {
        currentHp: stats.currentHitPoints,
        maxHp: stats.maxHitPoints,
      });
    } else {
      publishStoryCharacterUpdate(sessionId, 'combat_ended');
    }
  } catch (error) {
    logger.warn({
      msg: 'COMBAT_END_CHARACTER_BROADCAST_FAILED',
      encounterId,
      sessionId,
      error: error instanceof Error ? error.message : error,
    });
  }
  return true;
}
