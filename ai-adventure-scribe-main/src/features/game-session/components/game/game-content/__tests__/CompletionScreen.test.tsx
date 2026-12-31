import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CampaignCompleteEndState } from '../CompletionScreen';

import type { RenderResult } from '@testing-library/react';

import { CharacterProvider, useCharacter } from '@/contexts/CharacterContext';

const adventureGains = vi.hoisted(() => vi.fn());
vi.mock('@/services/user-data-api', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  userDataApi: { adventureGains },
}));

// #2373: the chronicle has its own test (end-chronicle-2373).
vi.mock('../StoryChronicle', () => ({ ChronicleWay: () => null, StoryChronicle: () => null }));

// #1020: when the server completes the session at the campaign's ending, the
// completion end state replaces the game screen — a page state, not a
// dismissible overlay, like the fallen end state. "Read the full story"
// opens the read-only log INSIDE the end state; there is no way back to a
// live composer from it, because the session is complete.

const SUMMARY = 'The party chose the Sunken Temple landing as the Clock filled.';

const renderEndState = (props: {
  characterName?: string | null;
  campaignName?: string | null;
  summary?: string | null;
  chooseHeroHref?: string;
  chooseHeroPending?: boolean;
  storyContent?: React.ReactNode;
  experience?: number | null;
}): RenderResult =>
  render(
    <MemoryRouter>
      <CampaignCompleteEndState
        characterName={props.characterName}
        campaignName={props.campaignName}
        summary={props.summary}
        chooseHeroHref={props.chooseHeroHref ?? '/app/characters/create?campaign=camp-1'}
        chooseHeroPending={props.chooseHeroPending}
        storyContent={props.storyContent}
        experience={props.experience}
      />
    </MemoryRouter>,
  );

describe('CampaignCompleteEndState (#1020)', () => {
  it('renders the completion state with the character and campaign names', () => {
    renderEndState({ characterName: 'Tavo Brejo', campaignName: "The Gardener's Heir" });

    expect(screen.getByTestId('completion-screen')).toBeInTheDocument();
    expect(screen.getByText('Adventure complete')).toBeInTheDocument();
    expect(screen.getByText(/Tavo Brejo has finished The Gardener's Heir/)).toBeInTheDocument();
  });

  it('falls back to generic names when character and campaign are missing', () => {
    renderEndState({ characterName: null, campaignName: null });

    expect(screen.getByText(/Your character has finished this campaign/)).toBeInTheDocument();
  });

  it('shows the ending summary the server stored', () => {
    renderEndState({ characterName: 'Tavo Brejo', summary: SUMMARY });

    expect(screen.getByTestId('completion-screen-summary')).toHaveTextContent(SUMMARY);
  });

  it('shows no summary block when the completion carried none', () => {
    renderEndState({ characterName: 'Tavo Brejo', summary: null });

    expect(screen.queryByTestId('completion-screen-summary')).not.toBeInTheDocument();
  });

  it('offers clear choices: choose a new hero, explore campaigns, read the story', () => {
    renderEndState({
      characterName: 'Tavo Brejo',
      campaignName: "The Gardener's Heir",
      storyContent: <p>The log</p>,
    });

    expect(screen.getByTestId('completion-screen-new-character')).toHaveTextContent(
      'Begin again with a new hero',
    );
    expect(screen.getByTestId('completion-screen-explore')).toHaveTextContent(
      'Explore other campaigns',
    );
    expect(screen.getByTestId('completion-screen-read-story')).toHaveTextContent(
      'Read the full story',
    );
  });

  it('disables "Choose a new hero" while the hero-pick route is still resolving', () => {
    renderEndState({ characterName: 'Tavo Brejo', chooseHeroPending: true });

    expect(screen.getByTestId('completion-screen-new-character')).toBeDisabled();
  });

  it('reads the story inside the end state and returns to the end state', () => {
    renderEndState({ characterName: 'Tavo Brejo', storyContent: <p>The log</p> });

    fireEvent.click(screen.getByTestId('completion-screen-read-story'));

    expect(screen.getByTestId('completion-screen-story')).toBeInTheDocument();
    expect(screen.getByText('The log')).toBeInTheDocument();
    expect(screen.queryByTestId('completion-screen')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('completion-screen-story-back'));

    expect(screen.getByTestId('completion-screen')).toBeInTheDocument();
  });

  it("the phone's Back leaves the story for the end page, and the next Back leaves (#2402)", async () => {
    window.history.pushState({ idx: 1 }, '', '/app/campaigns');
    window.history.pushState({ idx: 2 }, '', '/app/game/1');
    renderEndState({ characterName: 'Tavo Brejo', storyContent: <p>The log</p> });

    for (const close of [
      () => window.history.back(),
      () => fireEvent.click(screen.getByTestId('completion-screen-story-back')),
    ]) {
      fireEvent.click(screen.getByTestId('completion-screen-read-story'));
      close();
      expect(await screen.findByTestId('completion-screen')).toBeInTheDocument();
      expect(window.location.pathname).toBe('/app/game/1');
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));
    }

    window.history.back();
    await waitFor(() => expect(window.location.pathname).toBe('/app/campaigns'));
  });
});

