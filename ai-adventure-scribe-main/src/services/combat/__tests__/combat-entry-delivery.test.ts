import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearCombatEntryTurnConfirmed,
  markCombatEntryTurnConfirmed,
  startCombatEntryDelivery,
  type DeliverableCombatEntry,
} from '../combat-entry-delivery';

import { confirmCombatEntry } from '@/hooks/ai/combat-entry-hold';
import { requestPlayerInitiativeRoll } from '@/services/combat/player-roll-bridge';
import { isTerminalDefeatError, userDataApi } from '@/services/user-data-api';

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ toast }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/hooks/ai/combat-entry-hold', () => ({
  confirmCombatEntry: vi.fn(),
}));
vi.mock('@/services/combat/player-roll-bridge', () => ({
  requestPlayerInitiativeRoll: vi.fn(),
}));
vi.mock('@/services/user-data-api', async (importOriginal) => ({
  isTerminalDefeatError: (await importOriginal<{ isTerminalDefeatError: unknown }>())
    .isTerminalDefeatError,
  userDataApi: {
    getActiveCombat: vi.fn(),
    enterCombat: vi.fn(),
    declinePendingCombatEntry: vi.fn(),
  },
}));

const PENDING = {
  trigger: 'tactical_action',
  detail: 'combat_action attack',
  combatants: [{ name: 'Goblin', count: 1 }],
  sceneSpec: { environment: 'dungeon_room' },
  sceneSpecSynthesized: true,
} as DeliverableCombatEntry;

const PLAYER = { characterId: 'char-1', name: 'Rook', initiativeModifier: 2 };

function http(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe('startCombatEntryDelivery (#913)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(confirmCombatEntry).mockResolvedValue('confirmed');
    vi.mocked(requestPlayerInitiativeRoll).mockResolvedValue({ d20: 12 });
    vi.mocked(userDataApi.getActiveCombat).mockResolvedValue(http(200, { combat: null }));
    vi.mocked(userDataApi.enterCombat).mockResolvedValue(http(201, { encounter: { id: 'enc-1' } }));
    vi.mocked(userDataApi.declinePendingCombatEntry).mockResolvedValue(
      http(200, { cleared: true }),
    );
  });

  it('shares one enter when the poll and the handler seat the same actors', async () => {
    const poll = startCombatEntryDelivery({
      sessionId: 'session-share',
      pending: PENDING,
      player: PLAYER,
    });
    const handlerConfirm = vi.fn(async () => 'confirmed' as const);
    const handler = startCombatEntryDelivery({
      sessionId: 'session-share',
      pending: PENDING,
      player: PLAYER,
      confirm: handlerConfirm,
      rollInitiative: async () => ({ d20: 15 }),
    });

    expect(handler).toBe(poll);
    await expect(poll).resolves.toMatchObject({ kind: 'seated', encounterId: 'enc-1' });
    expect(userDataApi.enterCombat).toHaveBeenCalledTimes(1);
    expect(handlerConfirm).not.toHaveBeenCalled();
    clearCombatEntryTurnConfirmed('session-share');
  });

  it('returns already-seated when enter is refused and the active combat names the encounter', async () => {
    vi.mocked(userDataApi.getActiveCombat)
      .mockResolvedValueOnce(http(200, { combat: null }))
      .mockResolvedValueOnce(http(200, { combat: { encounter: { id: 'enc-9' } } }));
    vi.mocked(userDataApi.enterCombat).mockResolvedValue(http(409, { error: 'gone' }));

    const result = await startCombatEntryDelivery({
      sessionId: 'session-409',
      pending: PENDING,
      player: PLAYER,
      confirm: async () => 'confirmed',
      rollInitiative: async () => ({ d20: 4 }),
    });

    expect(result).toEqual({ kind: 'already-seated', encounterId: 'enc-9' });
    expect(userDataApi.declinePendingCombatEntry).toHaveBeenCalledWith('session-409');
  });

  it('does not reuse a declined poll when the same actors are attacked on a later turn', async () => {
    markCombatEntryTurnConfirmed('session-next');
    vi.mocked(confirmCombatEntry).mockResolvedValue('declined');

    await expect(
      startCombatEntryDelivery({
        sessionId: 'session-next',
        pending: PENDING,
        player: PLAYER,
      }),
    ).resolves.toEqual({ kind: 'declined' });

    markCombatEntryTurnConfirmed('session-next');
    const confirm = vi.fn(async () => 'confirmed' as const);
    const result = await startCombatEntryDelivery({
      sessionId: 'session-next',
      pending: PENDING,
      player: PLAYER,
      confirm,
      rollInitiative: async () => ({ d20: 8 }),
    });

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ kind: 'seated', encounterId: 'enc-1' });
    clearCombatEntryTurnConfirmed('session-next');
  });
});

