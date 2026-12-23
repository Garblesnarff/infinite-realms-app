import { v4 as uuidv4 } from 'uuid';

import type { StructuredCombatActionExecution } from './combat-action-boundary';
import type { CombatEncounter } from '@/types/combat';

import { executeStructuredCombatActionWithBoundary } from '@/services/combat/combat-action-executor';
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
  /** The chat turn that tells this save has been sent. */
  tellingSent: boolean;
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

/** The saves whose telling the DM still owes, by action id. */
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
    tellingSent: false,
  };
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

/** The telling arrived, or the save did not count: nothing is owed for this turn any more. */
export function closeDeathSaveTurn(actionId: string): void {
  turns.delete(actionId);
}
