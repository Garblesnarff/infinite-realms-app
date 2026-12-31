import { randomUUID } from 'node:crypto';

import { Elysia, t } from 'elysia';

import { verifyEncounterOwnership, verifySessionOwnership } from './helpers.js';
import {
  combatIntentEnvelopeSchema,
  combatIntentRequestValidator,
  describeIntentRejection,
  type CombatActionOrigin,
} from './intent-schema.js';
import { authenticateRequest } from '../../../lib/auth.js';
import { AppError, BusinessLogicError } from '../../../lib/errors.js';
import { logger } from '../../../lib/logger.js';
import { greyOutOfReach } from '../../../services/combat/cast-menu-reach.js';
import { castMenuSlots } from '../../../services/combat/cast-menu-slots.js';
import { CombatEncounterService } from '../../../services/combat/combat-encounter-service.js';
import {
  clientRequestIdOf,
  readPendingSmite,
  releaseIntentClaim,
  resolveIntentClaim,
  resumeSmite,
  storeIntentResponse,
} from '../../../services/combat/combat-intent-idempotency.js';
import {
  executeCombatIntent,
  getLegalCombatActions,
  proposeCombatAttack,
  type SubmittedCombatIntent,
} from '../../../services/combat/combat-intent-service.js';
import { healthConditionForCombat } from '../../../services/combat/health-condition.js';
import { buildInitiativeOrder } from '../../../services/combat/initiative-order.js';
import { runNpcTurnsIfNpcHolds } from '../../../services/combat/npc-turn-drain.js';
import {
  readPendingCombatEntry,
  saveHeldWords,
} from '../../../services/combat/pending-combat-entry.js';
import { SmiteChoiceRequired } from '../../../services/combat/smite-choice.js';
import { loadActiveTacticalMap } from '../../../services/combat/tactical-map-store.js';
import {
  explainUnprepared,
  unpreparedCastRows,
} from '../../../services/combat/unprepared-spells.js';

const encounterIdParams = t.Object({
  encounterId: t.String({ minLength: 1, maxLength: 255 }),
});

const sessionIdParams = t.Object({
  sessionId: t.String({ minLength: 1, maxLength: 255 }),
});

// Elysia's status union is intentionally framework-owned and wider than a simple number.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapIntentError(set: any, error: unknown, logContext: Record<string, unknown> = {}) {
  if (error instanceof AppError) {
    set.status = error.statusCode;
    if (error.statusCode >= 500) {
      logIntentFailure(error, logContext);
      return {
        error: error.code === 'smite_lookup_unavailable' ? error.message : 'Combat action failed',
      };
    }
    // A 4xx refusal used to leave no line, so the one a player saw had no reason code in the log
    // to match it against (#2374).
    logger.warn(
      {
        ...logContext,
        status: error.statusCode,
        reason: (error.details as { reason?: string } | undefined)?.reason,
        stage: (error.details as { stage?: string } | undefined)?.stage,
        err: error.message,
      },
      'COMBAT_INTENT_REFUSED',
    );
    // Details ride along on client-fixable answers. A refusal the caller cannot act on is a
    // refusal it will re-send verbatim: "Combat participant not found" says a reference missed,
    // and only the roster beside it says what to write instead.
    return { error: error.message, ...(error.details ? { details: error.details } : {}) };
  }
  set.status = 500;
  logIntentFailure(error, logContext);
  return { error: 'Combat action failed' };
}

/**
 * A 500 is the one answer the client cannot act on, and it used to leave no trace: run 13's
 * three spell-proposal 500s had only `request.start`/`request.end` in the log (#2303). Every
 * 5xx now leaves the thrown error beside the request id that surfaced it.
 */
function logIntentFailure(error: unknown, logContext: Record<string, unknown>): void {
  logger.error(
    {
      ...logContext,
      errName: error instanceof Error ? error.name : typeof error,
      errMessage: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    },
    'COMBAT_INTENT_FAILED',
  );
}

export function requestIdOf(context: unknown, request: Request): string {
  const contextRequestId = (context as { requestId?: unknown }).requestId;
  return typeof contextRequestId === 'string'
    ? contextRequestId
    : request.headers.get('x-request-id') || 'unknown';
}

/**
 * #2569: one accepted-intent line with phase/source/origin and whether the
 * player supplied their own d20. No intent bodies, no user text.
 */
