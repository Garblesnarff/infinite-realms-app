/** #2354: beside Retry a player can report the failed turn, and the report names his session. */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatInput } from '../ChatInput';

const fetchWithAuth = vi.hoisted(() =>
  vi.fn(async (_path: string, _init?: RequestInit) => new Response('{}', { status: 201 })),
);
vi.mock('@/infrastructure/api/rest-client', () => ({ fetchWithAuth }));
vi.mock('@/contexts/AuthContext', () => ({ useOptionalAuth: () => ({ user: { id: 'user-1' } }) }));

const composer = (sendError?: string) =>
  render(
    <ChatInput
      sessionId="s-1"
      onSendMessage={vi.fn()}
      isDisabled={false}
      sendError={sendError}
      onRetry={vi.fn()}
    />,
  );

describe('"Report this" beside Retry (#2354)', () => {
  beforeEach(() => window.history.replaceState(null, '', '/app/game/camp-7'));

  it('sends the report with the session of the game', async () => {
    composer('The DM did not respond in time. Your message is still here.');
    await userEvent.click(screen.getByRole('button', { name: 'Report this' }));
    await userEvent.type(screen.getByLabelText('Your feedback'), 'No reply came.');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Thanks.'));

    const post = fetchWithAuth.mock.calls.find(([path]) => path === '/v1/feedback');
    expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({
      message: 'No reply came.',
      page: '/app/game/camp-7',
      sessionId: 's-1',
    });
  });

  it('is not there when nothing failed', () => {
    composer();
    expect(screen.queryByRole('button', { name: 'Report this' })).toBeNull();
  });
});
