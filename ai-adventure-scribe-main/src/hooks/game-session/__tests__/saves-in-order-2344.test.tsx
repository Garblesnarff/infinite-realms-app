/**
 * #2344: each save of the page reaches the server, in the order of the calls. The real session hooks
 * and the real API client; only the network is replaced, by a server that keeps one row.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  SAVE_AFTER_REFUSED_SAVES,
  turnSaveOfSession,
} from '../../../../shared/test-fixtures/saves-in-order-2344';

import type { ExtendedGameSession } from '../session-utils';

import { useGameSession } from '@/hooks/use-game-session';

type Row = Record<string, unknown>;

const ROW = {
  id: 'session',
  campaign_id: 'camp',
  character_id: 'hero',
  session_number: 1,
  status: 'active',
  end_time: null,
  session_notes: 'Old notes.',
  current_scene_description: 'The kitchen.',
  turn_count: 4,
  session_state: { combatLog: [] },
};

const server = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  bodies: [] as Array<Record<string, unknown>>,
  /** What the next saves get, in order. No entry: the save is taken at once. */
  answers: [] as Array<number | 'offline' | Promise<void>>,
}));
vi.mock('@/infrastructure/api/rest-client', async (original) => ({
  ...(await original<object>()),
  fetchWithAuth: async (_path: string, init: { method?: string; body?: string } = {}) => {
    if (init.method !== 'PATCH') return new Response(JSON.stringify([server.row]));
    const body = JSON.parse(init.body ?? '{}');
    server.bodies.push(body);
    const answer = server.answers.shift();
    if (answer === 'offline') throw new TypeError('Failed to fetch');
    if (typeof answer === 'number') return new Response('{"error":"No"}', { status: answer });
    // The server takes a save when it answers, so two saves on the way can land in any order.
    await answer;
    server.row = { ...server.row, ...body };
    return new Response(JSON.stringify(server.row));
  },
}));
vi.mock('@/lib/auth-gate', async (original) => ({
  ...(await original<object>()),
  waitForAuth: async () => undefined,
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/lib/logger', () => {
  const logger = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  return { default: logger, logger };
});

const open = async () => {
  const view = renderHook(() => useGameSession('camp', 'hero'), { wrapper: StrictMode });
  await waitFor(() => expect(view.result.current.sessionState).toBe('active'));
  return { ...view, save: view.result.current.updateGameSessionState };
};
type Session = ExtendedGameSession;
const turn =
  (by = 1) =>
  (prev: Session) => ({ ...prev, turn_count: (prev.turn_count ?? 0) + by });
const scene = (text: string) => (prev: Session) => ({ ...prev, current_scene_description: text });
const held = () => {
  let release = (): void => undefined;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
};
const settle = (): Promise<void> =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

describe('the saves of the page (#2344)', () => {
  beforeEach(() => {
    server.row = { ...ROW };
    server.bodies = [];
    server.answers = [];
    toast.mockReset();
  });

  it('sends both of two saves in the same render, in order', async () => {
    const { result, save } = await open();
    await act(async () => {
      await Promise.all([save(turn()), save(scene('The yard.'))]);
    });
    expect(server.bodies).toHaveLength(2);
    expect(server.row).toMatchObject({ turn_count: 5, current_scene_description: 'The yard.' });
    expect(result.current.sessionData).toMatchObject(server.row);
  });

  it('counts both of two turns in the same render', async () => {
    const { save } = await open();
    await act(async () => {
      await Promise.all([save(turn()), save(turn())]);
    });
    expect(server.bodies.map((body) => body.turn_count)).toEqual([5, 6]);
    expect(server.row.turn_count).toBe(6);
  });

  it('sends a save in the same render as another write of the session', async () => {
    const { result, save } = await open();
    await act(async () => {
      result.current.setSessionData({ ...ROW, session_notes: 'Read again.' } as never);
      await save(turn());
    });
    expect(server.row).toMatchObject({ turn_count: 5, session_notes: 'Read again.' });
  });

  it('sends the first save after the session is loaded', async () => {
    const { save } = await open();
    await act(() => save({ session_notes: 'New notes.' }));
    expect(server.bodies).toEqual([{ session_notes: 'New notes.' }]);
  });

  it('keeps the order when a save starts while another one is on the way', async () => {
    const first = held();
    server.answers = [first.promise];
    const { result, save } = await open();
    await act(async () => void save({ session_notes: 'First.' }));
    await act(async () => void save({ session_notes: 'Second.' }));
    expect(server.bodies).toHaveLength(1);
    first.release();
    await settle();
    expect(server.bodies.map((body) => body.session_notes)).toEqual(['First.', 'Second.']);
    expect(server.row.session_notes).toBe('Second.');
    expect(result.current.sessionData?.session_notes).toBe('Second.');
  });

  it('does not lose a change to the answer of the save before it', async () => {
    const [first, second] = [held(), held()];
    server.answers = [first.promise, second.promise];
    const { result, save } = await open();
    await act(async () => void save(turn()));
    await act(async () => void save({ session_notes: 'New notes.' }));
    first.release();
    await settle();
    // The notes are still on their way. The next save takes them along, and the screen shows them.
    expect(result.current.sessionData?.session_notes).toBe('New notes.');
    await act(async () => void save(scene('The yard.')));
    second.release();
    await settle();
    expect(server.row).toMatchObject({
      turn_count: 5,
      session_notes: 'New notes.',
      current_scene_description: 'The yard.',
    });
  });

  it.each([429, 503, 'offline'] as const)(
    'sends the change of a save refused with %s with the next save',
    async (refusal) => {
      server.answers = [refusal, refusal];
      const { result, save } = await open();
      await act(() => save(turn()));
      await act(() => save(scene('The yard.')));
      expect(toast).toHaveBeenCalledTimes(2);
      expect(server.row).toEqual(ROW);

      // A save of the notes alone has no other field on main.
      await act(() => save({ session_notes: 'New notes.' }));
      expect(server.bodies[2]).toEqual(SAVE_AFTER_REFUSED_SAVES);
      expect(server.row).toMatchObject(SAVE_AFTER_REFUSED_SAVES);
      expect(result.current.sessionData).toMatchObject(SAVE_AFTER_REFUSED_SAVES);

      // Once taken, it is not sent again.
      await act(() => save({ session_notes: 'Later.' }));
      expect(server.bodies[3]).toEqual({ session_notes: 'Later.' });
    },
  );

  it('sends the change of a refused save with one that already waits', async () => {
    const first = held();
    server.answers = [first.promise.then(() => Promise.reject(new TypeError('Failed to fetch')))];
    const { save } = await open();
    await act(async () => void save(turn()));
    await act(async () => void save({ session_notes: 'New notes.' }));
    first.release();
    await settle();
    expect(server.row).toMatchObject({ turn_count: 5, session_notes: 'New notes.' });
  });

  it('does not add a change that the server will never take to the next save', async () => {
    server.answers = [422];
    const { save } = await open();
    await act(() => save({ session_notes: 'Too long.' }));
    await act(() => save({ current_scene_description: 'The yard.' }));
    expect(server.bodies[1]).toEqual({ current_scene_description: 'The yard.' });
  });

  it('stops to carry a change once the server says that it will never take it', async () => {
    server.answers = [503, 422];
    const { save } = await open();
    await act(() => save({ session_notes: 'Too long.' }));
    await act(() => save({ session_notes: 'Too long.' }));
    await act(() => save({ current_scene_description: 'The yard.' }));
    expect(server.bodies[2]).toEqual({ current_scene_description: 'The yard.' });
  });

  it('sends a waiting save when the page is left', async () => {
    const first = held();
    server.answers = [first.promise];
    const { save, unmount } = await open();
    await act(async () => void save(turn()));
    await act(async () => void save({ session_notes: 'Last words.' }));
    unmount();
    first.release();
    await settle();
    expect(server.row).toMatchObject({ turn_count: 5, session_notes: 'Last words.' });
    expect(toast).not.toHaveBeenCalled();
  });

  // These two are the same on main. There, React keeps a save only after a render with no news.
  it('sends the body of main: the whole session, without the fields of the server', async () => {
    const { save, rerender } = await open();
    rerender();
    await act(() => save(turn()));
    expect(server.bodies).toEqual([turnSaveOfSession(ROW)]);
    expect(server.bodies[0]).toMatchObject({ turn_count: 5, session_state: { combatLog: [] } });
  });

  it.each([false, true])('counts five turns as five, saves together: %s', async (together) => {
    const { save, rerender } = await open();
    for (let played = 0; played < 5; played += 1) {
      // The server counts each stored message too (session-message-service.ts); the save corrects it.
      const stored = (): Row =>
        (server.row = { ...server.row, turn_count: +server.row.turn_count! + 1 });
      stored();
      rerender();
      await act(() => save(turn()));
      stored();
      rerender();
      const last = save(scene(`Scene ${played}.`));
      if (!together) await act(() => last);
    }
    await settle();
    expect(server.row).toMatchObject({ turn_count: 9, current_scene_description: 'Scene 4.' });
  });
});
