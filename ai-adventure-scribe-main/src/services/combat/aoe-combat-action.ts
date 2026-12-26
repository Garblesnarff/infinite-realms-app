import {
  CombatIntentRefusedError,
  combatBoundaryFromResult,
  type CombatRefusalDetails,
  type StructuredCombatAction,
  type StructuredCombatActionExecution,
} from './combat-action-executor';
import { playerCombatSpellLabel, resolvePlayerCombatSpell } from './player-combat-spell';
import {
  hasSpellTargetSaveHost,
  isSpellAreaCardOpen,
  requestSpellTargetSave,
  type SpellAim,
  type SpellTargetSaveAnswer,
  type SpellTargetSaveSpec,
} from './spell-target-save-bridge';

import type { CombatActionOrigin } from './combat-action-origin';
import type { DMAoESpellAction } from '@/services/ai/dm-response-schema';

import { userDataApi } from '@/services/user-data-api';

/** The server answered with a preview the player must confirm on the map; nothing was cast. */
export const AOE_AWAITING_CONFIRMATION = 'AOE_AWAITING_CONFIRMATION';

/** The route's schema refused the body: the cast was never looked at by the engine. */
export const AOE_CAST_UNREADABLE = 'aoe_cast_unreadable';

export const isAoESpellAction = (action: unknown): action is DMAoESpellAction =>
  Boolean(
    action &&
    typeof action === 'object' &&
    (action as { action_type?: unknown }).action_type === 'cast_spell' &&
    'origin' in action &&
    !('target_ids' in action),
  );

/** The player said no on the area card. Nothing was spent. */
export class SpellAreaCancelledError extends Error {
  constructor() {
    super('The cast was cancelled. Nothing was spent.');
    this.name = 'SpellAreaCancelledError';
  }
}

type AoECastTarget = { entityId: string };
type AoEPreview = {
  actorId: string;
  geometry: { origin: SpellAim };
  /** Absent from a server older than #2271. */
  targets?: Array<{ id: string; name: string; isFoe: boolean }>;
};
type AoECastResponse = {
  delta?: { actorId?: string; targets?: AoECastTarget[] };
  result?: unknown;
  preview?: AoEPreview;
  error?: string;
  details?: CombatRefusalDetails;
  /** Present when the route's body schema refused the request (`Validation failed`). */
  issues?: Array<{ path?: string; message?: string }>;
};

/** The wire's `slotLevel` is a slot (1-9) or `null`: a cantrip spends none, whatever the DM wrote. */
export const slotLevelOf = (slotLevel: number | null | undefined): number | null =>
  typeof slotLevel === 'number' && slotLevel >= 1 ? slotLevel : null;

async function postAoECast(
  sessionId: string,
  action: DMAoESpellAction & { metamagic?: string },
  phase: 'propose' | 'resolve' | 'cancel',
  aim: SpellAim,
  origin: CombatActionOrigin | undefined,
  signal: AbortSignal | undefined,
): Promise<AoECastResponse> {
  // `actionOrigin` rides beside the payload type rather than in it: `AoECastPayload` lives in
  // `user-data-api.ts`, which an unrelated open PR is editing (AGENTS.md §5).
  const payload = {
    phase,
    actorId: action.actor_id,
    spellId: action.spell_id,
    origin: aim,
    direction: action.direction,
    slotLevel: slotLevelOf(action.slot_level),
    ...(action.metamagic ? { metamagic: action.metamagic } : {}),
    ...(origin ? { actionOrigin: origin } : {}),
  };
  const response = signal
    ? await userDataApi.resolveAoECast(sessionId, payload, signal)
    : await userDataApi.resolveAoECast(sessionId, payload);
  const answer = ((await response.json().catch(() => ({}))) ?? {}) as AoECastResponse;
  if (response.ok) return answer;
  if (answer.issues?.length) {
    // The body schema refused the request, so the cast never reached the engine. The fields
    // ride in `detail` for the log; the player is told the cast was not read, not "Validation
    // failed".
    throw new CombatIntentRefusedError(
      'the game could not read that cast — cast it again and name your target',
      response.status,
      {
        reason: AOE_CAST_UNREADABLE,
        detail: answer.issues.map((issue) => issue.path || 'body').join(', '),
      },
    );
  }
  throw new CombatIntentRefusedError(
    answer.error || `AoE cast refused (${response.status})`,
    response.status,
    answer.details,
  );
}

