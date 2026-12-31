/* eslint-disable @typescript-eslint/no-explicit-any */
import { renderHook, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { useSessionInitialization } from '../use-session-initialization';

import type { SessionListApiRow } from '../../../../shared/session-list-contract';

import { userDataApi } from '@/services/user-data-api';

// use-session-initialization.ts (src/hooks/game-session/use-session-initialization.ts)
// no longer queries Supabase directly - it now resolves sessions through
// userDataApi.getSession()/listSessions()/createSession() (real fetch() calls to the
// Bun server, see src/services/user-data-api.ts), so the mock target was updated to
// match. Note the IDOR check that used to be a `.eq('campaign_id', ...).eq('character_id', ...)`
// filter is still enforced in-app: the hook fetches by id alone and then verifies
// `candidate.campaign_id === campaignId && candidate.character_id === characterId`
// before trusting the session (see lines ~146-151 of the source).
vi.mock('@/services/user-data-api', () => ({
  userDataApi: {
    getSession: vi.fn(),
    // #1669: no resumable sessions by default, so a hero continues silently as before.
    listResumableSessions: vi.fn().mockResolvedValue([]),
    listSessions: vi.fn(),
    createSession: vi.fn(),
    fetchSessionFallenState: vi.fn(),
    fetchSessionCompletionState: vi.fn(),
  },
}));

// Mock Logger
vi.mock('@/lib/logger', () => ({
  default: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
  },
}));

const sessionListRow = (overrides: Partial<SessionListApiRow> = {}): SessionListApiRow => ({
  id: 'sess-1',
  campaign_id: 'camp-123',
  character_id: 'char-456',
  session_number: 1,
  start_time: new Date().toISOString(),
  end_time: null,
  status: 'active',
  current_scene_description: null,
  summary: null,
  session_notes: null,
  turn_count: 0,
  session_state: null,
  starter_campaign_id: null,
  campaign_version: null,
  ruleset: null,
  created_at: null,
  updated_at: null,
  character: null,
  session_chronicles: [],
  ...overrides,
});

