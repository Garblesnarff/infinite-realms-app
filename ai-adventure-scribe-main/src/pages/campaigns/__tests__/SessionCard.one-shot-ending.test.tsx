/**
 * #1856: a finished one-shot's card offers "View the ending" and opens that session's end screen.
 * Other campaigns keep "Continue Session", which creates a continuation session.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { viewSessionEnding } from '../continue-or-resume-session';
import SessionCard, { type SessionListItem } from '../SessionCard';

const finished: SessionListItem = {
  id: 's-finished',
  session_number: 1,
  status: 'completed',
  start_time: '2026-09-01T12:00:00Z',
  end_time: '2026-09-01T13:00:00Z',
  summary: 'The gate of Harrowmere held, and the bell fell silent.',
  current_scene_description: 'The gate of Harrowmere.',
  turn_count: 40,
  created_at: '2026-09-01T12:00:00Z',
  character: { id: 'c1', name: 'Hark' },
};

describe('SessionCard: a finished one-shot shows its ending (#1856)', () => {
  it('shows View the ending for a completed one-shot and calls only the ending handler', () => {
    const onContinue = vi.fn();
    const onViewEnding = vi.fn();
    render(
      <SessionCard
        session={finished}
        displaySessionNumber={1}
        expired={false}
        onContinue={onContinue}
        isOneShot
        onViewEnding={onViewEnding}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Continue Session' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View the ending' }));
    expect(onViewEnding).toHaveBeenCalledTimes(1);
    expect(onViewEnding).toHaveBeenCalledWith(finished);
    expect(onContinue).not.toHaveBeenCalled();
  });

  it('keeps Continue Session for a completed session of a campaign that is not a one-shot', () => {
    const onContinue = vi.fn();
    const onViewEnding = vi.fn();
    render(
      <SessionCard
        session={finished}
        displaySessionNumber={1}
        expired={false}
        onContinue={onContinue}
        isOneShot={false}
        onViewEnding={onViewEnding}
      />,
    );

    expect(screen.queryByRole('button', { name: 'View the ending' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Continue Session' }));
    expect(onContinue).toHaveBeenCalledTimes(1);
    expect(onViewEnding).not.toHaveBeenCalled();
  });
});

describe('viewSessionEnding (#1856)', () => {
  it('navigates to the session end screen and never creates a session', () => {
    const navigate = vi.fn();
    viewSessionEnding({ session: finished, campaignId: 'camp-1', navigate });
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith('/app/game/camp-1?character=c1&session=s-finished');
  });
});
