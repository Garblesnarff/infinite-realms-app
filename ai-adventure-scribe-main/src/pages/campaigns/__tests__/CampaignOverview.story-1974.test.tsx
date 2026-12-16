import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import CampaignOverview from '../CampaignOverview';

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: [], isLoading: false }),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ userPlan: 'free' }) }));
vi.mock('@/services/user-data-api', () => ({ userDataApi: {} }));

/** The pre-#2011 ingest cut a starter copy kept: the first 497 characters and "...". */
const OLD_COPY =
  `${'The rope gave way behind them, so the only way out is through. '.repeat(8)}Inspired by The Descent, D`
    .slice(-497)
    .replace(/^\s/, 'T') // the ingest trimmed the premise, so the cut never starts with a space
    .concat('...');

// #1974: the in-app campaign page showed a starter copy's stored premise as is,
// "…Inspired by The Descent, D...", cut in a word. It now uses wholePremise.
describe('CampaignOverview story text (#1974)', () => {
  it('ends an old starter copy at its last whole sentence', () => {
    expect(OLD_COPY).toHaveLength(500);
    render(
      <MemoryRouter initialEntries={['/app/campaigns/camp-1']}>
        <Routes>
          <Route
            path="/app/campaigns/:id"
            element={<CampaignOverview campaign={{ id: 'camp-1', description: OLD_COPY }} />}
          />
        </Routes>
      </MemoryRouter>,
    );
    const story = screen.getByText(/only way out is through\.$/);
    expect(story.textContent).not.toContain('Inspired by');
    expect(story.textContent).not.toMatch(/D\.\.\.$/);
  });
});