describe('useSessionInitialization', () => {
  const mockSetSessionData = vi.fn();
  const mockSetSessionState = vi.fn();
  const mockCreateGameSession = vi.fn();
  const mockToast = vi.fn();
  const mockMountedRef = { current: true };

  const defaultProps = {
    campaignId: 'camp-123',
    characterId: 'char-456',
    setSessionData: mockSetSessionData,
    setSessionState: mockSetSessionState,
    createGameSession: mockCreateGameSession,
    toast: mockToast,
    mountedRef: mockMountedRef,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockMountedRef.current = true;

    // Default userDataApi mock behavior: no existing sessions found.
    vi.mocked(userDataApi.listSessions).mockResolvedValue([]);
    // #2517: nobody has fallen unless a test says so.
    vi.mocked(userDataApi.fetchSessionFallenState).mockResolvedValue(null);
    // #2320: a read that fails now stops, so the mock answers as the route does: not completed.
    vi.mocked(userDataApi.fetchSessionCompletionState).mockResolvedValue(null);
  });

  it.each([true, false])(
    'a hero who may not enter this campaign on Free: the plan text, no error (#2314), new=%s',
    async (forceNew) => {
      mockCreateGameSession.mockRejectedValue(
        Object.assign(new Error('no'), { status: 403, payload: { code: 'LEGEND_REQUIRED' } }),
      );
      renderHook(() => useSessionInitialization({ ...defaultProps, forceNew }));

      await waitFor(() => expect(mockSetSessionState).toHaveBeenLastCalledWith('legend_required'));
      expect(mockToast).not.toHaveBeenCalled();
      expect(mockCreateGameSession).toHaveBeenCalledTimes(1);
    },
  );

  it('a dead hero: the reason, no error and no second try (#2326)', async () => {
    mockCreateGameSession.mockRejectedValue(
      Object.assign(new Error('no'), { status: 409, payload: { code: 'HERO_FALLEN' } }),
    );
    renderHook(() => useSessionInitialization(defaultProps));

    await waitFor(() => expect(mockSetSessionState).toHaveBeenLastCalledWith('hero_fallen'));
    expect(mockToast).not.toHaveBeenCalled();
    expect(mockCreateGameSession).toHaveBeenCalledTimes(1);
  });

  it('opens the running session that was played last (#2326)', async () => {
    // The default start is "now", which would decide the order by the millisecond.
    const running = { status: 'active', start_time: '2025-12-01T00:00:00Z' };
    const rows = [
      sessionListRow({ ...running, id: 'made-last', updated_at: '2026-01-01T00:00:00Z' }),
      sessionListRow({ ...running, id: 'played-last', updated_at: '2026-06-01T00:00:00Z' }),
    ];
    vi.mocked(userDataApi.listSessions).mockResolvedValue(rows);
    renderHook(() => useSessionInitialization(defaultProps));

    await waitFor(() => expect(mockSetSessionData).toHaveBeenCalledWith(rows[1]));
  });

  it('should set state to idle if campaignId or characterId is missing', () => {
    renderHook(() =>
      useSessionInitialization({
        ...defaultProps,
        campaignId: undefined,
      }),
    );

    expect(mockSetSessionState).toHaveBeenCalledWith('idle');
  });

  it('should create a new session if forceNew is true', async () => {
    mockCreateGameSession.mockResolvedValue('new-sess-id');

    renderHook(() =>
      useSessionInitialization({
        ...defaultProps,
        forceNew: true,
      }),
    );

    await waitFor(() => {
      expect(mockCreateGameSession).toHaveBeenCalledWith('camp-123', 'char-456');
    });
  });

  // Regression test for: refreshing the page (URL still has ?new=true) created a
  // second session instead of resuming the one just created, because nothing ever
  // told the caller to strip the forceNew param from the URL. See
  // onForceNewSessionCreated in use-session-initialization.ts.
  it('should invoke onForceNewSessionCreated after a forceNew session is created, so the caller can strip the URL param', async () => {
    mockCreateGameSession.mockResolvedValue('new-sess-id');
    const mockOnForceNewSessionCreated = vi.fn();

    renderHook(() =>
      useSessionInitialization({
        ...defaultProps,
        forceNew: true,
        onForceNewSessionCreated: mockOnForceNewSessionCreated,
      }),
    );

    await waitFor(() => {
      expect(mockOnForceNewSessionCreated).toHaveBeenCalledTimes(1);
    });
  });

  it('should NOT invoke onForceNewSessionCreated when session creation fails in the forceNew path', async () => {
    mockCreateGameSession.mockResolvedValue(null);
    const mockOnForceNewSessionCreated = vi.fn();

    renderHook(() =>
      useSessionInitialization({
        ...defaultProps,
        forceNew: true,
        onForceNewSessionCreated: mockOnForceNewSessionCreated,
      }),
    );

    await waitFor(() => {
      expect(mockSetSessionState).toHaveBeenCalledWith('error');
    });
    expect(mockOnForceNewSessionCreated).not.toHaveBeenCalled();
  });

  // Regression test: with forceNew absent (i.e. the param was stripped after refresh)
  // and an active session already on record, the hook must take the resume path
  // rather than creating a new session.
  it('should resume the active session when forceNew is absent, even though a session was just force-created', async () => {
    const mockSessions = [
      { id: 'sess-1', status: 'active', start_time: new Date().toISOString() },
    ] as any;
    vi.mocked(userDataApi.listSessions).mockResolvedValue(mockSessions);
    const mockOnForceNewSessionCreated = vi.fn();

    renderHook(() =>
      useSessionInitialization({
        ...defaultProps,
        forceNew: false,
        onForceNewSessionCreated: mockOnForceNewSessionCreated,
      }),
    );

    await waitFor(() => {
      expect(mockSetSessionData).toHaveBeenCalledWith(mockSessions[0]);
      expect(mockSetSessionState).toHaveBeenCalledWith('active');
    });
    expect(mockCreateGameSession).not.toHaveBeenCalled();
    expect(mockOnForceNewSessionCreated).not.toHaveBeenCalled();
  });

  it('should load a specific session if specificSessionId is provided', async () => {
    // Source verifies campaign_id/character_id match in-app (IDOR guard), so the
    // mocked session must include the matching ids for the fetch to be trusted.
    const mockSession = {
      id: 'specific-id',
      status: 'active',
      campaign_id: 'camp-123',
      character_id: 'char-456',
    };
    vi.mocked(userDataApi.getSession).mockResolvedValue(mockSession);

    renderHook(() =>
      useSessionInitialization({
        ...defaultProps,
        specificSessionId: 'specific-id',
      }),
    );

    await waitFor(() => {
      expect(mockSetSessionData).toHaveBeenCalledWith(mockSession);
      expect(mockSetSessionState).toHaveBeenCalledWith('active');
    });
  });

  it('should show an error, and not start or search for another session, when the named session cannot be loaded (#1669)', async () => {
    // Return error for specific session load
    vi.mocked(userDataApi.getSession).mockRejectedValueOnce(new Error('Not found'));

    mockCreateGameSession.mockResolvedValue('new-id');

    renderHook(() =>
      useSessionInitialization({
        ...defaultProps,
        specificSessionId: 'specific-id',
      }),
    );

    await waitFor(() => {
      expect(mockSetSessionState).toHaveBeenCalledWith('error');
    });
    expect(mockCreateGameSession).not.toHaveBeenCalled();
    expect(userDataApi.listSessions).not.toHaveBeenCalled();
  });

  it('should resume an active session', async () => {
    const mockSessions = [
      sessionListRow({ id: 'sess-1', status: 'active', start_time: new Date().toISOString() }),
    ];
    vi.mocked(userDataApi.listSessions).mockResolvedValue(mockSessions);

    renderHook(() => useSessionInitialization(defaultProps));

    await waitFor(() => {
      expect(mockSetSessionData).toHaveBeenCalledWith(mockSessions[0]);
      expect(mockSetSessionState).toHaveBeenCalledWith('active');
    });
  });

  it('should open an old active session and never replace it (#2326)', async () => {
    const mockSessions = [
      sessionListRow({ id: 'sess-old', status: 'active', start_time: '2020-01-01' }),
      sessionListRow({ id: 'sess-done', status: 'completed', start_time: '2026-01-01' }),
    ];
    vi.mocked(userDataApi.listSessions).mockResolvedValue(mockSessions);

    renderHook(() => useSessionInitialization(defaultProps));

    await waitFor(() => {
      expect(mockSetSessionData).toHaveBeenCalledWith(mockSessions[0]);
      expect(mockSetSessionState).toHaveBeenCalledWith('active');
    });
    expect(vi.mocked(userDataApi.createSession)).not.toHaveBeenCalled();
    expect(mockCreateGameSession).not.toHaveBeenCalled();
  });

  it('should continue from last completed session', async () => {
    const mockSessions = [
      sessionListRow({
        id: 'sess-old',
        status: 'completed',
        session_number: 1,
        current_scene_description: 'Scene',
      }),
    ];
    // First call: fetch existing
    vi.mocked(userDataApi.listSessions).mockResolvedValueOnce(mockSessions);

    const newSession = { id: 'sess-new', status: 'active', session_number: 2 };
    // Second call: create continuation session
    vi.mocked(userDataApi.createSession).mockResolvedValueOnce(newSession);

    renderHook(() => useSessionInitialization(defaultProps));

    await waitFor(() => {
      expect(mockSetSessionData).toHaveBeenCalledWith(newSession);
      expect(mockSetSessionState).toHaveBeenCalledWith('active');
    });
  });

  // #1669: a hero with sessions that can be resumed is offered the choice; nothing is created.
  it('offers the session choice instead of a silent continuation when the hero has resumable sessions (#1669)', async () => {
    vi.mocked(userDataApi.listSessions).mockResolvedValueOnce([
      sessionListRow({ id: 'sess-old', status: 'completed', session_number: 1 }),
    ]);
    vi.mocked(userDataApi.listResumableSessions).mockResolvedValueOnce([
      { id: 'sess-old', session_number: 1 },
    ]);

    renderHook(() => useSessionInitialization(defaultProps));

    await waitFor(() => {
      expect(mockSetSessionState).toHaveBeenCalledWith('choosing');
    });
    expect(userDataApi.createSession).not.toHaveBeenCalled();
  });

  // #1669: "Start new session" comes back with continueNew, which skips the choice and creates
  // the continuation exactly as before.
  it('continueNew skips the choice and creates the continuation (#1669)', async () => {
    vi.mocked(userDataApi.listSessions).mockResolvedValueOnce([
      sessionListRow({ id: 'sess-old', status: 'completed', session_number: 1 }),
    ]);
    const newSession = { id: 'sess-new', status: 'active', session_number: 2 };
    vi.mocked(userDataApi.createSession).mockResolvedValueOnce(newSession);

    renderHook(() => useSessionInitialization({ ...defaultProps, continueNew: true }));

    await waitFor(() => {
      expect(mockSetSessionData).toHaveBeenCalledWith(newSession);
      expect(mockSetSessionState).toHaveBeenCalledWith('active');
    });
    expect(userDataApi.listResumableSessions).not.toHaveBeenCalled();
  });

  // #2517: since the death fix, the session a character dies in is completed
  // server-side. Reloading the game URL without ?session= must resume THAT
  // session — creating a continuation would leave the end state reading an
  // empty session and "Read the story so far" blank (run D2's reload repro).
  it('#2517: resumes the session the character fell in instead of creating a new one', async () => {
    const mockSessions = [
      sessionListRow({
        id: 'sess-dead',
        status: 'completed',
        session_number: 1,
        current_scene_description: 'Scene',
      }),
    ];
    vi.mocked(userDataApi.listSessions).mockResolvedValueOnce(mockSessions);
    // Follows the real producer: fetchSessionFallenState reads the session's
    // character_stats.vital_state from the session load payload.
    vi.mocked(userDataApi.fetchSessionFallenState).mockResolvedValue({
      characterId: 'char-456',
      characterName: 'The Scholar',
      campaignId: 'camp-123',
      campaignName: 'Abyssal Descent',
      starterCampaignId: null,
      diedAt: '2026-10-02T14:51:00.000Z',
    });

    renderHook(() => useSessionInitialization(defaultProps));

    await waitFor(() => {
      expect(mockSetSessionData).toHaveBeenCalledWith(mockSessions[0]);
      expect(mockSetSessionState).toHaveBeenCalledWith('active');
    });
    expect(vi.mocked(userDataApi.fetchSessionFallenState)).toHaveBeenCalledWith('sess-dead');
    expect(userDataApi.createSession).not.toHaveBeenCalled();
    expect(mockCreateGameSession).not.toHaveBeenCalled();
  });

  // #2320: this asserted the fault: a session created here closes the running story.
  it('stops, and creates nothing, when the existing sessions cannot be read (#2320)', async () => {
    vi.mocked(userDataApi.listSessions).mockRejectedValue(new Error('DB error'));
    mockCreateGameSession.mockResolvedValue('new-id');

    renderHook(() => useSessionInitialization(defaultProps));

    await waitFor(() => {
      expect(mockSetSessionState).toHaveBeenCalledWith('error');
    });
    expect(mockCreateGameSession).not.toHaveBeenCalled();
    expect(userDataApi.createSession).not.toHaveBeenCalled();
  });

  it('should handle error during continuation creation', async () => {
    const mockSessions = [sessionListRow({ id: 'sess-old', status: 'completed' })];
    vi.mocked(userDataApi.listSessions).mockResolvedValueOnce(mockSessions);
    vi.mocked(userDataApi.createSession).mockRejectedValueOnce(new Error('Insert failed'));

    renderHook(() => useSessionInitialization(defaultProps));

    await waitFor(() => {
      expect(mockSetSessionState).toHaveBeenCalledWith('error');
      expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }));
    });
  });

  it('should abort initialization on unmount', async () => {
    const { unmount } = renderHook(() => useSessionInitialization(defaultProps));
    unmount();
    // Verification of internal refs or AbortController is difficult but ensure no further state changes
    expect(mockSetSessionData).not.toHaveBeenCalled();
  });

  it('should handle general catch block errors', async () => {
    // With no existing sessions, the "no existing sessions found" branch calls the
    // createGameSession prop directly and it is NOT wrapped in an inner try/catch (see
    // src/hooks/game-session/use-session-initialization.ts, ~line 280), so a rejection
    // there propagates up to the hook's outer catch block - unlike the old test, which
    // simulated a synchronous supabase.from() throw.
    vi.mocked(userDataApi.listSessions).mockResolvedValue([]);
    mockCreateGameSession.mockRejectedValue(new Error('Unexpected error'));

    renderHook(() => useSessionInitialization(defaultProps));

    await waitFor(() => {
      expect(mockSetSessionState).toHaveBeenCalledWith('error');
      expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Error' }));
    });
  });

  it('should handle unmounted state in async operations', async () => {
    vi.mocked(userDataApi.listSessions).mockImplementation(async () => {
      mockMountedRef.current = false;
      return [];
    });

    renderHook(() => useSessionInitialization(defaultProps));

    await waitFor(() => {
      // Should not call state setters if unmounted
      expect(mockSetSessionData).not.toHaveBeenCalled();
    });
  });
});
