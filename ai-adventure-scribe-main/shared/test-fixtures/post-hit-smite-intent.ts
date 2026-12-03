export function postHitSmiteAttack(actorId: string, targetId: string, d20: number) {
  return { type: 'attack' as const, actorId, targetId, d20, offerSmite: true as const };
}

export function postHitSmiteDecision(
  actorId: string,
  targetId: string,
  smiteChoiceId: string,
  divineSmiteSlotLevel?: number,
) {
  return {
    type: 'attack' as const,
    actorId,
    targetId,
    smiteChoiceId,
    ...(divineSmiteSlotLevel === undefined ? {} : { divineSmiteSlotLevel }),
  };
}

export function postHitSmiteBody(
  intent: ReturnType<typeof postHitSmiteAttack> | ReturnType<typeof postHitSmiteDecision>,
  dmStartedAt: number,
) {
  return { source: 'dm', origin: 'action_bar', intent, dmStartedAt };
}
