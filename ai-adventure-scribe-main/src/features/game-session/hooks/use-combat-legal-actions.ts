import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { v4 as uuidv4 } from 'uuid';

import { createThrottledTrigger } from './legal-actions-refresh-throttle';
import { LEGAL_ACTION_TYPES } from '../../../../shared/combat-legal-action-types';
import { chooseSpellSlotLevel } from '../../../../shared/spell-slot-choice';

import type { PendingSmiteChoice } from '@/types/combat';
import type { ChatMessage } from '@/types/game';

import { useCombat } from '@/contexts/CombatContext';
import { useInspirationArmed } from '@/features/game-session/contexts/inspiration-armed-context';
import { fetchWithAuth, SessionExpiredError } from '@/infrastructure/api/rest-client';
import logger from '@/lib/logger';
import { equipCharacterItem } from '@/services/character-equipment-api';
import { executeAoECombatAction as sendAoECombatAction } from '@/services/combat/aoe-combat-action';
import {
  beginBarAction,
  clearBarRefusal,
  endBarAction,
  readBarRefusal,
  showBarRefusal,
  subscribeBarRefusal,
} from '@/services/combat/bar-refusal-store';
import {
  barRefusalText,
  CONNECTION_LOST,
  FIGHT_OVER,
  plainRefusal,
} from '@/services/combat/bar-refusal-text';
import {
  combatBoundaryFromResult,
  endedReasonFromResult,
  endingHasOwnScreen,
  isEngineRowReplay,
  resultCarriesPersistedPlayerRow,
} from '@/services/combat/combat-action-boundary';
import {
  CombatIntentRefusedError,
  executeAuthoritativeCombatIntent as sendCombatIntent,
  executeStructuredCombatActionWithBoundary as sendStructuredCombatAction,
  type ClientCombatIntent,
  type StructuredCombatAction,
} from '@/services/combat/combat-action-executor';
import { runCombatCheck as sendCombatCheck } from '@/services/combat/combat-check-client';
import {
  engineRosterOf,
  formatCombatActionParts,
  formatCombatEndLine,
  formatDeathSaveParts,
  formatWakeParts,
} from '@/services/combat/combat-outcome-transcript';
import { endTurnUnlessAlreadyMoved as sendEndTurn } from '@/services/combat/end-turn-already-moved';
import { clearEngineLinesPreview } from '@/services/combat/engine-lines-preview';
import { askPlayerForAttackDie } from '@/services/combat/player-attack-roll';
import { actorHasUsableBonusAction } from '@/services/combat/player-bonus-action-remaining';
import {
  castsWithBonusAction,
  resolvePlayerCombatSpell,
} from '@/services/combat/player-combat-spell';
import {
  actorMovementRemaining,
  participantBoardCell,
} from '@/services/combat/player-movement-remaining';
import { askPlayerForSpellCast } from '@/services/combat/player-spell-cast';
import {
  publishEngineRollOutcome,
  publishEngineRollRefusal,
} from '@/services/combat/roll-outcome-display';
import { getSpellById } from '@/utils/spell-lookup';

/**
 * #1670: the engine's pool number goes to the in-game sheet panel at once. The refresh that
 * follows an intent reads the same number back, but the panel should not wait on that read
 * (#1085: the panel showed the old pool until a reload).
 */
function publishEnginePoolUses(
  feature: 'lay_on_hands' | 'second_wind' | 'action_surge' | 'rage',
  result: unknown,
): void {
  const engine = (result ?? {}) as {
    poolRemaining?: unknown;
    poolMax?: unknown;
    usesRemaining?: unknown;
  };
  const currentUses = feature === 'lay_on_hands' ? engine.poolRemaining : engine.usesRemaining;
  if (typeof currentUses !== 'number') return;
  const maxUses =
    feature === 'lay_on_hands' && typeof engine.poolMax === 'number' ? engine.poolMax : undefined;
  window.dispatchEvent(
    new CustomEvent('character-pool-updated', {
      detail: { feature, currentUses, ...(maxUses !== undefined ? { maxUses } : {}) },
    }),
  );
}

export function fleeProvokerOf(label: string): string | null {
  return label.match(/\((.+?) attacks\)/)?.[1] ?? null;
}

export type LegalAction = {
  /** `divine_smite` (#1362) is a melee attack chip that declares the slot, sent as an attack. */
  /** `inspiration` (#1414) arms advantage on the next roll; it spends nothing itself. */
  /** `off_hand_attack` (#1639) is a melee attack chip, a bonus action, that declares the off-hand swing. */
  type:
    | ClientCombatIntent['type']
    | 'divine_smite'
    | 'inspiration'
    | 'metamagic'
    | 'off_hand_attack'
    | 'reckless_attack';
  /** #1635: a `cunning_action` chip's mode: the bonus action pays for this Dash, Disengage or Hide. */
  mode?: 'dash' | 'disengage' | 'hide';
  /** #1233: a `metamagic` option: the Metamagic id the chip arms for the next cast. */
  option?: string;
  /** #1233: the casting time the option changes ('bonus action' for Quickened). */
  castingTime?: string;
  label: string;
  weaponId?: string;
  spellId?: string;
  /** #1147: the inventory item a Use chip spends. */
  itemId?: string;
  /** #1554: a Lay on Hands chip: the target participant, the engine's heal amount or a cure. */
  targetId?: string;
  amount?: number;
  /** #1670: the most points the More stepper may pick: the engine's cap (missing HP, or the pool). */
  maxAmount?: number;
  cure?: 'disease' | 'poison';
  /**
   * #1206: the slot a leveled spell chip spends: the lowest remaining slot at or above the
   * spell's level. Absent when the engine has no slot ledger for the character. For a
   * `divine_smite` chip, the slot the Smite spends if the attack hits (#1362).
   */
  slotLevel?: number;
  /** #2373: how many slots of `slotLevel` are left before this cast. */
  slotsLeft?: number;
  /** #1362: the Divine Smite dice for a `divine_smite` chip at its slot level (2d8 at 1st). */
  smiteDice?: number;
  /** #1233: a `flexible_casting` option: convert a slot, or create one. Engine display data. */
  direction?: 'convert' | 'create';
  /** #1233: sorcery points a `convert` option gains (the slot's level). */
  pointsGained?: number;
  /**
   * #1233: sorcery points a `create` option costs (the 2014 table), or a `metamagic` option's cost
   * (null for Twinned, which costs the spell's level).
   */
  pointsCost?: number | null;
  targetIds?: string[];
  /** #2271: a healing spell for a group: one cast on every party member listed. */
  groupTargetIds?: string[];
  x?: number;
  y?: number;
  /** #1059: an 'Equip and attack' choice — equip the weapon before declaring the attack. */
  equipFirst?: boolean;
  /**
   * A sheet spell `getLegalCombatActions` will not resolve (#1171). The Cast menu shows it
   * greyed. `runAction` does not send it.
   */
  narrated?: boolean;
  /** #2271: why the chat refuses a greyed spell too. */
  refusal?: string;
  /** #1635: a `check` chip's kind. */
  checkKind?: 'grapple' | 'shove' | 'hide';
  /** #1635: which way a shove lands, carried by a shove chip. */
  shoveOutcome?: 'prone' | 'push';
  /** #1635: display modifier for the check roll popup. */
  checkModifier?: number;
};

