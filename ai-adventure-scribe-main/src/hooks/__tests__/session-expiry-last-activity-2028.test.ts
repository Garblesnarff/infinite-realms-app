import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useGameSession } from '../use-game-session';

vi.mock('@/lib/auth-gate', () => ({ waitForAuth: vi.fn() }));
vi.mock('@/services/auth/TokenService', () => ({
  getAuthHeaders: vi.fn(() => ({ Authorization: 'Bearer access-token' })),
  loadCachedSession: vi.fn(),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { waitForAuth } from '@/lib/auth-gate';
import { loadCachedSession } from '@/services/auth/TokenService';

/**
 * #2028 measured a 7-day expiry from the last activity. #2326 took the expiry away: a running story
 * is opened, however old it is, and an open tab never closes it. This drives the real useGameSession, its
 * real initialization and management hooks and the real userDataApi; only fetch is stubbed.
 */
const DAY = 24 * 60 * 60 * 1000;
/** The old periodic check ran each 15 minutes. */
const QUARTER = 15 * 60 * 1000;
/** Longer than each old limit: 7 days on Free, 182 on Legend. */
const LONG_AGO = 200 * DAY;
const NOW = new Date('2026-12-14T12:00:00Z').getTime();
const CAMPAIGN = 'camp-2028';
const CHARACTER = 'char-2028';

type Row = Record<string, unknown>;
const sessionRow = (overrides: Row): Row => ({
  id: 'sess-2028',
  campaign_id: CAMPAIGN,
  character_id: CHARACTER,
  session_number: 1,
  status: 'active',
  start_time: new Date(NOW - 47 * DAY).toISOString(),
  end_time: null,
  summary: null,
  turn_count: 12,
  created_at: new Date(NOW - 47 * DAY).toISOString(),
  ...overrides,
});

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

describe('a running story has no expiry (#2028, #2326)', () => {
  const fetchMock = vi.fn();
  let server: { row: Row; resumable: Row[] };

  const completeCalls = () =>
    fetchMock.mock.calls.filter(([url]) => String(url).includes('/complete'));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(NOW);
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(waitForAuth).mockResolvedValue(undefined);
    vi.mocked(loadCachedSession).mockReturnValue({ access_token: 'access-token' } as never);
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/complete')) {
        server.row = { ...server.row, status: 'completed', end_time: new Date().toISOString() };
        server.resumable = [server.row];
        return json(server.row);
      }
      if (url.includes('/resumable')) return json(server.resumable);
      if (url.includes('/context')) {
        return json({ ...server.row, campaign: { id: CAMPAIGN }, character: {} });
      }
      if (url.includes('/messages')) return json({ messages: [] });
      if (url.includes('/v1/sessions?')) return json([server.row]);
      if (
        url.includes(`/v1/sessions/${server.row.id}`) &&
        (!init?.method || init.method === 'GET')
      ) {
        return json(server.row);
      }
      throw new Error(`unexpected fetch ${init?.method ?? 'GET'} ${url}`);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const flush = async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  };

  it('a session that began 47 days ago and was resumed now stays open through the periodic check', async () => {
    // Resume (SessionService.resumeSession) sets updated_at to now and leaves start_time.
    server = { row: sessionRow({ updated_at: new Date(NOW).toISOString() }), resumable: [] };

    const { result } = renderHook(() => useGameSession(CAMPAIGN, CHARACTER, false, 'sess-2028'));
    await act(flush);
    expect(result.current.sessionState).toBe('active');

    // An hour of play: four periodic checks.
    for (let tick = 0; tick < 4; tick += 1) {
      await act(async () => {
        vi.advanceTimersByTime(QUARTER);
        await flush();
      });
    }

    expect(completeCalls()).toHaveLength(0);
    expect(result.current.sessionState).toBe('active');
    expect(result.current.sessionData?.status).toBe('active');
  });

  it('a long game whose in-memory copy looks idle is kept open when the server row shows play', async () => {
    // Loaded 8 days ago and played since: the server's updated_at moved, the copy in memory did not.
    server = {
      row: sessionRow({ updated_at: new Date(NOW - 8 * DAY).toISOString() }),
      resumable: [],
    };
    const { result } = renderHook(() => useGameSession(CAMPAIGN, CHARACTER, false, 'sess-2028'));
    await act(flush);
    expect(result.current.sessionState).toBe('active');

    server.row = { ...server.row, updated_at: new Date(NOW - 60_000).toISOString() };
    await act(async () => {
      vi.advanceTimersByTime(QUARTER);
      await flush();
    });

    expect(completeCalls()).toHaveLength(0);
    expect(result.current.sessionState).toBe('active');
  });

  it('an open tab does not close a session that nobody played for 200 days', async () => {
    server = {
      row: sessionRow({ updated_at: new Date(NOW - LONG_AGO).toISOString() }),
      resumable: [],
    };
    const { result } = renderHook(() => useGameSession(CAMPAIGN, CHARACTER, false, 'sess-2028'));
    await act(flush);

    await act(async () => {
      vi.advanceTimersByTime(QUARTER);
      await flush();
    });

    expect(completeCalls()).toHaveLength(0);
    expect(result.current.sessionState).toBe('active');
  });

  it('reopening the game without a session id keeps a resumed 47-day-old session active', async () => {
    // A reload or a later open goes through the session list, not ?session=.
    server = {
      row: sessionRow({ updated_at: new Date(NOW - 60_000).toISOString() }),
      resumable: [],
    };

    const { result } = renderHook(() => useGameSession(CAMPAIGN, CHARACTER));
    await act(flush);

    expect(completeCalls()).toHaveLength(0);
    expect(result.current.sessionState).toBe('active');
    expect(result.current.sessionData?.id).toBe('sess-2028');
  });

  it('opening the game after 200 days opens the same session: nothing is closed or made', async () => {
    server = {
      row: sessionRow({ updated_at: new Date(NOW - LONG_AGO).toISOString() }),
      resumable: [],
    };

    const { result } = renderHook(() => useGameSession(CAMPAIGN, CHARACTER));
    await act(flush);

    expect(result.current.sessionState).toBe('active');
    expect(result.current.sessionData?.id).toBe('sess-2028');
    expect(fetchMock.mock.calls.filter(([, init]) => (init?.method ?? 'GET') !== 'GET')).toEqual(
      [],
    );
  });
});
