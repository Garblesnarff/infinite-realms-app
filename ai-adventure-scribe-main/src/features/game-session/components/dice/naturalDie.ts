import type { DiceRollResult } from '@/services/dice/DiceEngine';

export function naturalDie(result: DiceRollResult): number {
  const eligible = result.rolls.filter(
    (r) => r.dice === 20 && r.useInTotal !== false && r.sign !== -1,
  );
  if (eligible.length !== 1 || ![1, 20].includes(eligible[0].value)) return -1;
  return result.rolls.indexOf(eligible[0]);
}