type EngineNotice = {
  text: string;
  cards: ReturnType<typeof formatCombatActionParts>[number]['card'][];
  /** True when the notice carries the combat end line: it is this fight's terminal message (#976). */
  combatEnded?: boolean;
};

async function sendEngineNotice(
  onSendMessage: ((message: ChatMessage) => Promise<void>) | undefined,
  notice: EngineNotice,
): Promise<void> {
  if (!onSendMessage || !notice.text) return;
  const message: ChatMessage = {
    // A stable id from creation (#976 self-review): the deferred summary's
    // baseline keys messages by id, and a notice keyed by `timestamp|text`
    // until hydration re-keys it to the saved uuid — a previous fight's notice
    // could then fall outside the next fight's baseline and release its
    // summary early. The queue preserves a supplied id end-to-end. uuidv4,
    // not crypto.randomUUID: the latter is undefined on non-secure origins.
    id: uuidv4(),
    text: notice.text,
    sender: 'system',
    timestamp: new Date().toISOString(),
    persist: true,
    context: {
      intent: 'combat_pending_intent',
      ...(notice.cards.length ? { engineCards: notice.cards } : {}),
      ...(notice.combatEnded ? { combatEnded: true } : {}),
    },
  };
  try {
    await onSendMessage(message);
  } catch {
    // The action already resolved authoritatively; a persistence failure must not turn it into a
    // retryable combat action or leave the action bar stuck in its pending state.
  }
}

/**
 * #2133: any call an action makes can end the fight: the blow, the flee, or a creature's turn after
 * it. Wraps the calls, notes the first ending, and announces it once with the engine's end line.
 */
function createFightEndWatch(onFightEnded: ((endLine: string) => void) | undefined): {
  watch: <R>(call: Promise<R>) => Promise<R>;
  announce: () => void;
} {
  let reason: string | null = null;
  return {
    watch: async (call) => {
      const value = await call;
      // The executors wrap the server's result: `{ result }`, or `{ execution: { result } }`.
      type Execution = { result?: unknown; boundary?: unknown };
      const wrapped = value as (Execution & { execution?: Execution }) | undefined;
      const results = [value, wrapped?.result, wrapped?.execution?.result];
      // Something else had ended the fight, so the engine did nothing with this action (#2396).
      // An executor names that end in `boundary` and leaves the result out.
      const ends = [
        wrapped?.boundary,
        wrapped?.execution?.boundary,
        ...results.map(combatBoundaryFromResult),
      ];
      if (ends.includes('encounter_already_concluded'))
        throw new CombatIntentRefusedError(FIGHT_OVER, 409, { reason: 'encounter_ended' });
      reason ??=
        endedReasonFromResult(results[0]) ??
        endedReasonFromResult(results[1]) ??
        endedReasonFromResult(results[2]);
      return value;
    },
    announce: () => {
      if (!reason || endingHasOwnScreen(reason)) return;
      const endLine = formatCombatEndLine(reason);
      reason = null;
      if (endLine) onFightEnded?.(endLine);
    },
  };
}

/** The die of a hit that waits for the Smite answer. The bar that asks is not the one that rolled (#2261). */
const smiteRollIds = new Map<string, string>();

/** The window in which map changes share one weapon-list read (#1797). */
const BOARD_REFRESH_WINDOW_MS = 150;

