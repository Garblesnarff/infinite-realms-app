/** #2137: the chips on an Explore card are words the player reads: 14 px on a phone. */
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { BoxedCampaign } from '../BoxedCampaign';

import { PublicExploreCard } from '@/features/explore/PublicExploreCard';

const campaign = {
  id: 'f',
  slug: 'the-eternal-feast',
  title: 'The Eternal Feast',
  premise: 'A restaurant between worlds.',
  genre: ['intrigue', 'mystery', 'horror'],
  difficulty: 'hard',
  level_range: '1-12',
  estimated_sessions: '35',
  cover_image_url: null,
};

describe('Explore card chips on a phone (#2137)', () => {
  it('are 14 px under 701 px', () => {
    render(
      <MemoryRouter>
        <BoxedCampaign campaign={campaign as never} index={0} />
      </MemoryRouter>,
    );

    for (const text of ['intrigue', 'mystery', '+1', 'Hard']) {
      expect(screen.getByText(text)).toHaveClass('max-[700px]:text-sm');
    }
    expect(screen.getByText(/dice roll targets start/)).toHaveClass('max-[700px]:text-sm');
  });

  it('are 14 px and may take a second row on the signed-out card', () => {
    render(
      <MemoryRouter>
        <PublicExploreCard
          campaign={
            {
              ...campaign,
              genre: ['intrigue', 'mystery', 'horror'],
              levelRange: '1-12',
              estimatedSessions: '35',
              coverImageUrl: null,
            } as never
          }
        />
      </MemoryRouter>,
    );

    for (const text of ['intrigue', 'mystery', '+1', 'Hard']) {
      expect(screen.getByText(text)).toHaveClass('max-[700px]:text-sm');
    }
    expect(screen.getByText('intrigue').parentElement).toHaveClass('max-[700px]:flex-wrap');
  });
});
