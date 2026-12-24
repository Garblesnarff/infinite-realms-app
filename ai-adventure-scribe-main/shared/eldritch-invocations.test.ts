import { expect, test } from 'bun:test';

import { INVOCATIONS, invocationRefusal, owedInvocations } from './eldritch-invocations';

const hero = (warlockLevel: number, held: string[] = [], knowsEldritchBlast = true) => ({
  warlockLevel,
  held,
  knowsEldritchBlast,
});

test('the 32 invocations of the SRD, each once', () => {
  expect(INVOCATIONS).toHaveLength(32);
  expect(new Set(INVOCATIONS.map(({ id }) => id)).size).toBe(32);
});

test('open picks follow the class table: 2 at 2, then 5, 7, 9, 12, 15 and 18', () => {
  const open = (level: number) => {
    const owed = owedInvocations(hero(level));
    return owed ? owed.count + owed.waiting : 0;
  };
  expect([1, 2, 4, 5, 6, 7, 8, 9, 11, 12, 14, 15, 17, 18, 20].map(open)).toEqual([
    0, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8,
  ]);
});

test('only what the game has and the hero may take is asked', () => {
  expect(owedInvocations(hero(2, ['agonizing-blast']))).toBeNull();
  expect(owedInvocations(hero(2, [], false))).toBeNull();
  expect(invocationRefusal('agonizing-blast', hero(2, [], false))).toBe(
    'Agonizing Blast needs the Eldritch Blast cantrip',
  );
  expect(invocationRefusal('lifedrinker', hero(20))).toBe('Lifedrinker is not in the game yet');
});
