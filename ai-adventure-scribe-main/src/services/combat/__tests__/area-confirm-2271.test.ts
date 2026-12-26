import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AOE_AWAITING_CONFIRMATION,
  executeAoECombatAction,
  SpellAreaCancelledError,
} from '../aoe-combat-action';
import {
  confirmPendingSpellArea,
  setSpellTargetSaveHost,
  settlePendingSpellTargetSave,
  type SpellTargetSaveSpec,
} from '../spell-target-save-bridge';

import { userDataApi } from '@/services/user-data-api';

/** #2271: an area is cast only after the player's yes, at the point that the board shows. */
vi.mock('@/services/user-data-api', () => ({ userDataApi: { resolveAoECast: vi.fn() } }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const FIREBALL = {
  actor_id: 'adda',
  action_type: 'cast_spell' as const,
  spell_id: 'fireball',
  origin: { x: 5, y: 5 },
  direction: null,
  slot_level: 3,
};
const cards: SpellTargetSaveSpec[] = [];
const posts = () =>
  vi
    .mocked(userDataApi.resolveAoECast)
    .mock.calls.map(([, body]) => [body.phase, body.origin.x, body.origin.y]);
/** Lets the posts and the card settle. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  cards.length = 0;
  vi.mocked(userDataApi.resolveAoECast).mockReset();
  vi.mocked(userDataApi.resolveAoECast).mockImplementation(async (_session, body) => {
    const answer =
      body.phase === 'resolve'
        ? { delta: { actorId: 'adda', targets: [{ entityId: 'goblin' }] }, result: { results: [] } }
        : {
            preview: {
              actorId: 'adda',
              geometry: { origin: body.origin },
              targets: [{ id: 'goblin', name: `Goblin at ${body.origin.x}`, isFoe: true }],
            },
          };
    return new Response(JSON.stringify(answer), { status: 200 });
  });
  setSpellTargetSaveHost({
    present: (spec) => {
      cards.push(spec);
      return () => {};
    },
  });
});
afterEach(() => {
  settlePendingSpellTargetSave('cancel');
  setSpellTargetSaveHost(null);
});

describe('the area card (#2271)', () => {
  it.each([
    ['sleep', undefined],
    ['entangle', 'STR'],
  ])('the card of %s names the save %s', async (spell_id, saveAbility) => {
    const cast = executeAoECombatAction(
      'session',
      { ...FIREBALL, spell_id, slot_level: 1 },
      'action_bar',
    );
    await tick();
    expect(cards[0].saveAbility).toBe(saveAbility);
    confirmPendingSpellArea({ x: 5, y: 5 });
    await cast;
  });

  it('casts at the shown point after a yes', async () => {
    const cast = executeAoECombatAction('session', FIREBALL, 'action_bar');
    await tick();
    expect(posts()).toEqual([['propose', 5, 5]]);
    settlePendingSpellTargetSave('continue');
    expect((await cast).resolvedAction.target_ids).toEqual(['goblin']);
    expect(posts()).toEqual([
      ['propose', 5, 5],
      ['resolve', 5, 5],
    ]);
  });

  it('a point that was moved on the board is asked again, with the new names', async () => {
    const cast = executeAoECombatAction('session', FIREBALL, 'action_bar');
    await tick();
    expect(confirmPendingSpellArea({ x: 8, y: 2 })).toBe(true);
    await tick();
    expect(cards.map((card) => card.area?.foes)).toEqual([['Goblin at 5'], ['Goblin at 8']]);
    // The same point again is the yes.
    expect(confirmPendingSpellArea({ x: 8, y: 2 })).toBe(true);
    await cast;
    expect(posts()).toEqual([
      ['propose', 5, 5],
      ['propose', 8, 2],
      ['resolve', 8, 2],
    ]);
    expect(confirmPendingSpellArea({ x: 8, y: 2 })).toBe(false);
  });

  it.each([
    ['Cancel cast', () => settlePendingSpellTargetSave('cancel')],
    ['the screen that closes', () => settlePendingSpellTargetSave()],
  ])('%s casts nothing and clears the board', async (_name, stop) => {
    const cleared = vi.fn();
    window.addEventListener('tactical-map-delta', cleared, { once: true });
    const cast = executeAoECombatAction('session', FIREBALL, 'action_bar');
    const failed = expect(cast).rejects.toBeInstanceOf(SpellAreaCancelledError);
    await tick();
    stop();
    await failed;
    // The server tells the other tabs.
    expect(posts()).toEqual([
      ['propose', 5, 5],
      ['cancel', 5, 5],
    ]);
    expect((cleared.mock.calls[0]![0] as CustomEvent).detail).toEqual({ type: 'aoe_cancelled' });
  });

  it('a second press does not count as a yes for the first', async () => {
    const first = executeAoECombatAction('session', FIREBALL, 'action_bar');
    const refused = expect(first).rejects.toBeInstanceOf(SpellAreaCancelledError);
    await tick();
    const second = executeAoECombatAction('session', FIREBALL, 'action_bar');
    await tick();
    await refused;
    // The first cast must not take the area of the second one off the board.
    expect(posts().map(([phase]) => phase)).toEqual(['propose', 'propose']);
    settlePendingSpellTargetSave('continue');
    await second;
    expect(posts().filter(([phase]) => phase === 'resolve')).toHaveLength(1);
  });

  it('with no card on the screen the area waits for the board, and nothing is cast', async () => {
    setSpellTargetSaveHost(null);
    await expect(executeAoECombatAction('session', FIREBALL, 'action_bar')).rejects.toMatchObject({
      details: { reason: AOE_AWAITING_CONFIRMATION },
    });
    expect(posts()).toEqual([['propose', 5, 5]]);
  });
});
