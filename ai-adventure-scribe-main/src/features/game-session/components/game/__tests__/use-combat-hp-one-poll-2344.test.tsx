/**
 * #2344: the page shows the hero's HP in five places. They share one read, and it repeats only
 * while a fight runs. Before, each had its own 5 s timer, in a fight or not, and a Free player's
 * open page used up his 60 requests a minute.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { getStatus } = vi.hoisted(() => ({ getStatus: vi.fn() }));
vi.mock('@/services/user-data-api', () => ({
  userDataApi: { getCharacterCombatStatus: getStatus },
}));

import { useCombatHP } from '../use-combat-hp';

const status = (hp: number) => ({ current_hp: hp, max_hp: 28, temp_hp: 0, is_conscious: true });
const PLACES = 5;
let unmountAll: () => void = () => undefined;

const openPage = (encounterId: string | null = null) => {
  const places = Array.from({ length: PLACES }, () =>
    renderHook(({ fight }) => useCombatHP('hero', fight), { initialProps: { fight: encounterId } }),
  );
  unmountAll = () => places.forEach((place) => place.unmount());
  return {
    shown: () => places.map((place) => place.result.current?.current_hp ?? null),
    fight: (id: string | null) => places.forEach((place) => place.rerender({ fight: id })),
  };
};
const pass = (ms: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const send = (name: string): Promise<void> =>
  act(async () => {
    window.dispatchEvent(new CustomEvent(name));
    await vi.advanceTimersByTimeAsync(0);
  });

beforeEach(() => {
  vi.useFakeTimers();
  getStatus.mockReset();
  getStatus.mockResolvedValue(null);
});
afterEach(() => {
  unmountAll();
  vi.useRealTimers();
});

it('sends one request in a minute from an idle page', async () => {
  const page = openPage();
  await pass(60_000);
  expect(getStatus).toHaveBeenCalledTimes(1);
  expect(page.shown()).toEqual(Array(PLACES).fill(null));
});

it('sends one request each 5 s in a fight, and every place shows the answer', async () => {
  getStatus.mockResolvedValue(status(28));
  const page = openPage('fight');
  await pass(0);
  getStatus.mockResolvedValue(status(9));
  await pass(59_999);
  expect(getStatus).toHaveBeenCalledTimes(12);
  expect(page.shown()).toEqual(Array(PLACES).fill(9));
});

it('reads at once when a fight starts and when it ends, and then stops', async () => {
  const page = openPage();
  await pass(30_000);
  expect(getStatus).toHaveBeenCalledTimes(1);

  getStatus.mockResolvedValue(status(28));
  page.fight('fight');
  await pass(0);
  expect(getStatus).toHaveBeenCalledTimes(2);
  expect(page.shown()).toEqual(Array(PLACES).fill(28));
  await pass(5_000);
  expect(getStatus).toHaveBeenCalledTimes(3);

  getStatus.mockResolvedValue(null);
  page.fight(null);
  await pass(0);
  expect(getStatus).toHaveBeenCalledTimes(4);
  expect(page.shown()).toEqual(Array(PLACES).fill(null));
  await pass(60_000);
  expect(getStatus).toHaveBeenCalledTimes(4);
});

it('finds a fight that a story turn or a socket drop hid from the page', async () => {
  const page = openPage();
  await pass(0);
  await send('character-state-updated');
  expect(getStatus).toHaveBeenCalledTimes(2);
  getStatus.mockResolvedValue(status(12));
  await send('session-socket-reconnected');
  expect(getStatus).toHaveBeenCalledTimes(3);
  expect(page.shown()).toEqual(Array(PLACES).fill(12));
  // The server says that a fight runs, so the poll is on although the page has no encounter yet.
  await pass(5_000);
  expect(getStatus).toHaveBeenCalledTimes(4);
});

it('stops when the last place closes, and asks again when the page opens again', async () => {
  getStatus.mockResolvedValue(status(28));
  openPage('fight');
  await pass(0);
  unmountAll();
  await pass(60_000);
  expect(getStatus).toHaveBeenCalledTimes(1);

  getStatus.mockResolvedValue(status(7));
  const page = openPage('fight');
  expect(page.shown()).toEqual(Array(PLACES).fill(null));
  await pass(0);
  expect(page.shown()).toEqual(Array(PLACES).fill(7));
});
