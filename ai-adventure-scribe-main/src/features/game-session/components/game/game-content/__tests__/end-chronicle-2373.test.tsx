import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CampaignCompleteEndState } from '../CompletionScreen';
import { FallenEndState } from '../DeathScreen';

import type { RenderResult } from '@testing-library/react';

// #2373: the end screens name the chronicle, say how far it is, and lead to it.

vi.mock('@/services/user-data-api', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  userDataApi: { adventureGains: async () => ({ xp: 0, gold: 0, items: [] }) },
}));

type Chronicle = {
  status: string;
  chapterTitle?: string | null;
  chronicleText?: string;
  illustrationUrl?: string;
};
const state = vi.hoisted(() => ({
  data: null as null | Chronicle,
  asked: [] as string[],
  mutate: vi.fn(),
}));

vi.mock('@/infrastructure/api', () => ({
  trpc: {
    useUtils: () => ({ chronicles: { getBySessionId: { invalidate: vi.fn() } } }),
    chronicles: {
      getBySessionId: {
        useQuery: ({ sessionId }: { sessionId: string }) => {
          state.asked.push(sessionId);
          return { data: state.data, isLoading: false };
        },
      },
      generate: {
        useMutation: () => ({ mutate: state.mutate, isPending: false, isError: false }),
      },
    },
  },
}));

const complete = (): RenderResult =>
  render(
    <MemoryRouter>
      <CampaignCompleteEndState
        characterName="Ilse"
        campaignName="Twelve Bells"
        chooseHeroHref="/x"
        experience={50}
        storyContent={<p>the log</p>}
        sessionId="session-1"
      />
    </MemoryRouter>,
  );

describe('the chronicle on the end screen (#2373)', () => {
  beforeEach(() => {
    state.data = null;
    state.asked = [];
    state.mutate.mockReset();
  });

  it('says that it is being written', () => {
    state.data = { status: 'generating' };
    complete();
    expect(state.asked).toContain('session-1');
    expect(screen.getByTestId('end-screen-chronicle')).toHaveTextContent(
      'The chronicle of this story is being written…',
    );
    expect(screen.queryByRole('button', { name: /chronicle/i })).not.toBeInTheDocument();
  });

  it('names it when it is ready, opens it, and comes back', () => {
    state.data = {
      status: 'ready',
      chapterTitle: 'The Last Bell',
      chronicleText: 'The hero stopped the bell.',
      illustrationUrl: 'https://pictures.example.test/bell.png',
    };
    complete();
    fireEvent.click(screen.getByRole('button', { name: /Read the chronicle.*The Last Bell/ }));
    expect(screen.getByRole('heading', { name: 'The Last Bell' })).toBeInTheDocument();
    expect(screen.getByText('The hero stopped the bell.')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Illustration for The Last Bell' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('heading', { name: 'Adventure complete' })).toBeInTheDocument();
  });

  it('says when it could not be written, and the page behind it tries again', () => {
    state.data = { status: 'failed' };
    complete();
    fireEvent.click(screen.getByRole('button', { name: /The chronicle could not be written/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(state.mutate).toHaveBeenCalledWith({ sessionId: 'session-1' });
  });

  it('offers to write one when there is none (a free player)', () => {
    complete();
    fireEvent.click(screen.getByRole('button', { name: /Write the chronicle/ }));
    expect(state.mutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Write the chronicle' }));
    expect(state.mutate).toHaveBeenCalledWith({ sessionId: 'session-1' });
  });

  it.each([
    ['none', /Write the chronicle/, 'Write the chronicle'],
    ['failed', /The chronicle could not be written/, 'Try again'],
  ])('does not offer a chapter from before the end as its chronicle (%s)', (older, way, button) => {
    state.data = {
      status: 'ready',
      chapterTitle: 'An Old Chapter',
      chronicleText: 'The road was long.',
      olderThanEnd: older,
    };
    complete();
    expect(screen.queryByText(/An Old Chapter/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: way }));
    expect(screen.queryByText('The road was long.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: button }));
    expect(state.mutate).toHaveBeenCalledWith({ sessionId: 'session-1' });
    // It can still be read, under its own name.
    fireEvent.click(
      screen.getByRole('button', { name: 'Read the earlier chapter: An Old Chapter' }),
    );
    expect(screen.getByText('The road was long.')).toBeInTheDocument();
  });

  it('is on the screen of a fallen hero too', () => {
    state.data = { status: 'ready', chapterTitle: 'The Fall of Ilse', chronicleText: 'She fell.' };
    render(
      <MemoryRouter>
        <FallenEndState
          characterName="Ilse"
          chooseHeroHref="/x"
          storyContent={<p>the log</p>}
          sessionId="session-1"
        />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Read the chronicle.*The Fall of Ilse/ }));
    expect(screen.getByText('She fell.')).toBeInTheDocument();
  });
});