describe('a replaced entry card is not a decline (#1678)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(userDataApi.getActiveCombat).mockResolvedValue(http(200, { combat: null }));
    vi.mocked(userDataApi.enterCombat).mockResolvedValue(http(201, { encounter: { id: 'enc-2' } }));
    vi.mocked(userDataApi.declinePendingCombatEntry).mockResolvedValue(
      http(200, { cleared: true }),
    );
  });

  it('returns replaced and leaves the server pending entry to the newer card', async () => {
    const result = await startCombatEntryDelivery({
      sessionId: 'session-superseded',
      pending: PENDING,
      player: PLAYER,
      confirm: async () => 'replaced',
    });

    expect(result).toEqual({ kind: 'replaced' });
    expect(userDataApi.declinePendingCombatEntry).not.toHaveBeenCalled();
    expect(userDataApi.enterCombat).not.toHaveBeenCalled();
  });
});

describe('the server refuses the fight (#2359)', () => {
  const ended = vi.fn();
  const hear = (event: Event): void => ended((event as CustomEvent).detail);
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(confirmCombatEntry).mockResolvedValue('confirmed');
    vi.mocked(requestPlayerInitiativeRoll).mockResolvedValue({ d20: 12 });
    vi.mocked(userDataApi.getActiveCombat).mockResolvedValue(http(200, { combat: null }));
    window.addEventListener('session-story-ended', hear);
  });
  afterEach(() => window.removeEventListener('session-story-ended', hear));

  const refusedWith = (response: Response, sessionId: string): Promise<unknown> => {
    vi.mocked(userDataApi.enterCombat).mockResolvedValue(response);
    return startCombatEntryDelivery({ sessionId, pending: PENDING, player: PLAYER }).catch(
      (error: unknown) => error,
    );
  };

  it('a dead hero reads the sentence of the server, and the story shows that he has fallen', async () => {
    // The wire body of `seated-dying-2359.real-db.test.ts`.
    const error = await refusedWith(
      http(422, {
        error: 'Your hero is dead and cannot fight.',
        details: { reason: 'hero_dead' },
      }),
      'session-dead',
    );
    expect(toast.mock.calls).toEqual([
      [{ title: 'No fight', description: 'Your hero is dead and cannot fight.' }],
    ]);
    expect(ended.mock.calls).toEqual([[{ sessionId: 'session-dead', summary: null }]]);
    // The send handler reads this as a fall, not as "Something went wrong".
    expect(isTerminalDefeatError(error)).toBe(true);
  });

  it.each<[string, Response]>([
    ['another reason', http(422, { error: 'x is undefined', details: { reason: 'oops' } })],
    ['no reason', http(422, { error: 'Expected string at /player/name' })],
    ['a list of issues', http(422, { error: 'Validation', details: [{ path: '/player' }] })],
    ['no sentence', http(422, { details: { reason: 'hero_dead' } })],
    ['a server fault', http(500, { error: 'boom', details: { reason: 'hero_dead' } })],
    [
      'a body that is not JSON',
      {
        ok: false,
        status: 422,
        json: async () => {
          throw new SyntaxError('Unexpected token <');
        },
      } as unknown as Response,
    ],
  ])('no text of the server comes through with %s', async (name, response) => {
    const error = await refusedWith(response, `session-${name}`);
    expect(error).toMatchObject({ name: 'CombatEntryFailedError', status: response.status });
    expect(toast).not.toHaveBeenCalled();
    expect(ended).not.toHaveBeenCalled();
    expect(isTerminalDefeatError(error)).toBe(false);
  });
});
