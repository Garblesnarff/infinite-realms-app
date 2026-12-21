import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  RETEST_Z_BROWSER_POST_BODY,
  RETEST_Z_NARRATION,
} from '../../../../shared/test-fixtures/journal-retest-z';
import { useMemoryCreation } from '../useMemoryCreation';

import { userDataApi } from '@/services/user-data-api';

// The real classifier runs (processContent is not mocked); only the network call is replaced, so
// the body captured below is the body the browser would POST to /v1/memories.
vi.mock('@/services/user-data-api', () => ({
  userDataApi: { createMemories: vi.fn() },
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

/**
 * #2079: the browser classifier typed narration as a place by keyword ("door", "road", "path") and
 * the hook stored it as typed. The hook now stores the type the Journal's rule gives the text.
 */
describe('useMemoryCreation stores a type that fits the text (#2079)', () => {
  const sessionId = 'session-write-type';
  const sent: Array<Record<string, unknown>> = [];

  const wrapper = ({ children }: { children: React.ReactNode }): JSX.Element => (
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}
    >
      {children}
    </QueryClientProvider>
  );

  const extract = async (message: string): Promise<Array<Record<string, unknown>>> => {
    sent.length = 0;
    const { result } = renderHook(() => useMemoryCreation(sessionId), { wrapper });
    await act(async () => {
      await result.current.extractMemories(message);
    });
    return [...sent];
  };

  beforeEach(() => {
    vi.mocked(userDataApi.createMemories).mockImplementation(async (records) => {
      sent.push(...(records as Array<Record<string, unknown>>));
      return [{ id: 'row-1', ...records[0] }];
    });
  });

  it('sends the narration piece as atmosphere, not location, with the same importance', async () => {
    const bodies = await extract(RETEST_Z_NARRATION);
    expect(bodies).toEqual([{ ...RETEST_Z_BROWSER_POST_BODY, session_id: sessionId }]);
  });

  it('keeps a named place a location', async () => {
    const bodies = await extract(
      'Old Leeds Manor, a gray farmhouse at the end of the Sconce road, stands dark.',
    );
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ type: 'location' });
  });

  it('keeps a piece the keyword types as something else as it was typed', async () => {
    const bodies = await extract(
      "Wet ferns brush at your boots, and the ruts beneath them are deep with black water from the night's rain.",
    );
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ type: 'general' });
  });
});
