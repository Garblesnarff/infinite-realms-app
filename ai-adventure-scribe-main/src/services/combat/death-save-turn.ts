import { v4 as uuidv4 } from 'uuid';

import type { StructuredCombatActionExecution } from './combat-action-boundary';
import type { EngineDeathSave } from '../../../shared/combat-outcome-transcript';
import type { CombatEncounter } from '@/types/combat';

import { executeStructuredCombatActionWithBoundary } from '@/services/combat/combat-action-executor';
import { participantVital } from '@/services/combat/participant-vital';
import { askPlayerForDeathSaveDie } from '@/services/combat/player-attack-roll';

/** A death save the engine has settled. */
export interface SettledDeathSave {
  execution: StructuredCombatActionExecution;
  /** The prompt's timer ran out, so the engine rolled the die. */
  autoRolled: boolean;
}

/** The dying hero's turn: the board it was owed on, and the save, which may still be waiting. */
export interface DeathSaveTurn {
  actionId: string;
  encounter: CombatEncounter;
  save: Promise<SettledDeathSave>;
  /** The board state the save was owed on: one save for each (#2178). */
  turnKey: string;
  /** The save was refused or its request failed: the player may roll for this turn again. */
  saveFailed: boolean;
  /** The chat turn that tells this save has been sent. */
  tellingSent: boolean;
  /** The die and the count after it, once the engine has settled the save (#2402). */
  outcome?: DeathSaveOutcome;
}

/** One settled death save: the die, whether it saved, and the hero's count after it. */
export interface DeathSaveOutcome {
  roll: number;
  saved: boolean;
  successes: number;
  failures: number;
}

/** Ask for the die, then post the save. The one place the client does either. */
export async function requestDeathSave(params: {
  encounterId: string;
  actorId: string;
  actorLabel: string;
  actionId?: string;
}): Promise<SettledDeathSave> {
  const die = await askPlayerForDeathSaveDie({ actorLabel: params.actorLabel });
  const execution = await executeStructuredCombatActionWithBoundary(
    params.encounterId,
    {
      actor_id: params.actorId,
      action_type: 'death_save',
      target_ids: [],
      weapon_id: null,
      spell_id: null,
      slot_level: null,
      movement_feet: 0,
      action_id: params.actionId ?? uuidv4(),
    },
    die.d20,
    undefined,
    'dice_roll',
  );
  return { execution, autoRolled: die.autoRolled };
}

/**
 * The saves this page started, by action id. They outlive the panel that started them, and a told
 * save stays, so a panel that mounts again on a board that has not caught up finds it. Nothing is
 * dropped: a telling whose save is missing here would ask for a second die.
 */
const turns = new Map<string, DeathSaveTurn>();

/**
 * Start the dying hero's save now (#2178). It waits for no DM turn: the prompt opens at once and
 * the save posts when the die is in. The chat turn that tells it carries the same `actionId` and
 * reads the settled save from here, so the save is never made twice.
 */
export function startDeathSaveTurn(params: {
  encounter: CombatEncounter;
  actorId: string;
  actorLabel: string;
  turnKey: string;
}): DeathSaveTurn {
  const actionId = uuidv4();
  const turn: DeathSaveTurn = {
    actionId,
    encounter: params.encounter,
    save: requestDeathSave({
      encounterId: params.encounter.id,
      actorId: params.actorId,
      actorLabel: params.actorLabel,
      actionId,
    }),
    turnKey: params.turnKey,
    saveFailed: false,
    tellingSent: false,
  };
  turn.save.then(
    ({ execution }) => {
      const saves = (execution.result as { deathSaves?: EngineDeathSave[] } | null)?.deathSaves;
      const own = saves?.filter((save) => save.participantId === params.actorId).pop();
      if (typeof own?.roll !== 'number') return;
      turn.outcome = {
        roll: own.roll,
        saved: own.isSuccess === true,
        successes: own.successes ?? 0,
        failures: own.failures ?? 0,
      };
    },
    () => {
      turn.saveFailed = true;
    },
  );
  turns.set(actionId, turn);
  return turn;
}

export function deathSaveTurnFor(actionId: string | undefined): DeathSaveTurn | undefined {
  return actionId ? turns.get(actionId) : undefined;
}

/** The newest save of this fight, for a panel that mounts again while its prompt still waits. */
export function latestDeathSaveTurn(encounterId: string): DeathSaveTurn | undefined {
  return [...turns.values()].reverse().find((turn) => turn.encounter.id === encounterId);
}

/** The newest save made for this turn, for a panel that mounts again before the board moves on. */
export function deathSaveTurnForKey(turnKey: string): DeathSaveTurn | undefined {
  return [...turns.values()].reverse().find((turn) => turn.turnKey === turnKey);
}

/** What the newest settled save of this fall did (#2402). */
export function lastDeathSaveOutcome(encounterId: string): DeathSaveOutcome | undefined {
  return [...turns.values()]
    .reverse()
    .find((turn) => turn.encounter.id === encounterId && turn.outcome)?.outcome;
}

/** The hero stands again, so the saves of the last fall say nothing about the next one (#2402). */
export function forgetDeathSaveOutcomes(encounterId: string): void {
  for (const turn of turns.values())
    if (turn.encounter.id === encounterId) turn.outcome = undefined;
}

/** The saves of this fight whose telling a panel started and did not send before it went away. */
export function untoldDeathSaveTurns(encounterId: string): DeathSaveTurn[] {
  return [...turns.values()].filter(
    (turn) => turn.encounter.id === encounterId && !turn.tellingSent && !turn.saveFailed,
  );
}

/** The save as it is told: its own result, and whoever holds the turn on the board now. */
export function withTurnHolder(
  settled: SettledDeathSave,
  board: CombatEncounter,
): SettledDeathSave {
  const holder = board.participants.find(({ id }) => id === board.currentTurnParticipantId);
  if (!holder) return settled;
  const { id, name, displayName } = holder;
  const currentParticipant = { id, name, displayName, vitalState: participantVital(holder) };
  return {
    ...settled,
    execution: {
      ...settled.execution,
      result: { ...(settled.execution.result as object), currentParticipant },
    },
  };
}
