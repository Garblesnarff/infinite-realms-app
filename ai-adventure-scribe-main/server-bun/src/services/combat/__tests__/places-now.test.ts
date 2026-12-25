import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';

import type { DmFactAction, TacticalMap } from '../../../tactical/types.js';

mock.module('../../../../../db/client', () => ({ db: {} }));
mock.module('../../dm/dm-feature-gate.js', () => ({
  ownedSessionCharacter: async () => ({ id: 'character-marta' }),
}));
const { CombatEncounterService } = await import('../combat-encounter-service.js');
const { describePlacesNow } = await import('../places-now.js');

/** The road of the live probe (#2236): the hero, a companion and three hostiles. */
const SEATS = [
  { id: 'marta', name: 'Marta', type: 'pc', x: 5, y: 5 },
  { id: 'g1', name: 'Goblin 1', type: 'monster', x: 6, y: 5, conditions: ['Prone'] },
  { id: 'g2', name: 'Goblin 2', type: 'monster', x: 11, y: 5 },
  { id: 'bandit', name: 'Bandit', type: 'monster', x: 7, y: 5 },
  { id: 'tobin', name: 'Tobin', type: 'npc', x: 5, y: 4 },
];
type TestSeat = (typeof SEATS)[number] & { dead?: boolean; hp?: number };

const mapOf = (seats: TestSeat[]) =>
  ({
    entities: seats.map(({ id, name, type, x, y, dead }) => ({
      id,
      name,
      slug: name.toLowerCase().replace(' ', '-'),
      type,
      x,
      y,
      size: 'medium',
      isLiving: !dead,
    })),
  }) as unknown as TacticalMap;
const acted = (actorSlug: string) => ({ kind: 'attack', actorSlug }) as unknown as DmFactAction;

const spies: Array<{ mockRestore: () => void }> = [];
afterEach(() => spies.splice(0).forEach((spy) => spy.mockRestore()));

const places = async (
  seats: TestSeat[] = SEATS,
  actions: DmFactAction[] = [acted('marta')],
  factCount = actions.length,
  map: TacticalMap | null = mapOf(seats),
) => {
  spies.push(
    spyOn(CombatEncounterService, 'getActiveEncounter').mockResolvedValue({ id: 'e' } as never),
    spyOn(CombatEncounterService, 'getCombatState').mockResolvedValue({
      participants: seats.map(({ id, name, type, conditions, hp }) => ({
        id,
        name,
        isActive: true,
        characterId: type === 'pc' ? `character-${id}` : null,
        participantType: type === 'pc' ? 'player' : type,
        maxHp: 10,
        status: { currentHp: hp ?? 10 },
        conditions: (conditions ?? []).map((condition) => ({
          isActive: true,
          condition: { name: condition },
        })),
      })),
    } as never),
  );
  return describePlacesNow({ sessionId: 's', userId: 'u', map, actions, factCount });
};

describe('where everyone is after the turn (#2236)', () => {
  test('names, distances and conditions, and who acted: no coordinates, under 300 characters', async () => {
    const line = await places();
    expect(line).toBe(
      'Now: Goblin 1 is next to Marta, prone. Tobin is next to Marta. Bandit is 10 ft from Marta. ' +
        'Goblin 2 is 30 ft from Marta. ' +
        'In this result only Marta acted.',
    );
    expect(line!.length).toBeLessThanOrEqual(300);
  });

  test('two who acted are both named', async () => {
    expect(await places(SEATS, [acted('marta'), acted('goblin-1')])).toContain(
      ' In this result only Marta and Goblin 1 acted.',
    );
  });

  test.each([
    ['a move is a fact without an action', [acted('marta')], 2],
    ['an actor is not on the board', [acted('marta'), acted('stranger')], 2],
    ['nothing was resolved', [], 0],
  ])('does not say "only" when %s', async (_name, actions, factCount) => {
    const line = await places(SEATS, actions as DmFactAction[], factCount as number);
    expect(line).toEndWith('Goblin 2 is 30 ft from Marta.');
  });

  test('a dead creature is not named, and a crowd is cut at the far end', async () => {
    const crowd = Array.from({ length: 12 }, (_, index) => ({
      id: `r${index}`,
      name: `Roach ${index + 1}`,
      type: 'monster',
      x: 6 + index,
      y: 5,
      ...(index === 0 ? { dead: true } : {}),
    }));
    const line = (await places([SEATS[0], ...crowd]))!;
    expect(line).not.toContain('Roach 1 ');
    expect(line).toContain('Roach 2 is 10 ft from Marta.');
    expect(line).not.toContain('Roach 12');
    expect(line).toEndWith(' In this result only Marta acted.');
    expect(line.length).toBeLessThanOrEqual(300);
    // All but one acted: the list of names is left out, not the places.
    const many = (await places(
      [SEATS[0], ...crowd],
      [
        acted('marta'),
        ...crowd.slice(1, -1).map((seat) => acted(seat.name.toLowerCase().replace(' ', '-'))),
      ],
    ))!;
    expect(many).toContain('Roach 2 is 10 ft from Marta.');
    expect(many).not.toContain('In this result');
    expect(many.length).toBeLessThanOrEqual(300);
  });

  test("the hero is the player's own, not the companion in the first seat", async () => {
    const mira = { id: 'mira', name: 'Mira', type: 'pc', x: 20, y: 5 };
    const line = await places([mira, ...SEATS]);
    expect(line).toStartWith('Now: Goblin 1 is next to Marta, prone.');
    expect(line).toContain('Mira is 75 ft from Marta.');
  });

  test('nothing without a board, and nothing when the hero is down', async () => {
    expect(await places(SEATS, [], 0, null)).toBeNull();
    expect(await places([{ ...SEATS[0], hp: 0 }, ...SEATS.slice(1)])).toBeNull();
  });
});