export function useCombatLegalActions(input: {
  enabled: boolean;
  onSendMessage?: (message: ChatMessage) => Promise<void>;
  onSendText: (text: string) => Promise<void>;
  /** #2133: an action here ended the fight. Gets the engine's end line, once. */
  onFightEnded?: (endLine: string) => void;
  /** #2178: the DM still tells an earlier turn, and its reply takes over the lines on screen. */
  turnInFlight?: boolean;
}): {
  actorId?: string;
  actions: LegalAction[];
  isPlayerTurn: boolean;
  isRefreshing: boolean;
  error: string | null;
  /** #1143: the last legal-action fetch failed (network or non-2xx); `retryLoad` asks again. */
  loadFailed: boolean;
  /** The session ended while loading actions; do not show a generic retry. */
  sessionEnded: boolean;
  retryLoad: () => Promise<void>;
  runAction: (action: LegalAction, options?: { exitConfirmed?: boolean }) => Promise<void>;
  /** #1233: the Metamagic option armed for the next spell cast, if any. */
  armedMetamagic: string | null;
  smiteChoice?: PendingSmiteChoice;
  chooseSmite: (slotLevel?: number) => Promise<void>;
} {
  const { state: combatState, refreshCombatState } = useCombat();
  const showCombatMenu = input.enabled;
  // #1233: the Metamagic option armed for the next spell cast. Armed locally (like Inspiration);
  // the cast carries it and the server spends the points then.
  const [armedMetamagic, setArmedMetamagic] = useState<string | null>(null);
  const encounter = combatState.activeEncounter;
  const encounterId = encounter?.id;
  // Outside this hook, because the bar leaves the page while the player rolls (#2396).
  const refusal = useSyncExternalStore(subscribeBarRefusal, readBarRefusal);
  const turn = `${encounter?.currentRound}:${encounter?.currentTurnParticipantId}`;
  const isHeroTurn =
    encounter?.participants.find((one) => one.id === encounter.currentTurnParticipantId)
      ?.participantType === 'player';
  // The words of one turn do not stand in the hero's next turn. They stay while a foe acts.
  const isOfThisTurn = refusal?.turn === turn || !isHeroTurn;
  const error =
    refusal && refusal.encounterId === encounterId && isOfThisTurn ? refusal.text : null;
  const setError = useCallback(
    (text: string | null) =>
      text && encounterId ? showBarRefusal(encounterId, turn, text) : clearBarRefusal(),
    [encounterId, turn],
  );
  const { onSendMessage } = input;
  /** A press that the game refused, or that failed, always leaves words (#2396). */
  const showFailure = useCallback(
    async (failure: unknown) => {
      const text = barRefusalText(failure);
      if (text !== FIGHT_OVER) {
        setError(text);
        return;
      }
      // The bar goes with the fight, so these words stand in the story. They are saved: a row that is
      // not saved leaves the page with the next read of the story.
      await sendEngineNotice(onSendMessage, { text, cards: [] });
      await refreshCombatState();
    },
    [setError, refreshCombatState, onSendMessage],
  );
  const [localSmite, setLocalSmite] = useState<{
    encounterId: string;
    choice: NonNullable<typeof encounter>['smiteChoice'];
  }>();
  const smiteChoice =
    localSmite?.encounterId === encounter?.id ? localSmite?.choice : encounter?.smiteChoice;
  const roster = useMemo(() => engineRosterOf(encounter?.participants), [encounter?.participants]);
  // #1732: whether the current actor has spent its Action or bonus action (see refreshLegalActions).
  const currentActor = encounter?.participants.find(
    (participant) => participant.id === encounter?.currentTurnParticipantId,
  );
  const actorActionSpent = currentActor?.actionTaken === true;
  const actorBonusSpent = currentActor?.bonusActionTaken === true;
  const [legalState, setLegalState] = useState<{ actorId?: string; actions: LegalAction[] }>({
    actions: [],
  });
  // Explicit loading signal for the action-options menu (#118): true from the
  // moment a combat action is dispatched (or a legal-action re-fetch starts)
  // until that re-fetch settles, so ActionOptions retains disabled old options
  // only during an actual refresh and clears a settled empty menu immediately.
  const [isRefreshingLegalActions, setIsRefreshingLegalActions] = useState(false);
  const refreshSequence = useRef(0);
  /** The cast that is on its way. A second click on the same chip sends the same id (#2271). */
  const castInFlight = useRef<{ chip: string; id: string } | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [sessionEnded, setSessionEnded] = useState(false);
  // #1414 round 4 (CI fix): the armed-advantage state the Inspiration chip and the
  // coin share. Read it straight from the armed context — this hook never spends
  // (round 2, B2), so it must not pull in useInspirationSpend, which reads the
  // character context and broke renders whose CharacterContext mock lacks that
  // export (use-ai-response.combat-options.test.tsx: 17/17 in CI).
  const { armed, arm, disarm } = useInspirationArmed();

  const refreshLegalActions = useCallback(async () => {
    const sequence = ++refreshSequence.current;
    if (!showCombatMenu || !encounter?.id) {
      setIsRefreshingLegalActions(false);
      return;
    }
    setIsRefreshingLegalActions(true);
    try {
      const response = await fetchWithAuth(
        `/v1/combat/${encodeURIComponent(encounter.id)}/legal-actions`,
        { retryBudgetMs: 0 },
      );
      if (sequence !== refreshSequence.current) return;
      if (!response.ok) {
        setLoadFailed(true);
        setLegalState((previous) => ({ actorId: previous.actorId, actions: [] }));
        return;
      }
      const payload = (await response.json()) as { actorId?: string; actions?: LegalAction[] };
      if (sequence !== refreshSequence.current) return;
      setLoadFailed(false);
      setSessionEnded(false);
      // A dying player's only legal action is the death save, and the dying panel owns it: a
      // chip here would send the label as a typed action to a character who cannot act.
      setLegalState({
        actorId: payload.actorId,
        actions: (payload.actions ?? []).filter(
          (action) =>
            action.type !== 'death_save' &&
            action.type !== 'divine_smite' &&
            // #2261: a fight has no disease, so this cure would take 5 points for nothing.
            action.cure !== 'disease',
        ),
      });
    } catch (loadError) {
      if (sequence !== refreshSequence.current) return;
      if (loadError instanceof SessionExpiredError) {
        setSessionEnded(true);
        setLoadFailed(false);
        setLegalState((previous) => ({ actorId: previous.actorId, actions: [] }));
        return;
      }
      // #1143: a failed fetch used to leave the bar silently empty. Say so and offer a retry;
      // the chat box stays open either way.
      logger.warn('[CombatLegalActions] legal-action fetch failed', loadError);
      setLoadFailed(true);
      setLegalState((previous) => ({ actorId: previous.actorId, actions: [] }));
    } finally {
      if (sequence === refreshSequence.current) setIsRefreshingLegalActions(false);
    }
    // #1732: a check (Shove, typed Search) spends the actor's Action or bonus action on the
    // server. The list must be read again then, or Attack stays on it after the Action is gone.
  }, [
    showCombatMenu,
    encounter?.id,
    encounter?.currentTurnParticipantId,
    encounter?.currentRound,
    actorActionSpent,
    actorBonusSpent,
  ]);

  useEffect(() => {
    void refreshLegalActions();
  }, [refreshLegalActions]);

  // #1797: a burst of map changes (a foe turn's moves) re-reads the list once, not once per change.
  const refreshRef = useRef(refreshLegalActions);
  refreshRef.current = refreshLegalActions;
  useEffect(() => {
    if (!showCombatMenu || !encounter?.id) return;
    const throttle = createThrottledTrigger(
      () => void refreshRef.current(),
      BOARD_REFRESH_WINDOW_MS,
    );
    const onBoardChange = (event: Event): void => {
      const delta = (event as CustomEvent<{ type?: string }>).detail;
      // #1797: every map change re-reads the list, so the attack arrow never holds one from before
      // a move, a new round, or a placed or removed token.
      if (
        delta?.type === 'entity_moved' ||
        delta?.type === 'movement_updated' ||
        delta?.type === 'cell_updated' ||
        delta?.type === 'map_created' ||
        delta?.type === 'entity_placed' ||
        delta?.type === 'entity_removed'
      ) {
        throttle.trigger();
      }
    };
    window.addEventListener('tactical-map-delta', onBoardChange);
    return () => {
      window.removeEventListener('tactical-map-delta', onBoardChange);
      throttle.cancel();
    };
  }, [showCombatMenu, encounter?.id]);

  const isPlayerTurn =
    legalState.actorId === encounter?.currentTurnParticipantId &&
    !!encounter?.participants.some(
      (participant) =>
        participant.id === legalState.actorId && participant.participantType === 'player',
    );

  const runAction = useCallback(
    async (action: LegalAction, options?: { exitConfirmed?: boolean }) => {
      if (!encounter?.id) return;
      const actorId = legalState.actorId || encounter.currentTurnParticipantId;
      if (
        !action ||
        !actorId ||
        !encounter.participants.some(
          (participant) => participant.id === actorId && participant.participantType === 'player',
        )
      )
        return;
      // A greyed Cast row is a description, not an intent (#1171).
      if (action.narrated) return;
      // An old tab can retain a newer engine-only action after the server adds it. Never turn
      // that opaque label into chat text: reloading is the only safe way to obtain its handler.
      if (!LEGAL_ACTION_TYPES.includes(action.type as (typeof LEGAL_ACTION_TYPES)[number])) {
        setError('Reload to use this');
        return;
      }
      setError(null);
      // #144: a button is the player's next move too.
      if (!input.turnInFlight) clearEngineLinesPreview();
      // The refresh cycle starts with the dispatch: every path below re-fetches
      // legal actions in the finally, and the combat-state update in between can
      // commit while the fetch has not started yet (#118).
      setIsRefreshingLegalActions(true);
      const fightEnd = createFightEndWatch(input.onFightEnded);
      const executeAuthoritativeCombatIntent: typeof sendCombatIntent = (...args) =>
        fightEnd.watch(sendCombatIntent(...args));
      const executeStructuredCombatActionWithBoundary: typeof sendStructuredCombatAction = (
        ...args
      ) => fightEnd.watch(sendStructuredCombatAction(...args));
      const executeAoECombatAction: typeof sendAoECombatAction = (...args) =>
        fightEnd.watch(sendAoECombatAction(...args));
      const endTurnUnlessAlreadyMoved: typeof sendEndTurn = (...args) =>
        fightEnd.watch(sendEndTurn(...args));
      const runCombatCheck: typeof sendCombatCheck = (...args) =>
        fightEnd.watch(sendCombatCheck(...args));
      beginBarAction();
      try {
        if (action.type === 'metamagic') {
          // #1233: arm (or disarm) a known option. No intent: the next spell cast carries it.
          if (!action.option) {
            setError('That option could not be used. Nothing was spent.');
            return;
          }
          setArmedMetamagic((current) =>
            current === action.option ? null : (action.option ?? null),
          );
        } else if (action.type === 'inspiration') {
          // #1414: the chip arms advantage on the next roll; it spends nothing. The roll
          // that consumes the advantage pays server-side, so arming and disarming are free
          // and the coin shows the same state. No engine notice: the armed coin is the feedback.
          if (armed) disarm();
          else arm();
        } else if (action.type === 'end_turn') {
          // The server writes the boundary's row (death saves, a stable hero waking, the
          // ending) and runs the creatures that follow before it answers (#2658).
          await endTurnUnlessAlreadyMoved(encounter.id, {
            type: 'end_turn',
            actorId,
            actionId: crypto.randomUUID(),
          });
          setLocalSmite(undefined);
          await refreshCombatState();
        } else if (
          action.type === 'move' &&
          typeof action.x === 'number' &&
          typeof action.y === 'number'
        ) {
          const result = await executeAuthoritativeCombatIntent(
            encounter.id,
            { type: 'move', actorId, x: action.x, y: action.y },
            'dm',
            Date.now(),
            'typed',
          );
          const parts = [
            ...formatCombatActionParts({ actor_id: actorId, action_type: 'move' }, result, roster),
            ...formatWakeParts(result),
          ];
          await sendEngineNotice(input.onSendMessage, {
            text: parts.map((part) => part.line).join('\n\n'),
            cards: parts.map((part) => part.card),
          });
          await refreshCombatState();
        } else if (action.type === 'flee' || action.type === 'yield') {
          // #2580: the way out of a fight the end guard holds open. The one-line confirm names
          // the attacker the engine put in the legal-action label, and is asked only when one is
          // in reach — so a flee into empty space is never dressed up as dangerous, and a real
          // opportunity attack is never sprung on a player who was not warned first.
          const provoked = fleeProvokerOf(action.label);
          if (
            action.type === 'flee' &&
            provoked &&
            !options?.exitConfirmed &&
            !window.confirm(`Flee? ${provoked} gets one attack as you turn.`)
          )
            return;
          const result = await executeAuthoritativeCombatIntent(
            encounter.id,
            { type: action.type, actorId },
            'dm',
            Date.now(),
            'action_bar',
          );
          const parts = [
            ...formatCombatActionParts(
              { actor_id: actorId, action_type: action.type },
              result,
              roster,
            ),
            ...formatWakeParts(result),
          ];
          // #262: a yield that ends the fight must carry the engine end line with its
          // reason — the same line the attack/spell branches append when the boundary
          // reports combat_ended. Without it the yield dead-ends at "X yielded.".
          const endLine =
            combatBoundaryFromResult(result) === 'combat_ended'
              ? formatCombatEndLine((result as { endedReason?: string | null } | null)?.endedReason)
              : null;
          // #1169: the server already persisted the exit row.
          if (!resultCarriesPersistedPlayerRow(result)) {
            await sendEngineNotice(input.onSendMessage, {
              text: [...parts.map((part) => part.line), ...(endLine ? [endLine] : [])].join('\n\n'),
              cards: parts.map((part) => part.card),
              combatEnded: endLine != null,
            });
          }
          // No `end_turn` after it: the exit has already taken the player out of the turn order,
          // and a turn boundary for a participant who no longer has one is a second refusal.
          await refreshCombatState();
        } else if (action.type === 'dodge') {
          // #262: Dodge ends the turn. The DM pipeline crosses the turn boundary
          // after every executed action; the inline option has to do the same or
          // the turn stays open on a spent action. Disadvantage on attacks against
          // the dodger is applied by the engine until their next turn.
          const result = await executeAuthoritativeCombatIntent(
            encounter.id,
            { type: 'dodge', actorId },
            'dm',
            Date.now(),
            'typed',
          );
          const parts = [
            ...formatCombatActionParts({ actor_id: actorId, action_type: 'dodge' }, result, roster),
            ...formatWakeParts(result),
          ];
          await sendEngineNotice(input.onSendMessage, {
            text: parts.map((part) => part.line).join('\n\n'),
            cards: parts.map((part) => part.card),
          });
          if (!(result as { combatEnded?: boolean } | null)?.combatEnded) {
            await executeAuthoritativeCombatIntent(encounter.id, {
              type: 'end_turn',
              actorId,
              actionId: crypto.randomUUID(),
            });
          }
          await refreshCombatState();
        } else if (action.type === 'cunning_action' && action.mode) {
          // #1635: Cunning Action, a bonus action. The server spends it and runs the Dash, Disengage
          // or Hide; the turn stays open, as it does for Dash.
          const result = await executeAuthoritativeCombatIntent(
            encounter.id,
            { type: 'cunning_action', actorId, mode: action.mode },
            'dm',
            Date.now(),
            'typed',
          );
          // #2373: a Hide is a check, and its result is the server's one line, as for the Hide action.
          const { engineLine } = (result ?? {}) as { engineLine?: string };
          const parts = [
            ...(engineLine
              ? []
              : formatCombatActionParts(
                  { actor_id: actorId, action_type: action.mode },
                  result,
                  roster,
                )),
            ...formatWakeParts(result),
          ];
          await sendEngineNotice(input.onSendMessage, {
            text: [...(engineLine ? [engineLine] : []), ...parts.map((part) => part.line)].join(
              '\n\n',
            ),
            cards: parts.map((part) => part.card),
          });
          await refreshCombatState();
        } else if (action.type === 'check' && action.checkKind) {
          // #1635: Grapple, Shove and Hide chips send the same intent the typed check sends.
          const target = action.targetId
            ? encounter.participants.find((p) => p.id === action.targetId)
            : undefined;
          const actor = encounter.participants.find((p) => p.id === actorId);
          const outcome = await runCombatCheck(
            {
              kind: action.checkKind,
              ...(action.targetId ? { targetId: action.targetId } : {}),
              ...(target?.name ? { targetLabel: target.name } : {}),
            },
            {
              encounterId: encounter.id,
              actorId,
              actorLabel: actor?.name ?? 'You',
              checkModifier: action.checkModifier ?? 0,
              ...(action.checkKind === 'shove' && action.shoveOutcome
                ? { shoveOutcome: action.shoveOutcome }
                : {}),
              origin: 'action_bar',
            },
          );
          if (outcome.reason === 'refused') {
            setError(plainRefusal(outcome.message));
          } else if (outcome.result) {
            const result = outcome.result as { engineLine?: string };
            const engineLine = typeof result.engineLine === 'string' ? result.engineLine : '';
            if (engineLine) {
              const parts = [...formatWakeParts(result)];
              await sendEngineNotice(input.onSendMessage, {
                text: [engineLine, ...parts.map((part) => part.line)].join('\n\n'),
                cards: parts.map((part) => part.card),
              });
            }
          }
          await refreshCombatState();
        } else if (action.type === 'dash' || action.type === 'disengage') {
          const result = await executeAuthoritativeCombatIntent(
            encounter.id,
            { type: action.type, actorId },
            'dm',
            Date.now(),
            'typed',
          );
          const parts = [
            ...formatCombatActionParts(
              { actor_id: actorId, action_type: action.type },
              result,
              roster,
            ),
            ...formatWakeParts(result),
          ];
          await sendEngineNotice(input.onSendMessage, {
            text: parts.map((part) => part.line).join('\n\n'),
            cards: parts.map((part) => part.card),
          });
          await refreshCombatState();
        } else if (
          action.type === 'second_wind' ||
          action.type === 'action_surge' ||
          action.type === 'divine_sense' ||
          action.type === 'rage'
        ) {
          // #975: the Fighter features, like Dash — the engine spends the tracked
          // use and applies the effect, the notice prints the engine line, and the
          // turn stays open (Second Wind costs only the bonus action; Action Surge
          // exists to take another action this turn). No `end_turn` after either.
          const result = await executeAuthoritativeCombatIntent(
            encounter.id,
            { type: action.type, actorId },
            action.type === 'divine_sense' ? 'player' : 'dm',
            Date.now(),
            action.type === 'divine_sense' ? 'action_bar' : 'typed',
          );
          if (
            action.type === 'second_wind' ||
            action.type === 'action_surge' ||
            action.type === 'rage'
          ) {
            publishEnginePoolUses(action.type, result);
          }
          window.dispatchEvent(new CustomEvent('character-state-updated'));
          const parts = [
            ...formatCombatActionParts(
              { actor_id: actorId, action_type: action.type },
              result,
              roster,
            ),
            ...formatWakeParts(result),
          ];
          await sendEngineNotice(input.onSendMessage, {
            text: parts.map((part) => part.line).join('\n\n'),
            cards: parts.map((part) => part.card),
          });
          await refreshCombatState();
        } else if (action.type === 'flexible_casting') {
          // #1233: Flexible Casting, a bonus action. The engine spends the slot or the points
          // and prints its line; the turn stays open (the bonus action is the only cost).
          if (!action.direction || typeof action.slotLevel !== 'number') {
            setError('That option could not be used. Nothing was spent.');
            return;
          }
          const result = await executeAuthoritativeCombatIntent(
            encounter.id,
            {
              type: 'flexible_casting',
              actorId,
              direction: action.direction,
              slotLevel: action.slotLevel,
            },
            'player',
            Date.now(),
            'action_bar',
          );
          window.dispatchEvent(new CustomEvent('character-state-updated'));
          const parts = [
            ...formatCombatActionParts(
              { actor_id: actorId, action_type: action.type },
              result,
              roster,
            ),
            ...formatWakeParts(result),
          ];
          await sendEngineNotice(input.onSendMessage, {
            text: parts.map((part) => part.line).join('\n\n'),
            cards: parts.map((part) => part.card),
          });
          await refreshCombatState();
        } else if (action.type === 'lay_on_hands') {
          // #1554: Lay on Hands is an Action. The chip carries the engine's amount (or the cure) and
          // its target; the engine draws the pool, prints its line, and the turn settles like an
          // attack, because the Action is spent.
          if (!action.targetId || (action.amount === undefined && !action.cure)) {
            setError('That option could not be used. Nothing was spent.');
            return;
          }
          const result = await executeAuthoritativeCombatIntent(
            encounter.id,
            {
              type: 'lay_on_hands',
              actorId,
              targetId: action.targetId,
              ...(action.cure ? { cure: action.cure } : { amount: action.amount }),
            },
            'player',
            Date.now(),
            'action_bar',
          );
          publishEnginePoolUses('lay_on_hands', result);
          window.dispatchEvent(new CustomEvent('character-state-updated'));
          const parts = [
            ...formatCombatActionParts(
              { actor_id: actorId, action_type: action.type },
              result,
              roster,
            ),
            ...formatWakeParts(result),
          ];
          await sendEngineNotice(input.onSendMessage, {
            text: parts.map((part) => part.line).join('\n\n'),
            cards: parts.map((part) => part.card),
          });
          await refreshCombatState();
        } else if (action.type === 'use_item') {
          // #1147: drinking a healing consumable, like Second Wind — the engine
          // heals and spends the item, the notice prints the engine line. Unlike
          // Second Wind it costs the Action, so the turn settles like an attack:
          // with no movement left and the fight still open, the turn ends here.
          if (!action.itemId) {
            setError('That item could not be used. Nothing was spent.');
            return;
          }
          const result = await executeAuthoritativeCombatIntent(
            encounter.id,
            { type: 'use_item', actorId, itemId: action.itemId },
            'dm',
            Date.now(),
            'typed',
          );
          const parts = [
            ...formatCombatActionParts(
              { actor_id: actorId, action_type: 'use_item' },
              result,
              roster,
            ),
            ...formatWakeParts(result),
          ];
          await sendEngineNotice(input.onSendMessage, {
            text: parts.map((part) => part.line).join('\n\n'),
            cards: parts.map((part) => part.card),
          });
          if (combatBoundaryFromResult(result) === null) {
            const movementLeft = await actorMovementRemaining(encounter.sessionId, actorId);
            if (movementLeft === null || movementLeft <= 0) {
              await executeAuthoritativeCombatIntent(encounter.id, {
                type: 'end_turn',
                actorId,
                actionId: crypto.randomUUID(),
              });
            }
          }
          await refreshCombatState();
        } else if (
          (action.type === 'attack' ||
            action.type === 'divine_smite' ||
            action.type === 'off_hand_attack' ||
            action.type === 'reckless_attack') &&
          action.targetIds?.[0]
        ) {
          // #1059: an 'Equip and attack' choice readies the weapon first —
          // the same equip write the sheet's Equip control makes (drawing is
          // the turn's free object interaction) — so the commit below finds
          // it equipped instead of refusing 'not equipped'. A failed equip
          // stops the pipeline: nothing is declared and nothing is spent.
          if (action.equipFirst && action.weaponId) {
            const actorParticipant = encounter.participants.find(
              (participant) => participant.id === actorId,
            );
            if (!actorParticipant?.characterId) {
              setError('The weapon could not be equipped. Nothing was spent.');
              return;
            }
            try {
              await equipCharacterItem(actorParticipant.characterId, action.weaponId);
            } catch {
              setError('The weapon could not be equipped. Nothing was spent.');
              return;
            }
          }
          // #2563: an attack option runs the declare → dialog → commit pipeline
          // itself. It used to send "I attack with … against …" as chat text, which
          // made the DM the first to see the attack: in run D5 round 2 the DM's
          // envelope carried the swing but nothing ever rolled it — no dialog, no
          // intent — and the fight closed on narration. The engine legal-action chip
          // already knows the actor, weapon and target, so it declares directly.
          // #1362: a Divine Smite chip sends the same attack, with the slot it spends on a hit.
          const structuredAction: StructuredCombatAction = {
            actor_id: actorId,
            action_type: 'attack',
            target_ids: [action.targetIds[0]],
            weapon_id: action.weaponId ?? null,
            spell_id: null,
            slot_level: null,
            movement_feet: 0,
            ...(action.type === 'divine_smite' && action.slotLevel !== undefined
              ? { divine_smite_slot_level: action.slotLevel }
              : {}),
            // #1639: the off-hand chip sends the attack as the bonus-action swing.
            ...(action.type === 'off_hand_attack' ? { off_hand: true } : {}),
            ...(action.type === 'reckless_attack' ? { reckless: true } : {}),
          };
          const actor = encounter.participants.find((participant) => participant.id === actorId);
          const die = await askPlayerForAttackDie({
            encounterId: encounter.id,
            action: structuredAction,
            actorLabel: actor?.name ?? 'You',
            // #1414 round 4 (CI fix): only pass the field when armed. The dialog treats
            // absent and false identically (sources name Inspiration only when === true),
            // and an explicit false broke exact-equality assertions on the call args in
            // DynamicOptionsSection.attack-pipeline.test.tsx.
            ...(armed ? { inspirationArmed: true } : {}),
          });
          // #2652 round 4: same gap as the spell branch — if the proposal was
          // refused/failed or the popup did not produce a die, stop here.
          // A movement-only approach needs no die.
          // #566: the 45 s timer is the exception — its countdown promised the game
          // rolls for the player, so the commit below runs with no player die and the
          // engine rolls. A dismissed or refused popup still stops here.
          if (die.smiteChoice) {
            setLocalSmite({ encounterId: encounter.id, choice: die.smiteChoice });
            return;
          }
          if (!die.movementOnly && !die.timedOut && (die.autoRolled || die.d20 == null)) {
            // The server can have moved the hero to the target before the connection was lost.
            const nothingSpent = die.refusal === CONNECTION_LOST ? '' : ' Nothing was spent.';
            setError(
              `${die.refusal ?? 'The attack could not be made.'}${
                action.equipFirst ? ' The weapon stays equipped.' : nothingSpent
              }`,
            );
            return;
          }
          // #1414 round 2 (B2): no spend here. The popup is the single choke point for
          // a player die — handleAutoRoll spends before the animation, and a typed
          // number disarms without spending (it takes no advantage). Spending here too
          // double-spent every armed auto-roll (the in-flight closure still saw the
          // pre-roll armed=true) and spent typed numbers the design says keep.
          let execution;
          try {
            execution = await executeStructuredCombatActionWithBoundary(
              encounter.id,
              structuredAction,
              die.d20,
              die.d20Rolls,
              'action_bar',
            );
          } catch (failure) {
            if (failure instanceof CombatIntentRefusedError) publishEngineRollRefusal(die.rollId);
            throw failure;
          }
          const choice = (execution.result as { smiteChoice?: typeof smiteChoice })?.smiteChoice;
          if (choice) {
            if (die.rollId) smiteRollIds.set(choice.id, die.rollId);
            setLocalSmite({ encounterId: encounter.id, choice });
            // #2261: the page takes this bar away while the die is open, so the state set here can
            // be on a bar that is gone. The new bar reads the question from the fight.
            await refreshCombatState();
            return;
          }
          publishEngineRollOutcome(die.rollId, execution.result);
          const playerParts = [
            ...formatCombatActionParts(structuredAction, execution.result, roster),
            ...formatDeathSaveParts(execution.result, roster),
            ...formatWakeParts(execution.result),
          ];
          const playerEndLine =
            execution.boundary === 'combat_ended'
              ? formatCombatEndLine(
                  (execution.result as { endedReason?: string | null } | null)?.endedReason,
                )
              : null;
          // #570: a killing attack's row is already persisted by the server (the
          // Victory notice posts behind it); this notice would print the blow twice.
          if (!resultCarriesPersistedPlayerRow(execution.result)) {
            await sendEngineNotice(input.onSendMessage, {
              text: [
                ...playerParts.map((part) => part.line),
                ...(playerEndLine ? [playerEndLine] : []),
              ].join('\n\n'),
              cards: playerParts.map((part) => part.card),
              combatEnded: playerEndLine != null,
            });
          }
          const movementOnly =
            die.movementOnly ||
            (execution.result as { resolvedAs?: string } | null)?.resolvedAs === 'movement_only';
          // A resolved attack settles the turn only when the player has nothing left to do —
          // one swing does not spend the whole turn (#263 CB-011). With movement remaining
          // the turn stays open and the refreshed menu offers Move / End turn. A
          // movement-only approach spent no Action, so the turn stays open and the
          // refreshed menu offers the attack again — now in reach.
          if (!movementOnly && execution.boundary === null) {
            const movementLeft = await actorMovementRemaining(encounter.sessionId, actorId);
            if (movementLeft === null || movementLeft <= 0) {
              await endTurnUnlessAlreadyMoved(encounter.id, {
                type: 'end_turn',
                actorId,
                actionId: crypto.randomUUID(),
              });
            }
          }
          await refreshCombatState();
        } else if (
          action.type === 'spell' &&
          (action.targetIds?.[0] || action.groupTargetIds?.length)
        ) {
          // #2581: an attack-roll spell chip runs the same declare → dialog → commit
          // pipeline as a weapon attack. It used to send "Cast Fire Bolt" as chat text
          // for the DM to declare, so a spell attack could be narrated as a hit before
          // any roll (run M2's Chill Touch).
          // #1227: save, auto-hit and area chips commit to the engine too, with the chip's
          // slot and target. As chat text the DM could cast them with another slot or at other
          // targets, or narrate them without the engine at all.
          const spell = resolvePlayerCombatSpell(action.spellId, action.spellId);
          if (!spell) {
            await input.onSendText(action.label);
          } else {
            // #1185: the engine never guesses a slot level — a leveled spell with no
            // slotLevel is refused (missing_spell_slot_level, pinned by
            // combat-spell-resolution.vitest.ts and the Bless explicit-choice test).
            // #1227: the shared slot rule: the chip's slot (#1206), else the spell's own level.
            const catalogSpell = action.spellId ? getSpellById(action.spellId, false) : null;
            const slotLevel = chooseSpellSlotLevel(catalogSpell?.level, {
              chosen: action.slotLevel,
            });
            const castTargetIds = action.groupTargetIds ?? action.targetIds!.slice(0, 1);
            const targetId = castTargetIds[0];
            const structuredAction: StructuredCombatAction = {
              actor_id: actorId,
              action_type: 'cast_spell',
              target_ids: castTargetIds,
              weapon_id: null,
              spell_id: action.spellId ?? null,
              slot_level: slotLevel,
              movement_feet: 0,
              ...(armedMetamagic ? { metamagic: armedMetamagic } : {}),
            };
            const chip = JSON.stringify([encounter.id, structuredAction]);
            if (castInFlight.current?.chip !== chip) {
              castInFlight.current = { chip, id: crypto.randomUUID() };
            }
            const castId = castInFlight.current.id;
            let committedAction = structuredAction;
            let castRollId: string | undefined;
            let execution: Awaited<ReturnType<typeof executeStructuredCombatActionWithBoundary>>;
            if (spell.areaOfEffect) {
              // The chip's target is the aim: the area goes to the target's cell, the same
              // conversion a typed cast gets when the DM names a creature for Burning Hands
              // (combat-resolution-step `areaActionFromTargeted`, #823). The server owns the
              // caster's cell and the cone. No board, no aim: nothing is sent.
              const aim = await participantBoardCell(encounter.sessionId, targetId);
              if (!encounter.sessionId || !aim) {
                setError('That spell needs the battle map to aim. Nothing was spent.');
                return;
              }
              const cast = await executeAoECombatAction(
                encounter.sessionId,
                {
                  actor_id: actorId,
                  action_type: 'cast_spell',
                  spell_id: action.spellId!,
                  origin: aim,
                  direction: null,
                  slot_level: slotLevel,
                  ...(armedMetamagic ? { metamagic: armedMetamagic } : {}),
                },
                'action_bar',
              );
              execution = cast.execution;
              committedAction = cast.resolvedAction;
            } else {
              const actor = encounter.participants.find(
                (participant) => participant.id === actorId,
              );
              const cast = await askPlayerForSpellCast({
                encounterId: encounter.id,
                action: structuredAction,
                actorLabel: actor?.name ?? 'You',
                participants: encounter.participants,
                // #1414 round 4 (CI fix): only pass the field when armed — same as the
                // attack branch above; an explicit false broke exact-equality assertions
                // on the call args in DynamicOptionsSection.attack-pipeline.test.tsx.
                ...(armed ? { inspirationArmed: true } : {}),
              });
              castRollId = cast.rollId;
              // A save spell's "target saves" card can be cancelled; nothing is spent.
              if (cast.cancelled) {
                setError('The cast was cancelled. Nothing was spent.');
                return;
              }
              // #2652 round 4: if the proposal was refused/failed or the popup did not
              // produce a die, stop here. Committing with an undefined d20 would let the
              // engine roll for the player — the bug this PR exists to close.
              // A movement-only cast needs no die.
              // #566: the 45 s timer is the exception — its countdown promised the game
              // rolls for the player, so the commit below runs with no player die and the
              // engine rolls. A dismissed or refused popup still stops here.
              // A refusal stops the cast for every spell kind: a save or auto-hit chip
              // whose proposal was refused must not be committed. The no-die check stays
              // attack-only — save and auto-hit spells have no player die; the engine
              // rolls the saves.
              if (
                !cast.movementOnly &&
                !cast.timedOut &&
                (cast.refusal || (spell.kind === 'attack' && (cast.autoRolled || cast.d20 == null)))
              ) {
                setError(
                  cast.refusal
                    ? `${plainRefusal(cast.refusal)} Nothing was spent.`
                    : 'The spell could not be cast. Nothing was spent.',
                );
                return;
              }
              // #1414 round 2 (B2): no spend here — same as the attack branch. The popup
              // spends for an attack-kind spell's real player die; save/auto-hit spells
              // roll no player die, so the armed state survives for the next roll.
              execution = await executeStructuredCombatActionWithBoundary(
                encounter.id,
                { ...structuredAction, action_id: castId },
                cast.d20,
                cast.d20Rolls,
                'action_bar',
              );
            }
            publishEngineRollOutcome(castRollId, execution.result);
            // #1233: the armed option is spent by this cast; the next cast starts unarmed.
            if (committedAction.metamagic) setArmedMetamagic(null);
            // The cast's engine result persists like a weapon attack's (#2622): one row.
            const playerParts = [
              ...formatCombatActionParts(committedAction, execution.result, roster),
              ...formatDeathSaveParts(execution.result, roster),
              ...formatWakeParts(execution.result),
            ];
            const playerEndLine =
              execution.boundary === 'combat_ended'
                ? formatCombatEndLine(
                    (execution.result as { endedReason?: string | null } | null)?.endedReason,
                  )
                : null;
            // #570: same as the attack branch — a killing cast's row is already
            // persisted by the server; this notice would print the cast twice. A cast with an id
            // always has its row there, also when a second click gets the stored result back.
            if (
              !resultCarriesPersistedPlayerRow(execution.result) &&
              !isEngineRowReplay(execution.result, castId)
            ) {
              await sendEngineNotice(input.onSendMessage, {
                text: [
                  ...playerParts.map((part) => part.line),
                  ...(playerEndLine ? [playerEndLine] : []),
                ].join('\n\n'),
                cards: playerParts.map((part) => part.card),
                combatEnded: playerEndLine != null,
              });
            }
            const movementOnly =
              (execution.result as { resolvedAs?: string } | null)?.resolvedAs === 'movement_only';
            // A resolved cast settles the turn only when the player has nothing left to do
            // (#263 CB-011). With movement remaining the turn stays open and the refreshed
            // menu offers Move / End turn. A movement-only resolution spent no Action,
            // so the turn stays open. #1185: a usable bonus action also keeps it open.
            if (
              !movementOnly &&
              execution.boundary === null &&
              !castsWithBonusAction(committedAction)
            ) {
              const movementLeft = await actorMovementRemaining(encounter.sessionId, actorId);
              if (
                (movementLeft === null || movementLeft <= 0) &&
                !(await actorHasUsableBonusAction(encounter.id, actorId))
              ) {
                await endTurnUnlessAlreadyMoved(encounter.id, {
                  type: 'end_turn',
                  actorId,
                  actionId: crypto.randomUUID(),
                });
              }
            }
            await refreshCombatState();
          }
        } else if (action.type === 'spell' && action.spellId) {
          // #2652 round 4: an attack-kind spell with no target must not be sent to
          // the DM as chat text, even from a stale menu. The server withholds such
          // chips, but the client refuses them too.
          const spell = resolvePlayerCombatSpell(action.spellId, action.spellId);
          if (spell?.kind === 'attack') {
            setError('That spell needs a target. Nothing was spent.');
            return;
          }
          await input.onSendText(action.label);
        } else {
          await input.onSendText(action.label);
        }
      } catch (failure) {
        if (failure instanceof SessionExpiredError) {
          setSessionEnded(true);
          setLoadFailed(false);
          setError(null);
          setLegalState((previous) => ({ actorId: previous.actorId, actions: [] }));
          return;
        }
        await showFailure(failure);
      } finally {
        if (action.type === 'spell') castInFlight.current = null;
        fightEnd.announce();
        await refreshLegalActions();
        endBarAction();
      }
    },
    [
      encounter,
      legalState,
      roster,
      input,
      refreshCombatState,
      refreshLegalActions,
      armed,
      arm,
      disarm,
      armedMetamagic,
      setError,
      showFailure,
    ],
  );

  const chooseSmite = async (slotLevel?: number): Promise<void> => {
    if (!encounter || !smiteChoice || !encounter.currentTurnParticipantId) return;
    const fightEnd = createFightEndWatch(input.onFightEnded);
    try {
      setError(null);
      if (!input.turnInFlight) clearEngineLinesPreview();
      const result = await fightEnd.watch(
        sendCombatIntent(
          encounter.id,
          {
            type: 'attack',
            actorId: encounter.currentTurnParticipantId,
            targetId: smiteChoice.targetId,
            smiteChoiceId: smiteChoice.id,
            ...(slotLevel === undefined ? {} : { divineSmiteSlotLevel: slotLevel }),
          },
          'dm',
          Date.now(),
          'action_bar',
        ),
      );
      publishEngineRollOutcome(smiteRollIds.get(smiteChoice.id), result);
      smiteRollIds.delete(smiteChoice.id);
      await refreshCombatState();
      setLocalSmite(undefined);
      await refreshLegalActions();
    } catch (failure) {
      await showFailure(failure);
    } finally {
      fightEnd.announce();
    }
  };

  return {
    armedMetamagic,
    smiteChoice,
    chooseSmite,
    actorId: legalState.actorId,
    actions: legalState.actions,
    isPlayerTurn,
    isRefreshing: isRefreshingLegalActions,
    loadFailed,
    sessionEnded,
    retryLoad: refreshLegalActions,
    error,
    runAction,
  };
}
