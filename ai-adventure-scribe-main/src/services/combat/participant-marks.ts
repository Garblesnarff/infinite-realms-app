/**
 * What lies on a creature, in one or two words each, for its token and its place in the turn order
 * (#2271): the live spells, and the conditions that no spell of the list already says ("Held" is
 * paralyzed).
 */
import { fightEffectSpell } from '../../../shared/fight-effects';

import type { CombatParticipant } from '@/types/combat-participants';

export interface ParticipantMark {
  label: string;
  /** What it does, in one sentence. */
  text: string;
}

const titled = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);

export function participantMarks(
  participant: Pick<CombatParticipant, 'spellMarks' | 'conditions' | 'isDead' | 'currentHitPoints'>,
): ParticipantMark[] {
  // At 0 hit points the screen says dying or down, and nothing on a body matters.
  if (participant.isDead || participant.currentHitPoints <= 0) return [];
  const spells = participant.spellMarks ?? [];
  const said = new Set(
    spells.map(({ spellId }) => fightEffectSpell(spellId)?.condition?.toLowerCase()),
  );
  const names = new Set((participant.conditions ?? []).map(({ name }) => name.toLowerCase()));
  return [
    ...spells.map(({ label, text }) => ({ label, text })),
    ...[...names]
      .filter((name) => !said.has(name))
      .map((name) => ({ label: titled(name), text: `is ${name}.` })),
  ];
}
