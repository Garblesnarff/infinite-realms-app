import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CampaignCompleteEndState } from '../CompletionScreen';
import { FallenEndState } from '../DeathScreen';

import type { RenderResult } from '@testing-library/react';

import { readLegendGoal } from '@/features/own-hero/legend-goal';

// #2373: the end screens name the chronicle, say how far it is, and lead to it.

vi.mock('@/services/user-data-api', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  userDataApi: { adventureGains: async () => ({ xp: 0, gold: 0, items: [] }) },
}));

type Chronicle = {
  id?: string;
  status: string;
  chapterTitle?: string | null;
  chronicleText?: string;
  illustrationUrl?: string;
};
const auth = vi.hoisted(() => ({ user: { id: 'u1' }, userPlan: null as string | null }));
vi.mock('@/contexts/AuthContext', () => ({ useOptionalAuth: () => auth }));

const state = vi.hoisted(() => ({
  data: null as null | Chronicle,
  asked: [] as string[],
  mutate: vi.fn(),
}));

const share = vi.hoisted(() => vi.fn());
vi.mock('@/infrastructure/api/rest-client', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  fetchWithAuth: async (path: string, options?: { method?: string }) =>
    path.includes('/chronicles/')
      ? share(path, options?.method)
      : Response.json({ subscriptionId: null, status: 'none' }),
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
    auth.userPlan = null;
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

  // #2393: a chronicle that was written on Free is the short one: it has no title.
  describe('the short chronicle', () => {
    const SHORT = { status: 'ready', chapterTitle: null, chronicleText: 'The bell was quiet.' };
    const read = (plan: string | null): void => {
      auth.userPlan = plan;
      state.data = SHORT;
      complete();
      fireEvent.click(screen.getByRole('button', { name: /Read the chronicle/ }));
      expect(screen.getByText('The bell was quiet.')).toBeInTheDocument();
    };

    it('says to a Free player that there is a full one, and keeps the way back to it', () => {
      read('free');
      expect(screen.queryByRole('button', { name: /full chronicle/ })).toBeNull();
      expect(
        screen.getByText(
          'This is the short chronicle. Legend writes the whole tale, with a picture and a link that you can share.',
        ),
      ).toBeInTheDocument();
      // One offer on a screen: the one for his hero is on the other page.
      fireEvent.click(screen.getByRole('link', { name: 'See the Legend plan' }));
      expect(readLegendGoal('u1')).toEqual({ path: '/#chronicle', label: 'Go to your chronicle' });
    });

    it.each(['pro', 'tester'])(
      'lets a %s player write the full one, once for each press',
      (plan) => {
        read(plan);
        expect(screen.queryByText(/See the Legend plan/)).toBeNull();
        expect(state.mutate).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Write the full chronicle' }));
        expect(state.mutate).toHaveBeenCalledTimes(1);
        expect(state.mutate).toHaveBeenCalledWith({ sessionId: 'session-1' });
      },
    );

    it('offers neither while the plan is not known', () => {
      read(null);
      expect(screen.queryByText(/full chronicle|Legend/)).toBeNull();
    });

    it('has no such button under the full one', () => {
      auth.userPlan = 'pro';
      state.data = { ...SHORT, chapterTitle: 'The Last Bell' };
      complete();
      fireEvent.click(screen.getByRole('button', { name: /Read the chronicle/ }));
      expect(screen.queryByRole('button', { name: /Write/ })).toBeNull();
    });

    it('gives the link that Legend sells under the full one, and only to a Legend', async () => {
      const writeText = vi.fn(async () => undefined);
      Object.assign(navigator, { clipboard: { writeText } });
      share.mockResolvedValue(Response.json({ shareToken: 'tok', shareEnabled: true }));
      state.data = { ...SHORT, id: 'c1', chapterTitle: 'The Last Bell' };
      auth.userPlan = 'pro';
      complete();
      fireEvent.click(screen.getByRole('button', { name: /Read the chronicle/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Share this chronicle' }));
      expect(await screen.findByText('Link copied!')).toBeInTheDocument();
      expect(share).toHaveBeenCalledWith('/v1/chronicles/c1/share', 'POST');
      expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/chronicle/tok`);
      cleanup();

      auth.userPlan = 'free';
      complete();
      fireEvent.click(screen.getByRole('button', { name: /Read the chronicle/ }));
      expect(screen.queryByRole('button', { name: /Share/ })).toBeNull();
    });

    it('has no link under the short one', () => {
      read('pro');
      expect(screen.queryByRole('button', { name: /Share/ })).toBeNull();
    });

    it('stays readable when the full one could not be written', () => {
      auth.userPlan = 'pro';
      state.data = { ...SHORT, status: 'failed' };
      complete();
      fireEvent.click(screen.getByRole('button', { name: /could not be written/ }));
      expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
      expect(screen.getByText('The bell was quiet.')).toBeInTheDocument();
    });

    it('is open at once on the way back from the plan page', () => {
      state.data = SHORT;
      window.history.replaceState(null, '', '#chronicle');
      render(
        <MemoryRouter>
          <CampaignCompleteEndState chooseHeroHref="/x" sessionId="session-1" />
        </MemoryRouter>,
      );
      expect(screen.getByText('The bell was quiet.')).toBeInTheDocument();
      window.history.replaceState(null, '', '/');
    });
  });
});
