/**
 * #1691: the "Resume is off" reason on an ended session must not show while the resumable list is
 * still loading. It shows only once the list has loaded and the hero has an active session.
 */
import { render, screen } from '@testing-library/react';
import { format } from 'date-fns';
import { describe, expect, it, vi } from 'vitest';

import { CampaignSessionsContent } from '../CampaignSessionsContent';

import type { SessionListItem } from '../SessionCard';

const REASON = 'Resume is off: this hero already has an active session in this adventure.';

const activeSession: SessionListItem = {
  id: 's-active',
  session_number: 2,
  status: 'active',
  start_time: '2026-09-02T12:00:00Z',
  end_time: null,
  summary: null,
  current_scene_description: 'The gate of Harrowmere.',
  turn_count: 1,
  created_at: '2026-09-02T12:00:00Z',
  character: { id: 'c1', name: 'Hark' },
};

const endedSession: SessionListItem = {
  ...activeSession,
  id: 's-ended',
  session_number: 1,
  status: 'completed',
  end_time: '2026-09-01T13:00:00Z',
};

const renderContent = (
  resumableIds: ReadonlySet<string> | undefined,
  sessions = [activeSession, endedSession],
): ReturnType<typeof render> =>
  render(
    <CampaignSessionsContent
      isLoading={false}
      error={null}
      sessions={sessions}
      openStartSession={vi.fn()}
      isSessionExpired={() => false}
      handleContinue={vi.fn()}
      continuingId={null}
      onViewChronicle={vi.fn()}
      onGenerateChronicle={vi.fn()}
      resumableIds={resumableIds}
      onResume={vi.fn()}
      resumingId={null}
      isFetchingNextPage={false}
      fetchNextPage={vi.fn()}
    />,
  );

describe('CampaignSessionsContent: Resume is off reason (#1691)', () => {
  it('does not show the Resume is off reason while the resumable list is still loading', () => {
    renderContent(undefined);
    expect(screen.queryByText(REASON)).not.toBeInTheDocument();
  });

  it('shows the Resume is off reason once the list has loaded and the hero has an active session', () => {
    renderContent(new Set<string>());
    expect(screen.getByText(REASON)).toBeInTheDocument();
  });
});

it('shows a repeated session ID once and renders turn counts and the exact start date', () => {
  const session = { ...activeSession, display_session_number: 18 };
  const previous = { ...endedSession, turn_count: 2, display_session_number: 17 };
  renderContent(undefined, [session, { ...session }, previous]);

  expect(screen.getAllByText('Session 18')).toHaveLength(1);
  expect(screen.getByText('Session 17')).toBeInTheDocument();
  expect(screen.getByText('• 1 turn')).toBeInTheDocument();
  expect(screen.getByText('• 2 turns')).toBeInTheDocument();
  expect(
    screen.getAllByText(`Started ${format(new Date(activeSession.start_time!), 'PPP p')}`)[0],
  ).toHaveAttribute('datetime', activeSession.start_time);
  expect(screen.queryByText(/^Started .*ago/)).not.toBeInTheDocument();
});
