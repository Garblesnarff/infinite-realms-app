/** #2320: the exact body of the one save. `session-messages-initial-greeting.test.ts` posts it. */
import { renderHook } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import {
  PREVIOUSLY_ON_IDS,
  previouslyOnMessage,
  previouslyOnWireBody,
} from '../../../shared/test-fixtures/continuation-session-init-save';
import {
  INITIAL_GREETING_IDS,
  initialGreetingMessage,
  initialGreetingWireBody,
} from '../../../shared/test-fixtures/initial-greeting-save';
import { useOpeningSave } from '../use-opening-save';

import { userDataApi } from '@/services/user-data-api';

test('a later session saves its recap and its opening scene in one request', async () => {
  const save = vi.spyOn(userDataApi, 'saveSessionMessages').mockResolvedValue({ messages: [] });
  const sendMessage = vi.fn(async () => undefined);
  const { result } = renderHook(() =>
    useOpeningSave({
      sessionId: 'session-1',
      messages: [],
      messagesLoading: false,
      character: null,
      campaign: null,
      sendMessage,
      onMemoryCreated: async () => {},
    }),
  );

  await result.current.saveOpening(previouslyOnMessage(PREVIOUSLY_ON_IDS[0]));
  expect(save).not.toHaveBeenCalled();
  await result.current.saveOpening(initialGreetingMessage(INITIAL_GREETING_IDS[0]));

  expect(save.mock.calls).toEqual([
    [
      'session-1',
      [
        previouslyOnWireBody(PREVIOUSLY_ON_IDS[0]),
        initialGreetingWireBody(INITIAL_GREETING_IDS[0]),
      ],
    ],
  ]);
  // Shown, and not saved a second time.
  expect(sendMessage.mock.calls).toEqual([
    [expect.objectContaining({ id: PREVIOUSLY_ON_IDS[0], persist: false })],
    [expect.objectContaining({ id: INITIAL_GREETING_IDS[0], persist: false })],
  ]);
});
