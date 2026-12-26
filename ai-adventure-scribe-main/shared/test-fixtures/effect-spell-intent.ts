/**
 * #2271: the body that the client sends for the row "Cast Command (Halt)". The client test asserts that
 * the row sends exactly this (use-combat-legal-actions.test.tsx), and the real-DB suite posts it through
 * the real route (effect-spells-2271.real-db.test.ts).
 */
export const commandSpellIntentBody = (ids: {
  actorId: string;
  targetId: string;
  actionId: string;
  dmStartedAt: number;
}) => ({
  intent: {
    type: 'spell',
    actorId: ids.actorId,
    actionId: ids.actionId,
    targetIds: [ids.targetId],
    spellId: 'command',
    spellName: 'Command',
    slotLevel: 1,
    spellOption: 'halt',
  },
  dmStartedAt: ids.dmStartedAt,
  source: 'dm',
  origin: 'action_bar',
});