function logIntentAccepted(
  context: unknown,
  request: Request,
  params: { encounterId: string },
  payload: {
    intent?: { type: string; d20?: unknown };
    phase?: 'propose' | 'commit';
    source?: 'player' | 'dm';
    origin?: CombatActionOrigin;
  },
): void {
  logger.info(
    {
      requestId: requestIdOf(context, request),
      encounterId: params.encounterId,
      intentType: payload.intent?.type ?? 'unknown',
      phase: payload.phase ?? 'commit',
      source: payload.source ?? 'player',
      origin: payload.origin ?? null,
      d20Supplied: payload.intent?.d20 != null,
    },
    'COMBAT_INTENT_ACCEPTED',
  );
}

export const intentRoutes = new Elysia()
  .get(
    '/:encounterId/legal-actions',
    async (context) => {
      const { request, params, set } = context;
      const { user, error } = await authenticateRequest(request);
      if (error || !user) {
        set.status = 401;
        return { error: error || 'Unauthorized' };
      }
      const access = await verifyEncounterOwnership(params.encounterId, user.userId);
      if (!access.success) {
        set.status = access.error!.status;
        return { error: access.error!.message };
      }
      try {
        const legalActions = await getLegalCombatActions(params.encounterId, user.userId);
        const actions: Array<{ type: string } & Record<string, unknown>> = legalActions.actions;
        // #2396: a spell that reaches no foe from here says so before the press.
        await greyOutOfReach(access.encounter?.sessionId, legalActions.actorId, actions);
        // #2373: the spells say how many slots are left, and a spell without a slot stays, greyed.
        const noSlot = await castMenuSlots(legalActions.actorId, actions);
        // #2327: a spell that is not prepared today stands in the Cast menu, greyed, with the reason.
        // As for the other greyed rows: not when the Action, which Dodge needs too, is gone.
        if (legalActions.actions.some((action) => action.type === 'dodge')) {
          const endTurn = actions.findIndex((action) => action.type === 'end_turn');
          const rows = [
            ...noSlot,
            ...(await unpreparedCastRows(params.encounterId, legalActions.actorId)),
          ];
          actions.splice(endTurn < 0 ? actions.length : endTurn, 0, ...rows);
        }
        // #2569: one info line per legal-actions response with option-type counts.
        // Counts only — no bodies, no user text.
        const optionTypeCounts: Record<string, number> = {};
        for (const action of legalActions.actions) {
          const type = typeof action.type === 'string' ? action.type : 'unknown';
          optionTypeCounts[type] = (optionTypeCounts[type] ?? 0) + 1;
        }
        logger.info(
          {
            requestId: requestIdOf(context, request),
            encounterId: params.encounterId,
            actorId: legalActions.actorId,
            version: legalActions.version,
            optionTypeCounts,
            totalOptions: legalActions.actions.length,
          },
          'LEGAL_ACTIONS_SERVED',
        );
        return legalActions;
      } catch (cause) {
        return mapIntentError(set, cause, {
          requestId: requestIdOf(context, request),
          encounterId: params.encounterId,
        });
      }
    },
    { params: encounterIdParams },
  )
  .post(
    '/:encounterId/intent',
    async (context) => {
      const { request, params, body, set } = context;
      const { user, error } = await authenticateRequest(request);
      if (error || !user) {
        set.status = 401;
        return { error: error || 'Unauthorized' };
      }
      const access = await verifyEncounterOwnership(params.encounterId, user.userId);
      if (!access.success) {
        set.status = access.error!.status;
        return { error: access.error!.message };
      }
      // #51: the client-supplied idempotency key for this submission, if
      // the client sent one. Read from the header directly — the pipeline's
      // `requestIdOf` falls back to a server-generated UUID, which no client
      // will ever resend. The cache lookup itself runs after the propose
      // early-return below, so a propose can never be answered with a
      // commit's stored response; only commits dedupe, and only when the
      // client supplied an id.
      const dedupeId = clientRequestIdOf(request);
      // The envelope schema is deliberately untyped; `combatIntentRequestValidator` below is
      // what actually establishes this shape.
      const payload = body as {
        intent?: SubmittedCombatIntent;
        source?: 'player' | 'dm';
        dmStartedAt?: number;
        phase?: 'propose' | 'commit';
        origin?: CombatActionOrigin;
        playerInput?: unknown;
      };
      if (!payload.intent?.type || !payload.intent.actorId) {
        set.status = 400;
        return { error: 'A typed combat intent with actorId is required' };
      }
      // --- Bad payload: 422 naming the variant that refused it, before any work happens. ---
      if (!combatIntentRequestValidator?.Check(payload)) {
        const rejection = describeIntentRejection(payload);
        const requestId = requestIdOf(context, request);
        // #2427: a type that matches no variant is client text; the log keeps its first 32 chars.
        const sentType = String(payload.intent.type);
        const loggedDetail = rejection.variant
          ? rejection.detail
          : rejection.detail.replace(JSON.stringify(sentType), () =>
              JSON.stringify(sentType.slice(0, 32)),
            );
        logger.warn(
          {
            requestId,
            field: rejection.missing[0] ?? (rejection.variant ? 'intent' : 'intent.type'),
            reason: loggedDetail,
          },
          'COMBAT_INTENT_SCHEMA_REJECTED',
        );
        set.status = 422;
        return rejection;
      }
      // `claimed` tracks whether this request owns a pending idempotency
      // row, and `claimToken` is that row's owner token (the UUID the
      // claim minted): the catch below releases only the row this claim
      // created, so a refused execution never leaves its id 409ing for
      // the 60 s takeover window — and a late release can never delete a
      // takeover owner's live row.
      let claimed = false;
      let claimToken: string | undefined;
      let submitted = payload.intent;
      if (submitted.type === 'attack') {
        // A hit snapshot is only trusted when read from the engine's idempotency row below.
        const { confirmedSmiteHit: _clientSnapshot, ...attack } = submitted;
        submitted = attack;
      }
      try {
        const pendingSmite =
          access.encounter?.status === 'active'
            ? await readPendingSmite(params.encounterId, user.userId).catch((error: unknown) => {
                if (submitted.type === 'dash' || submitted.type === 'move') {
                  throw new AppError(
                    503,
                    'Combat state is temporarily unavailable. Retry your action.',
                    'smite_lookup_unavailable',
                  );
                }
                throw error;
              })
            : null;
        if (
          pendingSmite &&
          ((submitted.type !== 'attack' && submitted.type !== 'end_turn') ||
            (submitted.actorId !== pendingSmite.continuation.hit.actorId &&
              submitted.actorId !== pendingSmite.continuation.intent.actorId))
        ) {
          throw new BusinessLogicError('Resolve the pending Divine Smite choice first.', {
            reason: 'smite_choice_pending',
          });
        }
        const smiteChoice = pendingSmite
          ? {
              id: pendingSmite.id,
              slotLevels: pendingSmite.continuation.slotLevels,
              targetId: pendingSmite.continuation.intent.targetId,
            }
          : undefined;
        // A proposal claims nothing and resolves nothing: it answers what the attack would be
        // so the player can roll their own die against real numbers. Routed here rather than
        // through a sibling endpoint so it inherits this route's authentication, ownership
        // check, and reference resolution unchanged — a proposal computed under looser rules
        // than the commit would be a proposal about a different attack.
        if (payload.phase === 'propose') {
          if (smiteChoice) return { accepted: true, proposal: { smiteChoice } };
          const proposal = await proposeCombatAttack(
            params.encounterId,
            payload.intent,
            user.userId,
            payload.source === 'dm' ? 'dm' : 'player',
          );
          logIntentAccepted(context, request, params, payload);
          return { accepted: true, proposal };
        }
        // #51 FIX round: claim the id BEFORE executing. A retried commit
        // with the same x-request-id returns the stored response instead
        // of executing again; a request that arrives while the first is
        // still executing gets a 409 and the client retries after a short
        // wait. Proposals never reach here (they returned above), so a
        // cached hit is always a completed commit. Only a client-supplied
        // id dedupes; without one the route behaves exactly as before.
        if (dedupeId) {
          const claim = await resolveIntentClaim(params.encounterId, dedupeId);
          if (claim.status === 'cached') {
            logger.info(
              { requestId: dedupeId, encounterId: params.encounterId },
              'COMBAT_INTENT_DEDUPED',
            );
            const { smiteContinuation: _continuation, ...response } = claim.response;
            return response;
          }
          if (claim.status === 'conflict') {
            set.status = 409;
            set.headers['Retry-After'] = '1';
            return {
              error: 'Combat intent already in flight — retry with the same x-request-id',
              code: 'COMBAT_INTENT_IN_FLIGHT',
            };
          }
          claimed = true;
          claimToken = claim.claimToken;
        }
        if (
          submitted.type === 'attack' &&
          submitted.offerSmite &&
          (!claimed || payload.origin !== 'action_bar')
        ) {
          throw new BusinessLogicError('This Divine Smite choice needs a keyed player attack.');
        }
        const smiteDecision = submitted.type === 'attack' ? submitted.smiteChoiceId : undefined;
        if (smiteDecision) {
          const slot = submitted.type === 'attack' ? submitted.divineSmiteSlotLevel : undefined;
          if (
            payload.origin !== 'action_bar' ||
            !pendingSmite ||
            pendingSmite.id !== smiteDecision ||
            (slot !== undefined && !pendingSmite.continuation.slotLevels.includes(slot))
          ) {
            throw new BusinessLogicError('That Divine Smite choice is unavailable.');
          }
          submitted = resumeSmite(pendingSmite.continuation, slot);
        } else if (pendingSmite && submitted.type === 'attack') {
          const response = { accepted: true, result: { smiteChoice }, engineRows: [] };
          if (dedupeId)
            await storeIntentResponse(params.encounterId, dedupeId, response, claimToken);
          return response;
        }
        // A player acting while a creature still holds the turn gets the creature run first.
        const npcTurnsBefore = await runNpcTurnsIfNpcHolds(
          params.encounterId,
          user.userId,
          submitted.actorId,
        );
        // The player's own words, when this turn started from typed input (#749). A blank string
        // is the same as none: an inline option that carries no text must not be read as one.
        const playerInput =
          typeof payload.playerInput === 'string' && payload.playerInput.trim().length > 0
            ? payload.playerInput
            : undefined;
        const missedSmite =
          pendingSmite && submitted.type === 'end_turn'
            ? await executeCombatIntent(
                params.encounterId,
                resumeSmite(pendingSmite.continuation),
                user.userId,
                'dm',
                payload.dmStartedAt,
                'action_bar',
              )
            : null;
        const result = await executeCombatIntent(
          params.encounterId,
          submitted,
          user.userId,
          payload.source === 'dm' ? 'dm' : 'player',
          payload.dmStartedAt,
          payload.origin,
          playerInput,
        );
        let moveRows: unknown[] = [];
        if (payload.intent.type === 'move' && payload.source !== 'dm') {
          const path = (result as { path?: unknown[] }).path;
          if (path && path.length > 1) {
            try {
              const { persistPlayerMove } =
                await import('../../../services/combat/player-move-line.js');
              moveRows = await persistPlayerMove({
                encounterId: params.encounterId,
                actorId: payload.intent.actorId,
                actionId: payload.intent.actionId,
                steps: path.length - 1,
                userId: user.userId,
              });
            } catch (error) {
              logger.warn({
                msg: 'PLAYER_MOVE_LINE_FAILED',
                encounterId: params.encounterId,
                error,
              });
            }
          }
        }
        // The turn never waits on a browser: whatever creatures now hold it act here (#2658).
        const npcTurnsAfter = await runNpcTurnsIfNpcHolds(params.encounterId, user.userId);
        const npcTurns =
          npcTurnsBefore && npcTurnsAfter
            ? {
                ...npcTurnsAfter,
                results: [...npcTurnsBefore.results, ...npcTurnsAfter.results],
                engineRows: [
                  ...(npcTurnsBefore.engineRows ?? []),
                  ...(npcTurnsAfter.engineRows ?? []),
                ],
              }
            : (npcTurnsAfter ?? npcTurnsBefore);
        logIntentAccepted(context, request, params, payload);
        const engineRows = [
          ...((missedSmite as { engineRows?: unknown[] } | null)?.engineRows ?? []),
          ...((result as { engineRows?: unknown[] }).engineRows ?? []),
          ...moveRows,
          ...(npcTurns?.engineRows ?? []),
        ];
        const response = {
          accepted: true,
          result:
            npcTurns || moveRows.length || missedSmite
              ? { ...(result as object), ...(npcTurns ? { npcTurns } : {}), engineRows }
              : result,
          engineRows,
        };
        // #51: fill the pending claim with the completed response, so a
        // retry with the same id replays it instead of re-executing.
        // Best-effort: a failed store never fails the turn.
        if (dedupeId) {
          await storeIntentResponse(params.encounterId, dedupeId, response, claimToken);
        }
        return response;
      } catch (cause) {
        if (
          cause instanceof SmiteChoiceRequired &&
          claimed &&
          dedupeId &&
          submitted.type === 'attack'
        ) {
          const response = {
            accepted: true,
            result: {
              smiteChoice: {
                id: dedupeId,
                slotLevels: cause.slotLevels,
                targetId: submitted.targetId,
              },
            },
            engineRows: [],
          };
          await storeIntentResponse(
            params.encounterId,
            dedupeId,
            {
              ...response,
              smiteContinuation: {
                userId: user.userId,
                intent: { ...submitted, actionId: submitted.actionId ?? randomUUID() },
                hit: cause.hit,
                slotLevels: cause.slotLevels,
              },
            },
            claimToken,
          );
          return response;
        }
        // A refused execution (4xx, pre-commit by construction) releases
        // the claim, so a retry with the same id can proceed at once
        // instead of 409ing until the takeover window. A 5xx or a
        // non-AppError throw leaves the row pending: the execution may
        // have partially committed, and a retry must wait for the
        // takeover window rather than re-execute at once. Only a row this
        // request claimed is released.
        if (claimed && dedupeId && cause instanceof AppError && cause.statusCode < 500) {
          await releaseIntentClaim(params.encounterId, dedupeId, claimToken);
        }
        return mapIntentError(set, await explainUnprepared(cause, params.encounterId), {
          requestId: requestIdOf(context, request),
          encounterId: params.encounterId,
          intentType: payload.intent.type,
          phase: payload.phase ?? 'commit',
          source: payload.source ?? 'player',
          origin: payload.origin ?? null,
        });
      }
    },
    { params: encounterIdParams, body: combatIntentEnvelopeSchema },
  )
  .get(
    '/sessions/:sessionId/active',
    async ({ request, params, set }) => {
      const { user, error } = await authenticateRequest(request);
      if (error || !user) {
        set.status = 401;
        return { error: error || 'Unauthorized' };
      }
      const access = await verifySessionOwnership(params.sessionId, user.userId);
      if (!access.success) {
        set.status = access.error!.status;
        return { error: access.error!.message };
      }
      const encounter = await CombatEncounterService.getActiveEncounter(
        params.sessionId,
        user.userId,
      );
      if (!encounter) {
        // A session without combat is the expected result for this read. Keep
        // optional combat polling out of the error path and its 404 noise.
        // #913: the open tab polls this route. A generate body that never
        // arrived is still offered here until the player confirms or it expires.
        const pending = await readPendingCombatEntry(params.sessionId, user.userId);
        // #2402: a page that was loaded again shows the DM's words beside the offer.
        const wordsId = await saveHeldWords(params.sessionId, user.userId, pending?.heldReply);
        return {
          combat: null,
          initiativeOrder: [],
          tacticalMap: null,
          ...(pending ? { combatEntryPending: pending.pending } : {}),
          ...(wordsId ? { combatEntryWordsId: wordsId } : {}),
        };
      }
      const state = await CombatEncounterService.getCombatState(encounter.id, user.userId);
      const combat = {
        ...state,
        participants: state.participants.map((participant) => {
          const live = participant as typeof participant & {
            status?: { currentHp?: number; isConscious?: boolean } | null;
            vitalState?: string;
          };
          const currentHp = live.status?.currentHp;
          return {
            ...participant,
            ...(participant.participantType !== 'player' &&
            typeof currentHp === 'number' &&
            Number.isFinite(currentHp) &&
            Number.isFinite(participant.maxHp) &&
            participant.maxHp > 0
              ? {
                  healthCondition: healthConditionForCombat(
                    currentHp,
                    participant.maxHp,
                    live.status?.isConscious,
                    live.vitalState === 'dead',
                  ),
                }
              : {}),
          };
        }),
      };
      const pendingSmite = await readPendingSmite(encounter.id, user.userId).catch(
        (error: unknown) => {
          logger.warn({
            msg: 'ACTIVE_COMBAT_SMITE_CHOICE_UNAVAILABLE',
            encounterId: encounter.id,
            error,
          });
          return null;
        },
      );
      return {
        combat,
        ...(pendingSmite
          ? {
              smiteChoice: {
                id: pendingSmite.id,
                slotLevels: pendingSmite.continuation.slotLevels,
                targetId: pendingSmite.continuation.intent.targetId,
              },
            }
          : {}),
        initiativeOrder: buildInitiativeOrder(combat),
        tacticalMap: await loadActiveTacticalMap(params.sessionId),
      };
    },
    { params: sessionIdParams },
  );