/** The card that names who stands in the area, before anything is spent. */
function areaCardOf(
  action: DMAoESpellAction,
  preview: AoEPreview,
  targets: NonNullable<AoEPreview['targets']>,
): SpellTargetSaveSpec {
  const spell = resolvePlayerCombatSpell(action.spell_id, action.spell_id);
  return {
    actorLabel: 'You',
    targetLabel: targets.map(({ name }) => name).join(', '),
    spellName: playerCombatSpellLabel(action.spell_id, action.spell_id),
    ...(spell && !spell.saveAbility ? {} : { saveAbility: spell?.saveAbility ?? 'DEX' }),
    area: {
      origin: preview.geometry.origin,
      foes: targets.filter(({ isFoe }) => isFoe).map(({ name }) => name),
      others: targets
        .filter(({ isFoe }) => !isFoe)
        .map(({ id, name }) => (id === preview.actorId ? 'you' : name)),
    },
  };
}

/**
 * An area spell, cast through the one route that knows the board (#2304).
 *
 * The DM names an origin rather than targets, so the tactical engine picks the targets and then
 * hands them to the same spell resolution a targeted cast uses. What comes back is shaped like
 * any other execution, plus the targeted action the engine actually resolved — so the caller
 * prints the same engine line, ends the same turn, and narrates the same result. A refusal is a
 * `CombatIntentRefusedError`, never a logged-and-forgotten warning: that warning is how a
 * Burning Hands produced no engine line, spent no slot, and left the DM to invent the turn.
 */
export async function executeAoECombatAction(
  sessionId: string,
  action: DMAoESpellAction & { metamagic?: string },
  /** Who produced the action; the server refuses a player action no player input made (#2305). */
  origin?: CombatActionOrigin,
  signal?: AbortSignal,
  /** How the player is asked about the area; a cast from the sheet keeps its dock in step. */
  ask: (spec: SpellTargetSaveSpec) => Promise<SpellTargetSaveAnswer> = requestSpellTargetSave,
): Promise<{ execution: StructuredCombatActionExecution; resolvedAction: StructuredCombatAction }> {
  const post = (phase: 'propose' | 'resolve', aim: SpellAim) =>
    postAoECast(sessionId, action, phase, aim, origin, signal);
  let aim: SpellAim = action.origin;
  let answer = await post('propose', aim);
  while (!answer.delta) {
    const { preview } = answer;
    if (!preview?.targets || !hasSpellTargetSaveHost()) {
      // Nobody can show the card: the area waits for the map's "Confirm spell area".
      throw new CombatIntentRefusedError(
        'the spell area is placed on the tactical map — confirm it there to cast the spell',
        409,
        { reason: AOE_AWAITING_CONFIRMATION },
      );
    }
    const choice = await ask(areaCardOf(action, preview, preview.targets));
    if (choice === 'cancel' || signal?.aborted) {
      // A second cast that took this card's place has its own area on the board by now.
      if (!isSpellAreaCardOpen()) {
        window.dispatchEvent(
          new CustomEvent('tactical-map-delta', { detail: { type: 'aoe_cancelled' } }),
        );
        // The other tabs. Nothing was spent, so a failure here changes nothing for the player.
        void postAoECast(sessionId, action, 'cancel', aim, origin, undefined).catch(
          () => undefined,
        );
      }
      throw new SpellAreaCancelledError();
    }
    if (choice === 'continue') {
      answer = await post('resolve', aim);
      if (!answer.delta) throw new CombatIntentRefusedError('the cast got no result', 502);
    } else {
      aim = choice.aim;
      answer = await post('propose', aim);
    }
  }
  const resolvedAction: StructuredCombatAction = {
    actor_id: answer.delta.actorId || action.actor_id,
    action_type: 'cast_spell',
    target_ids: (answer.delta.targets ?? []).map((target) => target.entityId),
    weapon_id: null,
    spell_id: action.spell_id,
    slot_level: slotLevelOf(action.slot_level),
    movement_feet: 0,
    ...(action.metamagic ? { metamagic: action.metamagic } : {}),
  };
  const result = answer.result;
  // The row of a killing cast. The socket can be down, so it is taken from the answer too (#2234).
  const engineRows = (result as { engineRows?: unknown[] } | undefined)?.engineRows;
  if (engineRows?.length && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('session-engine-rows', { detail: engineRows }));
  }
  const boundary = combatBoundaryFromResult(result);
  const outcomes = (
    (result as { results?: Array<Record<string, unknown>> } | undefined)?.results ?? []
  ).map((outcome, index) => ({
    participantId: resolvedAction.target_ids[index] ?? resolvedAction.target_ids[0],
    newHp: outcome.targetNewHp as number | undefined,
    hit: outcome.hit as boolean | undefined,
    finalDamage: outcome.finalDamage as number | undefined,
    isCritical: outcome.isCritical as boolean | undefined,
  }));
  return { execution: { outcomes, result, boundary }, resolvedAction };
}
