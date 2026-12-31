import { beforeEach, describe, expect, it, vi } from 'vitest';

import { actorHasUsableBonusAction } from '../player-bonus-action-remaining';

import { fetchWithAuth } from '@/infrastructure/api/rest-client';

vi.mock('@/infrastructure/api/rest-client', () => ({ fetchWithAuth: vi.fn() }));

const offer = (action: Record<string, unknown>) =>
  vi
    .mocked(fetchWithAuth)
    .mockResolvedValue(
      new Response(JSON.stringify({ actorId: 'adda', actions: [action, { type: 'end_turn' }] })),
    );

describe('a usable bonus action keeps the turn open after a cast', () => {
  beforeEach(() => vi.mocked(fetchWithAuth).mockReset());

  it.each([
    ['a bonus-action Dash (#2271)', { type: 'cunning_action', mode: 'dash' }, true],
    ['Second Wind', { type: 'second_wind' }, true],
    ['a Dash that takes the Action', { type: 'dash' }, false],
  ])('%s', async (_name, action, expected) => {
    offer(action);
    expect(await actorHasUsableBonusAction('encounter', 'adda')).toBe(expected);
  });
});