describe('CampaignCompleteEndState waits for the sheet refresh (#1161)', () => {
  const CHAR_1175 = { id: 'char-1', name: 'Tavo Brejo', experience: 1175 };
  const CHAR_1500 = { id: 'char-1', name: 'Tavo Brejo', experience: 1500 };

  /** Seeds the context once, on mount, like the game screen's initial load. */
  function SeedCharacter({ character }: { character: unknown }): React.ReactElement | null {
    const { dispatch } = useCharacter();
    React.useEffect(() => {
      dispatch({ type: 'SET_CHARACTER', payload: character as never });
    }, [dispatch, character]);
    return null;
  }

  /** Stands in for the refresh hook's refetch landing (SET_CHARACTER). */
  function RefreshButton({ fresh }: { fresh: unknown }): React.ReactElement {
    const { dispatch } = useCharacter();
    return (
      <button
        type="button"
        data-testid="simulate-refresh"
        onClick={() => dispatch({ type: 'SET_CHARACTER', payload: fresh as never })}
      >
        Refresh
      </button>
    );
  }

  it('shows an explicit experience prop immediately, without waiting', () => {
    renderEndState({ characterName: 'Tavo Brejo', experience: 1500 });

    expect(screen.getByTestId('completion-screen-experience')).toHaveTextContent('1,500 XP');
  });

  it('holds the XP line until the sheet refresh lands, then shows the fresh total', () => {
    // The live path mounts with the pre-award sheet already in context
    // (remount with a new key models that: the fresh screen's mount-time
    // character is the stale 1,175). Only the refresh landing may settle it.
    const tree = (key: string): React.ReactElement => (
      <MemoryRouter>
        <CharacterProvider>
          <SeedCharacter character={CHAR_1175} />
          <CampaignCompleteEndState
            key={key}
            characterName="Tavo Brejo"
            campaignName="Happily Ever After"
            summary="The end."
            chooseHeroHref="/app/characters/create?campaign=camp-1"
          />
          <RefreshButton fresh={CHAR_1500} />
        </CharacterProvider>
      </MemoryRouter>
    );
    const { rerender } = render(tree('v1'));
    // Setup: the seeded screen settled on the seed and shows 1,175.
    expect(screen.getByTestId('completion-screen-experience')).toHaveTextContent('1,175 XP');

    // Remount: the new screen mounts with 1,175 already in context, so it waits.
    rerender(tree('v2'));
    expect(screen.queryByTestId('completion-screen-experience')).not.toBeInTheDocument();

    // The ending turn's refresh lands: context 1,175 -> 1,500, line appears fresh.
    fireEvent.click(screen.getByTestId('simulate-refresh'));
    expect(screen.getByTestId('completion-screen-experience')).toHaveTextContent('1,500 XP');
  });
});

describe('what the adventure gave (#2373)', () => {
  const renderWith = (experience?: number | null): RenderResult =>
    render(
      <MemoryRouter>
        <CampaignCompleteEndState
          sessionId="session-1"
          characterName="Ilse"
          chooseHeroHref="/app/characters/create"
          experience={experience}
        />
      </MemoryRouter>,
    );
  beforeEach(() => {
    adventureGains.mockReset();
  });

  it('names the XP won here, the gold and the items, apart from the total', async () => {
    adventureGains.mockResolvedValue({
      xp: 1450,
      gold: 25,
      items: [
        { name: 'Silver Watch', quantity: 1 },
        { name: 'Torch', quantity: 2 },
      ],
    });
    renderWith(6950);
    const gave = await screen.findByTestId('completion-screen-gains');
    expect(adventureGains).toHaveBeenCalledWith('session-1');
    expect(gave).toHaveTextContent('XP won1,450');
    expect(gave).toHaveTextContent('Gold found25 gp');
    expect(gave).toHaveTextContent('ItemsSilver Watch, Torch (2)');
    expect(screen.getByTestId('completion-screen-experience')).toHaveTextContent('6,950 XP in all');
  });

  it('shows only what there is, and no empty box', async () => {
    adventureGains.mockResolvedValue({ xp: 50, gold: 0, items: [] });
    const { unmount } = renderWith(50);
    const gave = await screen.findByTestId('completion-screen-gains');
    expect(gave).not.toHaveTextContent(/Gold|Items/);
    unmount();

    adventureGains.mockResolvedValue({ xp: 0, gold: 0, items: [] });
    renderWith(50);
    await waitFor(() => expect(adventureGains).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('completion-screen-gains')).not.toBeInTheDocument();
  });

  it('waits for the award of the ending, and stands without the answer', async () => {
    renderWith(undefined);
    expect(adventureGains).not.toHaveBeenCalled();
    adventureGains.mockRejectedValue(new Error('offline'));
    renderWith(900);
    await waitFor(() => expect(adventureGains).toHaveBeenCalledTimes(1));
    expect(screen.getAllByTestId('completion-screen')).toHaveLength(2);
    expect(screen.queryByTestId('completion-screen-gains')).not.toBeInTheDocument();
  });
});
