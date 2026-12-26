import { logger } from '../../lib/logger.js';

/**
 * How many attacks the hero can still make this turn (#2236): the swings of the Attack action
 * (Extra Attack), and those of an Action Surge that is ready. Null when it is not the hero's turn
 * or the fight cannot be read. The database imports stay inside, as in `dm-feature-gate.ts`.
 */
export async function heroAttacksLeft(sessionId: string, userId: string): Promise<number | null> {
  try {
    const { CombatEncounterService } = await import('../combat/combat-encounter-service.js');
    // Owner-scoped: the budget below is read only for this user's own fight.
    const encounter = await CombatEncounterService.getActiveEncounter(sessionId, userId);
    if (!encounter) return null;
    const state = await CombatEncounterService.getCombatState(encounter.id, userId);
    const hero = state.currentParticipant;
    if (hero?.participantType !== 'player') return null;
    const { attackBudgetPlan } = await import('../combat/attack-budget-service.js');
    const {
      plan,
      round,
      actionUsed,
      state: sessionState,
    } = await attackBudgetPlan(encounter.id, hero.id);
    if (!plan) return 0;
    const surge = (
      sessionState as {
        actionSurgeArmed?: { participantId?: string; round?: number };
      } | null
    )?.actionSurgeArmed;
    const surged =
      plan.payment !== 'surge' && surge?.participantId === hero.id && surge.round === round;
    // After an Action Surge the action is free again beside the attacks that are left.
    const actionIsFree = plan.payment === 'remaining' && !actionUsed;
    const wholeActions = Number(surged) + Number(actionIsFree);
    return plan.budget.remaining + 1 + wholeActions * plan.budget.capacity;
  } catch (error) {
    logger.warn({ msg: 'DM_HERO_ATTACKS_LEFT_FAILED', sessionId, error });
    return null;
  }
}
