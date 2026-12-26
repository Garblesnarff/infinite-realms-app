/**
 * #2344: the save of a turn never sends the summary, which marks a one-shot as finished.
 * Real hook and real sanitizer; only the network is replaced. The same bodies go through the real
 * route in server-bun `stale-session-save-2344.real-db.test.ts`.
 */
import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import { turnSave } from '../../../../shared/test-fixtures/stale-session-save-2344';
import { sanitizeSessionPatch, type ExtendedGameSession } from '../session-utils';
import { useSessionManagement } from '../use-session-management';

import { userDataApi } from '@/services/user-data-api';

vi.mock('@/services/user-data-api', () => ({ userDataApi: { updateSession: vi.fn() } }));

/** `GET /v1/sessions/:id` before the ending: no summary, and an offer that is still open. */
const session = {
  id: 'session',
  campaign_id: 'campaign',
  character_id: 'hero',
  session_number: 1,
  status: 'active',
  end_time: null,
  summary: null,
  session_notes: null,
  current_scene_description: 'The kitchen.',
  turn_count: 4,
  campaign_version: 2,
  session_state: { combatLog: [], combatEntryPending: { actorKey: 'dutch pellam' } },
} as unknown as ExtendedGameSession;

const saves = vi.mocked(userDataApi.updateSession);
beforeEach(() => {
  saves.mockReset();
  saves.mockImplementation(async (_id, body) => ({ ...session, ...body }));
});

const useSession = () => {
  const [data, setData] = useState<ExtendedGameSession | null>(session);
  const { updateGameSessionState } = useSessionManagement({
    setSessionData: setData,
    setSessionState: () => undefined,
    sessionStateRef: { current: 'active' },
    mountedRef: { current: true },
    toastRef: { current: vi.fn() },
  } as unknown as Parameters<typeof useSessionManagement>[0]);
  return { data, save: updateGameSessionState };
};

it('sends the save of a turn without the summary', async () => {
  const { result } = renderHook(useSession);
  await act(() =>
    result.current.save((prev) => ({ ...prev, turn_count: (prev.turn_count || 0) + 1 })),
  );
  expect(saves.mock.calls).toEqual([['session', turnSave({ ...session })]]);
  expect(saves.mock.lastCall?.[1]).not.toHaveProperty('summary');
  expect(result.current.data?.turn_count).toBe(5);
});

it('never sends a summary, which only the server writes', () => {
  expect(sanitizeSessionPatch({ summary: null, turn_count: 5 } as never)).toEqual({
    sanitized: { turn_count: 5 },
    removed: ['summary'],
  });
});
