export const COMBAT_INTENT_NO_EVENT_LINE =
  'No attack roll was made, so no creature was harmed. To fight, attack a creature that is here.';

export const COMBAT_INTENT_NO_EVENT_CONTEXT = { intent: 'combat_intent_no_event' } as const;

export function isCombatIntentNoEventLine(context: unknown): boolean {
  return (
    (context as { intent?: unknown } | null | undefined)?.intent ===
    COMBAT_INTENT_NO_EVENT_CONTEXT.intent
  );
}
