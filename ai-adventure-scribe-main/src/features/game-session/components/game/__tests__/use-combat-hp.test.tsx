import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { getCharacterCombatStatusMock } = vi.hoisted(() => ({
  getCharacterCombatStatusMock: vi.fn(),
}));

vi.mock('@/services/user-data-api', () => ({
  userDataApi: { getCharacterCombatStatus: getCharacterCombatStatusMock },
}));

vi.mock('@/infrastructure/api/rest-client', () => ({
  SessionExpiredError: class SessionExpiredError extends Error {
    constructor() {
      super('Session expired — sign in again');
      this.name = 'SessionExpiredError';
    }
  },
}));

vi.mock('@/lib/logger', () => ({
  default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import combatStateUpdated from '../../../../../../shared/test-fixtures/combat-state-updated-2133.json';
import { useCombatHP } from '../use-combat-hp';

import { SessionExpiredError } from '@/infrastructure/api/rest-client';

describe('useCombatHP session end (#1200)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('stops polling when a fetch rejects with SessionExpiredError', async () => {
    const rejections: unknown[] = [];
    const onRejection = (event: PromiseRejectionEvent): void => {
      rejections.push(event.reason);
    };
    window.addEventListener('unhandledrejection', onRejection);
    try {
      getCharacterCombatStatusMock.mockRejectedValue(new SessionExpiredError());
      const { result, unmount } = renderHook(() => useCombatHP('character-1'));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });

      // The first fetch ran on mount; the interval must not fire again.
      expect(getCharacterCombatStatusMock).toHaveBeenCalledTimes(1);
      expect(getCharacterCombatStatusMock).toHaveBeenCalledWith('character-1');
      expect(result.current).toBeNull();
      expect(rejections).toEqual([]);
      unmount();
    } finally {
      window.removeEventListener('unhandledrejection', onRejection);
    }
  });

  it('keeps polling after a non-session error and clears the value', async () => {
    getCharacterCombatStatusMock.mockRejectedValue(new Error('flaky network'));
    const { result, unmount } = renderHook(() => useCombatHP('character-1'));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    // Initial fetch + two interval fetches: transient failures still retry.
    expect(getCharacterCombatStatusMock).toHaveBeenCalledTimes(3);
    expect(result.current).toBeNull();
    unmount();
  });

  it('maps a successful combat status and keeps polling', async () => {
    getCharacterCombatStatusMock.mockResolvedValue({
      current_hp: 12,
      max_hp: 20,
      temp_hp: 3,
      is_conscious: true,
    });
    const { result, unmount } = renderHook(() => useCombatHP('character-1'));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });

    expect(result.current).toEqual({
      current_hp: 12,
      max_hp: 20,
      temp_hp: 3,
      is_conscious: true,
    });
    expect(getCharacterCombatStatusMock).toHaveBeenCalledTimes(2);
    unmount();
  });
});

describe('useCombatHP follows the engine (#1822)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reads the new HP when the combat state changes, without waiting for the 5 s poll', async () => {
    const status = (hp: number) => ({ current_hp: hp, max_hp: 28, temp_hp: 0, is_conscious: true });
    getCharacterCombatStatusMock.mockResolvedValueOnce(status(28));
    const { result, unmount } = renderHook(() => useCombatHP('character-1'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current?.current_hp).toBe(28);

    // The foe's hit: the engine publishes the combat state; the poll has not come round yet.
    getCharacterCombatStatusMock.mockResolvedValueOnce(status(23));
    await act(async () => {
      window.dispatchEvent(new CustomEvent('combat-state-updated'));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(getCharacterCombatStatusMock).toHaveBeenCalledTimes(2);
    expect(result.current?.current_hp).toBe(23);
    unmount();
  });
});

/**
 * #2133: the panels showed the HP from before the hit. The event is one the server published in a
 * stubbed fight (`publishCombatState` after an ape hit the hero for 2: 32 to 30), with only the
 * board removed.
 */
describe('useCombatHP does not lag one hit behind (#2133)', () => {
  const heroId = combatStateUpdated.combat.participants[0].characterId ?? '';
  const status = (hp: number) => ({ current_hp: hp, max_hp: 32, temp_hp: 0, is_conscious: true });
  let replies: Array<{ resolve: (value: unknown) => void; reject: (error: Error) => void }>;

  beforeEach(() => {
    vi.clearAllMocks();
    replies = [];
    getCharacterCombatStatusMock.mockImplementation(
      () => new Promise((resolve, reject) => replies.push({ resolve, reject })),
    );
  });

  const reply = (index: number, hp: number): Promise<void> =>
    act(async () => replies[index].resolve(status(hp)));
  const publish = (detail?: unknown): Promise<void> =>
    act(async () => {
      window.dispatchEvent(new CustomEvent('combat-state-updated', { detail }));
    });

  it('shows the HP the event carries before any request answers', async () => {
    const { result, unmount } = renderHook(() => useCombatHP(heroId));
    await reply(0, 32);
    expect(result.current?.current_hp).toBe(32);

    await publish(combatStateUpdated);

    expect(result.current).toEqual(status(30));
    unmount();
  });

  it('keeps the hit when a read from before it lands late, or fails late', async () => {
    const { result, unmount } = renderHook(() => useCombatHP(heroId));
    await publish();
    await publish(combatStateUpdated);

    await reply(0, 32);
    expect(result.current?.current_hp).toBe(30);
    await act(async () => replies[1].reject(new Error('flaky network')));
    expect(result.current?.current_hp).toBe(30);
    unmount();
  });

  it('keeps the newer of two reads that answer out of order', async () => {
    const { result, unmount } = renderHook(() => useCombatHP(heroId));
    await publish();

    await reply(1, 30);
    await reply(0, 32);

    expect(result.current?.current_hp).toBe(30);
    unmount();
  });

  it('asks the server when the event is about a fight without this character', async () => {
    const { result, unmount } = renderHook(() => useCombatHP('another-character'));
    await publish(combatStateUpdated);

    expect(getCharacterCombatStatusMock).toHaveBeenCalledTimes(2);
    expect(result.current).toBeNull();
    unmount();
  });
});
