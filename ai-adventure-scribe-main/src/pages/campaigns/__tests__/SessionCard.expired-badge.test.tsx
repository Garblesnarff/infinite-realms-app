/**
 * #210 QA-011: the Sessions tab and the Overview agree about an old active session. Since #2326 both
 * open it: a story has no expiry, so the card never says Expired.
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import SessionCard, { type SessionListItem } from '../SessionCard';

const DAY = 24 * 60 * 60 * 1000;
const session: SessionListItem = {
  id: 's1',
  session_number: 1,
  status: 'active',
  start_time: '2026-09-01T12:00:00Z',
  end_time: null,
  summary: null,
  current_scene_description: null,
  turn_count: 3,
  created_at: '2026-09-01T12:00:00Z',
  character: { id: 'c1', name: 'Hark' },
};

describe('SessionCard status badge (#210 QA-011)', () => {
  it('an old active session reads Active, resumes, and says when it was played last', () => {
    const played = new Date(Date.now() - 12 * DAY).toISOString();
    render(
      <SessionCard
        session={{ ...session, updated_at: played }}
        displaySessionNumber={1}
        onContinue={vi.fn()}
      />,
    );
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.queryByText(/expired/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resume Session' })).toBeInTheDocument();
    expect(screen.getByText(/Last played 12 days ago/)).toBeInTheDocument();
  });

  it('still shows Active for a live active session', () => {
    render(<SessionCard session={session} displaySessionNumber={1} onContinue={vi.fn()} />);
    expect(screen.getByText('Active')).toBeInTheDocument();
  });
});
