/**
 * #1669: the choice a hero gets before a new session would start by itself. Start new session
 * goes to the game with the continue flag (no session is created here). Resume session lists this
 * hero's resumable sessions, newest first, with no raw ids, and resumes the one chosen.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EndedSessionChoice, lastSceneLine } from '../EndedSessionChoice';

import { UserDataApiRequestError, userDataApi } from '@/services/user-data-api';

const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useNavigate: () => navigate,
}));
vi.mock('@/services/user-data-api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  userDataApi: {
    listResumableSessions: vi.fn(),
    resumeSession: vi.fn(),
  },
}));

const rows = [
  {
    id: 'sess-one',
    session_number: 1,
    end_time: '2026-11-01T10:00:00Z',
    current_scene_description: 'The first gate.\nThe party waits.',
  },
  {
    id: 'sess-two',
    session_number: 2,
    end_time: '2026-11-10T10:00:00Z',
    current_scene_description: 'The gate of Harrowmere.',
  },
];

const renderChoice = (overrides: Partial<Parameters<typeof EndedSessionChoice>[0]> = {}) =>
  render(
    <EndedSessionChoice
      campaignId="camp-1"
      characterId="char-1"
      starterCampaignId={null}
      {...overrides}
    />,
  );

describe('EndedSessionChoice (#1669)', () => {
  let assign: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    assign = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, assign },
    });
  });

  it('offers Continue campaign, Resume session, and Start new session as three separate choices', async () => {
    vi.mocked(userDataApi.listResumableSessions).mockResolvedValue(rows);
    renderChoice();
    expect(screen.getByRole('button', { name: 'Continue campaign' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resume session' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start new session' })).toBeInTheDocument();
    expect(
      screen.getByText(/“Continue campaign” goes on with the story from the last scene\./),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /“Start new session” starts the adventure from scratch as a new game; your old games are kept\./,
      ),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(userDataApi.listResumableSessions).toHaveBeenCalledWith('camp-1', 'char-1'),
    );
  });

  it('Continue campaign goes to the game with the continue flag and creates nothing here', async () => {
    vi.mocked(userDataApi.listResumableSessions).mockResolvedValue(rows);
    renderChoice({ starterCampaignId: 'starter-1' });
    fireEvent.click(screen.getByRole('button', { name: 'Continue campaign' }));
    expect(navigate).toHaveBeenCalledWith(
      '/app/game/camp-1?character=char-1&continue=1&starterCampaign=starter-1',
    );
    expect(userDataApi.resumeSession).not.toHaveBeenCalled();
  });

  it('Start new session goes to the game with new=true to start from scratch', async () => {
    vi.mocked(userDataApi.listResumableSessions).mockResolvedValue(rows);
    renderChoice({ starterCampaignId: 'starter-1' });
    fireEvent.click(screen.getByRole('button', { name: 'Start new session' }));
    expect(navigate).toHaveBeenCalledWith(
      '/app/game/camp-1?character=char-1&new=true&starterCampaign=starter-1',
    );
    expect(userDataApi.resumeSession).not.toHaveBeenCalled();
  });

  it('with nothing to resume, Resume session is disabled and says why', async () => {
    vi.mocked(userDataApi.listResumableSessions).mockResolvedValue([]);
    renderChoice();
    expect(await screen.findByText('No session to resume')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resume session' })).toBeDisabled();
  });

  it('lists the resumable sessions newest first, with no raw ids, and resumes the one chosen', async () => {
    vi.mocked(userDataApi.listResumableSessions).mockResolvedValue(rows);
    vi.mocked(userDataApi.resumeSession).mockResolvedValue({ id: 'sess-two', status: 'active' });
    renderChoice();

    fireEvent.click(await screen.findByRole('button', { name: 'Resume session' }));
    const list = screen.getByRole('list', { name: 'Sessions to resume' });
    const items = list.querySelectorAll('li');
    expect(items[0].textContent).toContain('Session 2');
    expect(items[1].textContent).toContain('Session 1');
    expect(items[0].textContent).toContain('The gate of Harrowmere.');
    // The first session's last scene line is the second line of its text.
    expect(items[1].textContent).toContain('The party waits.');
    expect(screen.queryByText(/sess-/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Resume session 2' }));
    await waitFor(() => expect(userDataApi.resumeSession).toHaveBeenCalledWith('sess-two'));
    expect(assign).toHaveBeenCalledWith('/app/game/camp-1?character=char-1&session=sess-two');
  });

  it('#1691: opening the list moves keyboard focus to the list', async () => {
    vi.mocked(userDataApi.listResumableSessions).mockResolvedValue(rows);
    renderChoice();
    fireEvent.click(await screen.findByRole('button', { name: 'Resume session' }));
    expect(screen.getByRole('list', { name: 'Sessions to resume' })).toHaveFocus();
  });

  it('#1691: the list has a capped height and scrolls, so a long list is not a very long page', async () => {
    vi.mocked(userDataApi.listResumableSessions).mockResolvedValue(rows);
    renderChoice();
    fireEvent.click(await screen.findByRole('button', { name: 'Resume session' }));
    const list = screen.getByRole('list', { name: 'Sessions to resume' });
    expect(list).toHaveClass('max-h-[60vh]', 'overflow-y-auto');
  });

  it.each<[string, Error, string]>([
    [
      'the server refuses it: the sentence of the server',
      new UserDataApiRequestError('This hero has fallen. Start a new session instead. (409)', 409, {
        error: 'This hero has fallen. Start a new session instead.',
      }),
      'This hero has fallen. Start a new session instead.',
    ],
    [
      'the server fails: no words of the program',
      new UserDataApiRequestError('Failed to resume session (500)', 500, {
        error: 'Failed to resume session',
      }),
      'We could not open that session. Please try again.',
    ],
    [
      'no connection',
      new TypeError('Failed to fetch'),
      'We could not open that session. Please try again.',
    ],
  ])('#2320: a session cannot be resumed, %s', async (_name, error, words) => {
    vi.mocked(userDataApi.listResumableSessions).mockResolvedValue(rows);
    vi.mocked(userDataApi.resumeSession).mockRejectedValue(error);
    renderChoice();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Resume session' })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Resume session' }));
    fireEvent.click(screen.getByRole('button', { name: 'Resume session 2' }));
    expect((await screen.findByRole('alert')).textContent).toBe(words);
  });

  it('#2320: a list that cannot be loaded says so in plain words, and a new session can start', async () => {
    vi.mocked(userDataApi.listResumableSessions).mockRejectedValue(
      new UserDataApiRequestError('Internal Server Error (500)', 500, {}),
    );
    renderChoice();
    expect(await screen.findByText(/^We could not load this hero’s sessions\./)).toBeVisible();
    expect(screen.queryByText(/Internal Server Error/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Continue campaign' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Start new session' })).toBeEnabled();
  });

  it('a missing hero shows an error line, not a silent stop', () => {
    renderChoice({ characterId: null });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'This link has no hero. Pick a hero first.',
    );
    expect(screen.queryByRole('button', { name: 'Continue campaign' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start new session' })).not.toBeInTheDocument();
    expect(userDataApi.listResumableSessions).not.toHaveBeenCalled();
  });
});

describe('lastSceneLine', () => {
  it('takes the last non-empty line and removes asset tags', () => {
    expect(lastSceneLine('one\n\nthe last line  ')).toBe('the last line');
    expect(lastSceneLine(null)).toBe('No scene recorded');
  });
});
