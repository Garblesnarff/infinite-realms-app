/**
 * #1754: the region map in the live game column. Real: GameMainContent, SceneHeader,
 * ComposerDraftProvider, ChatInput, StoryMapPanel and its parts, story-map-state.
 * Same harness as the #760 option-composer test; only the plaque is left real.
 */
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetStoryMapState, useSessionStoryMapCampaign } from '../../story-map/story-map-state';
import { setFightBoardExpanded, useFightBoardExpanded } from '../game-content/fight-board-state';
import { GameMainContent } from '../game-content/GameMainContent';

import type { SpellCastHandlerRef } from '../../game/spell-cast-handler';
import type { ChatMessage } from '@/types/game';

import { fetchWithAuth } from '@/infrastructure/api/rest-client';
import { PENDING_INPUT_STORAGE_KEY } from '@/services/auth/TokenService';

const harness = vi.hoisted(() => ({
  messages: [] as ChatMessage[],
  handleSendMessage: vi.fn().mockResolvedValue(undefined),
  contextSend: vi.fn().mockResolvedValue(undefined),
  currentRoll: null as { id: string } | null,
  rollRequest: null as { formula: string } | null,
  // #1883: a fight with a tactical map; off unless a test turns it on.
  fight: null as { active: boolean; round: number; combatants: unknown[] } | null,
  tacticalMap: null as { id: string } | null,
}));

vi.mock('@/infrastructure/api/rest-client', async (importOriginal) => {
  const { storyMapResponse } = await import('../../story-map/__tests__/story-map-response');
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    fetchWithAuth: vi.fn(storyMapResponse),
  };
});

vi.mock('@/contexts/MessageContext', () => ({
  useMessageContext: () => ({
    messages: harness.messages,
    isLoading: false,
    messagesReady: true,
    sendMessage: harness.contextSend,
    queueStatus: 'idle',
    hasMore: false,
    loadMore: vi.fn(),
    isFetchingMore: false,
    failedSends: [],
    clearFailedSend: vi.fn(),
  }),
}));
vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({ state: { character: { id: 'char-1', name: 'Hark' } } }),
  useOptionalCharacter: () => ({ state: { character: { id: 'char-1', name: 'Hark' } } }),
}));
vi.mock('@/contexts/CampaignContext', () => ({
  useCampaign: () => ({ state: { campaign: { id: 'campaign-1', name: 'Stranger Feast' } } }),
  useOptionalCampaign: () => ({
    state: { campaign: { id: 'campaign-1', name: 'Stranger Feast' } },
  }),
}));
vi.mock('@/contexts/CombatContext', () => ({
  useCombat: () => ({
    state: { isInCombat: false, activeEncounter: null },
    refreshCombatState: vi.fn(),
  }),
  useOptionalCombat: () => undefined,
}));
vi.mock('@/contexts/CampaignAssetsContext', () => ({
  useCampaignAssetsContext: () => ({ getAssetImageUrl: vi.fn() }),
}));
vi.mock('@/contexts/GameContext', () => ({
  useGame: () => ({
    state: {
      diceRollQueue: { pendingRolls: [], currentRollId: null, isProcessingRoll: false },
    },
    processAiResponse: vi.fn(),
    getCurrentDiceRoll: () => null,
  }),
}));
vi.mock('react-router-dom', () => ({
  useParams: () => ({}),
  useNavigate: () => vi.fn(),
}));
vi.mock('../../chat/message-list/useImageGeneration', () => ({
  useImageGeneration: () => ({
    generatingFor: new Set(),
    imageByMessage: {},
    genErrorByMessage: {},
    handleGenerateScene: vi.fn(),
  }),
}));
vi.mock('../../chat/message-list/useScrollBehavior', () => ({ useScrollBehavior: vi.fn() }));
vi.mock('../../chat/message-list/DMMessage', () => ({
  DMMessage: ({ displayContent }: { displayContent: string }) => <p>{displayContent}</p>,
}));
vi.mock('../../chat/message-list/use-message-dice-rolls', () => ({
  useMessageDiceRolls: () => ({
    currentRoll: harness.currentRoll,
    rollRequest: harness.rollRequest,
    handleManualResult: vi.fn(),
    handleCancelRoll: vi.fn(),
    handleRetryRoll: vi.fn(),
    isRetrying: false,
    lastRollRef: { current: null },
    pendingRollId: harness.currentRoll?.id ?? null,
    rollError: null,
    completedRoll: null,
  }),
}));
vi.mock('../../chat/message-list/RollAutoCountdown', () => ({ RollAutoCountdown: () => null }));
vi.mock('@/components/game/DiceRollRequest', () => ({
  DiceRollRequest: () => <div data-testid="dice-roll-request" />,
}));
vi.mock('@/hooks/combat/use-player-roll-host', () => ({ usePlayerRollHost: vi.fn() }));
vi.mock('../overhaul/useOverhaulViewModel', () => ({
  useOverhaulViewModel: () => ({
    scene: { title: 'THE LIVE CAMPAIGN', blurb: 'The vial waits.' },
    campaign: { chapter: 'Chapter 1' },
    ...(harness.fight ? { combat: harness.fight } : {}),
  }),
}));
vi.mock('../../tactical/TacticalMapProvider', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useTacticalMapContext: () =>
    harness.tacticalMap ? { map: { entities: [], ...harness.tacticalMap } } : null,
}));
vi.mock('../overhaul/CombatTurnBar', () => ({ CombatTurnBarLive: () => null }));
vi.mock('../game-content/TableContextCard', () => ({
  TableContextCard: () => <div data-testid="table-context-card" />,
}));
vi.mock('../message/MessageHandler', () => ({
  MessageHandler: ({
    children,
  }: {
    children: (args: {
      handleSendMessage: typeof harness.handleSendMessage;
      isProcessing: boolean;
      isReconnecting: boolean;
      isStillThinking: boolean;
      attackWaitLabel: null;
      sendError: null;
      onRetry: undefined;
      retryInFlight: boolean;
      combatTurnUiState: {
        holder: null;
        pendingIntent: null;
        preflight: 'idle';
        error: undefined;
      };
      onResumeTurn: () => void;
    }) => React.ReactNode;
  }) =>
    children({
      handleSendMessage: harness.handleSendMessage,
      isProcessing: false,
      isReconnecting: false,
      isStillThinking: false,
      attackWaitLabel: null,
      sendError: null,
      onRetry: undefined,
      retryInFlight: false,
      combatTurnUiState: {
        holder: null,
        pendingIntent: null,
        preflight: 'idle',
        error: undefined,
      },
      onResumeTurn: () => undefined,
    }),
}));
vi.mock('../CombatActionBar', () => ({
  CombatActionBarLive: () => null,
  useCombatChatPlaceholder: () => undefined,
}));
vi.mock('../TimelineRail', () => ({ TimelineRail: () => null }));

vi.mock('../../tactical/TacticalMapBoard', () => ({ TacticalMapBoard: () => null }));
vi.mock('@/components/safety/SafetyBanner', () => ({ SafetyBanner: () => null }));
vi.mock('../game-content/GamePanelControls', () => ({ GamePanelControls: () => null }));

const baseProps = {
  sessionId: 'session-1754',
  campaignIdForHandler: 'campaign-1',
  characterIdForHandler: 'char-1',
  sessionData: {
    id: 'session-1754',
    turn_count: 2,
    current_scene_description: 'The vial waits on the bench.',
  } as never,
  updateGameSessionState: vi.fn(),
  showSceneBlurb: true,
  onSceneBlurbToggle: vi.fn(),
  isLeftCollapsed: false,
  isRightCollapsed: false,
  onLeftToggle: vi.fn(),
  onRightToggle: vi.fn(),
  showTracker: false,
  setShowTracker: vi.fn(),
  isCombatDetected: false,
  isGeneratingGreeting: false,
  innerHandleAIResponse: vi.fn(),
  spellCastHandlerRef: { current: null } as SpellCastHandlerRef,
  contentWarnings: [],
  comfortLevel: 'pg13' as const,
  showSafetyInfo: false,
};

const STARTER = { ...(baseProps.sessionData as object), starter_campaign_id: 'starter-1' } as never;

describe('GameMainContent region map (#1754)', () => {
  const user = userEvent.setup();
  let header: HTMLDivElement;

  beforeEach(() => {
    harness.messages = [
      {
        id: 'dm-1',
        sender: 'dm',
        text: 'The bridge creaks.',
        timestamp: '2026-11-25T00:00:00.000Z',
        context: { location: 'Old Toll Bridge' },
      },
    ];
    harness.currentRoll = null;
    harness.rollRequest = null;
    harness.handleSendMessage.mockClear();
    harness.contextSend.mockClear();
    sessionStorage.removeItem(PENDING_INPUT_STORAGE_KEY);
    document.body.replaceChildren();
    document.body.classList.add('ir-table-look');
    header = document.createElement('div');
    document.body.append(header);
  });
  afterEach(() => {
    resetStoryMapState();
    harness.fight = null;
    harness.tacticalMap = null;
    act(() => setFightBoardExpanded(false));
    document.body.classList.remove('ir-table-look');
  });

  it('a starter campaign whose route returns 404 shows no map button (#1742)', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    render(
      <GameMainContent
        {...baseProps}
        campaignIdForHandler="no-map"
        sessionData={STARTER}
        tableHeaderSlot={header}
      />,
    );
    await waitFor(() =>
      expect(fetchWithAuth).toHaveBeenCalledWith('/v1/story-map/no-map?character=char-1'),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByText('Old Toll Bridge')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Open map, you are at/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId('story-map-sheet')).not.toBeInTheDocument();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('player-made campaigns (no starter campaign) show no map button', () => {
    render(<GameMainContent {...baseProps} tableHeaderSlot={header} />);
    expect(screen.getByText('Old Toll Bridge')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Open map, you are at/ })).not.toBeInTheDocument();
  });

  it("#1878: with no location in the chat, the plaque names the map's current place", async () => {
    harness.messages = [
      {
        id: 'dm-1',
        sender: 'dm',
        text: 'The bridge creaks.',
        timestamp: '2026-11-25T00:00:00.000Z',
      },
    ];
    render(<GameMainContent {...baseProps} sessionData={STARTER} tableHeaderSlot={header} />);
    const plaque = await screen.findByRole('button', {
      name: 'Open map, you are at Old Toll Bridge',
    });
    expect(plaque).toHaveTextContent('Old Toll Bridge');
  });

  it("#1878: the map's current place wins over the chat's location", async () => {
    harness.messages = [
      {
        id: 'dm-1',
        sender: 'dm',
        text: 'The bell tolls.',
        timestamp: '2026-11-25T00:00:00.000Z',
        context: { location: 'The Sunken Bell' },
      },
    ];
    render(<GameMainContent {...baseProps} sessionData={STARTER} tableHeaderSlot={header} />);
    expect(
      await screen.findByRole('button', { name: 'Open map, you are at Old Toll Bridge' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('The Sunken Bell')).not.toBeInTheDocument();
  });

  it('phone/tablet: the plaque opens the map sheet above the dock, never over the composer', async () => {
    render(<GameMainContent {...baseProps} sessionData={STARTER} tableHeaderSlot={header} />);
    await user.click(
      await screen.findByRole('button', { name: 'Open map, you are at Old Toll Bridge' }),
    );
    const sheet = await screen.findByTestId('story-map-sheet');
    await screen.findByRole('tab', { name: 'Map' });
    const composer = screen.getByRole('textbox', {
      name: 'Describe what your character would like to do',
    });
    expect(sheet).not.toContainElement(composer);
    expect(document.getElementById('story-map-sheet')).toHaveClass('absolute', 'top-0');
  });

  const openPlaces = async (): Promise<HTMLElement> => {
    render(<GameMainContent {...baseProps} sessionData={STARTER} tableHeaderSlot={header} />);
    await user.click(
      await screen.findByRole('button', { name: 'Open map, you are at Old Toll Bridge' }),
    );
    await user.click(await screen.findByRole('tab', { name: 'Places' }));
    return screen.getByRole('textbox', {
      name: 'Describe what your character would like to do',
    });
  };

  it('#2179: Travel here sends the turn once and closes the sheet over the story', async () => {
    const composer = await openPlaces();
    await user.type(composer, 'I check my boots.');
    await user.click(screen.getByRole('button', { name: 'Travel here: Barrow Gate' }));
    await waitFor(() =>
      expect(harness.handleSendMessage).toHaveBeenCalledWith('I travel to Barrow Gate.'),
    );
    expect(harness.handleSendMessage).toHaveBeenCalledTimes(1);
    // What the player had typed is still theirs to send.
    expect(composer).toHaveValue('I check my boots.');
    expect(screen.queryByTestId('story-map-sheet')).not.toBeInTheDocument();
  });

  it('#1877: a new DM reply loads the map again; a re-render without one does not', async () => {
    const { rerender } = render(
      <GameMainContent
        {...baseProps}
        campaignIdForHandler="campaign-1877"
        sessionData={{ ...(STARTER as object) } as never}
        tableHeaderSlot={header}
      />,
    );
    await screen.findByRole('button', { name: 'Open map, you are at Old Toll Bridge' });
    const mapRequests = (): number =>
      vi
        .mocked(fetchWithAuth)
        .mock.calls.filter(([url]) => url === '/v1/story-map/campaign-1877?character=char-1')
        .length;
    expect(mapRequests()).toBe(1);

    // GameMainContent is memo'd; a new sessionData object forces a real re-render, as a
    // context update does in the app.
    harness.messages = [...harness.messages];
    rerender(
      <GameMainContent
        {...baseProps}
        campaignIdForHandler="campaign-1877"
        sessionData={{ ...(STARTER as object) } as never}
        tableHeaderSlot={header}
      />,
    );
    expect(mapRequests()).toBe(1);

    harness.messages = [
      ...harness.messages,
      {
        id: 'player-2',
        sender: 'player',
        text: 'I travel to Reedhaven.',
        timestamp: '2026-11-25T00:01:00.000Z',
      },
      {
        id: 'dm-2',
        sender: 'dm',
        text: 'You reach Reedhaven.',
        timestamp: '2026-11-25T00:02:00.000Z',
      },
    ];
    rerender(
      <GameMainContent
        {...baseProps}
        campaignIdForHandler="campaign-1877"
        sessionData={{ ...(STARTER as object) } as never}
        tableHeaderSlot={header}
      />,
    );
    await waitFor(() => expect(mapRequests()).toBe(2));
  });

  it('Escape closes the sheet and returns focus to the plaque', async () => {
    render(<GameMainContent {...baseProps} sessionData={STARTER} tableHeaderSlot={header} />);
    const plaque = await screen.findByRole('button', {
      name: 'Open map, you are at Old Toll Bridge',
    });
    plaque.focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('tab', { name: 'Map' });
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('story-map-sheet')).not.toBeInTheDocument();
    expect(plaque).toHaveFocus();
  });

  it('when the rail holds the fight board, the map goes to the rail, not a sheet', async () => {
    render(
      <GameMainContent {...baseProps} sessionData={STARTER} tableHeaderSlot={header} mapInRail />,
    );
    await user.click(
      await screen.findByRole('button', { name: 'Open map, you are at Old Toll Bridge' }),
    );
    expect(screen.queryByTestId('story-map-sheet')).not.toBeInTheDocument();
  });

  it('#1883: with the rail open, "Open fight board" opens the board at full size', async () => {
    harness.fight = { active: true, round: 1, combatants: [] };
    harness.tacticalMap = { id: 'map-1' };
    const onLeftToggle = vi.fn();
    const expanded = renderHook(() => useFightBoardExpanded());
    render(
      <GameMainContent
        {...baseProps}
        sessionData={STARTER}
        tableHeaderSlot={header}
        mapInRail
        isLeftCollapsed={false}
        onLeftToggle={onLeftToggle}
      />,
    );
    expect(expanded.result.current).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Open fight board' }));
    expect(expanded.result.current).toBe(true);
    expect(onLeftToggle).not.toHaveBeenCalled();
  });

  it('#1883: with the rail collapsed, "Open fight board" opens the rail as before', async () => {
    harness.fight = { active: true, round: 1, combatants: [] };
    harness.tacticalMap = { id: 'map-1' };
    const onLeftToggle = vi.fn();
    const expanded = renderHook(() => useFightBoardExpanded());
    render(
      <GameMainContent
        {...baseProps}
        sessionData={STARTER}
        tableHeaderSlot={header}
        mapInRail
        isLeftCollapsed
        onLeftToggle={onLeftToggle}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Open fight board' }));
    expect(onLeftToggle).toHaveBeenCalledTimes(1);
    expect(expanded.result.current).toBe(false);
  });

  it('#1884: phone tiles out of a fight offer the region map, not "Map unavailable"', async () => {
    const session = renderHook(() => useSessionStoryMapCampaign());
    render(<GameMainContent {...baseProps} sessionData={STARTER} tableHeaderSlot={header} />);
    const tiles = screen.getByTestId('table-phone-tiles');
    expect(
      await within(tiles).findByRole('button', { name: 'Open region map' }),
    ).toBeInTheDocument();
    expect(within(tiles).getByText('You are at Old Toll Bridge')).toBeInTheDocument();
    expect(within(tiles).queryByText('Map unavailable')).not.toBeInTheDocument();
    expect(session.result.current).toBe('campaign-1');
  });

  it('#1884: phone tiles show no "Map unavailable" while the map request is open', async () => {
    const { storyMapResponse } = await import('../../story-map/__tests__/story-map-response');
    let answer!: () => void;
    vi.mocked(fetchWithAuth).mockImplementationOnce(
      (url) =>
        new Promise((resolve) => {
          answer = () => resolve(storyMapResponse(String(url)));
        }),
    );
    render(
      <GameMainContent
        {...baseProps}
        campaignIdForHandler="campaign-loading"
        sessionData={STARTER}
        tableHeaderSlot={header}
      />,
    );
    await waitFor(() =>
      expect(fetchWithAuth).toHaveBeenCalledWith('/v1/story-map/campaign-loading?character=char-1'),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const tiles = screen.getByTestId('table-phone-tiles');
    expect(within(tiles).queryByText('Map unavailable')).not.toBeInTheDocument();
    expect(
      within(tiles).queryByRole('button', { name: 'Open region map' }),
    ).not.toBeInTheDocument();

    await act(async () => answer());
    expect(
      await within(tiles).findByRole('button', { name: 'Open region map' }),
    ).toBeInTheDocument();
    expect(within(tiles).queryByText('Map unavailable')).not.toBeInTheDocument();
  });

  it('#1884: phone tiles show "Map unavailable" when the map request fails', async () => {
    vi.mocked(fetchWithAuth).mockRejectedValueOnce(new Error('network down'));
    render(
      <GameMainContent
        {...baseProps}
        campaignIdForHandler="campaign-failed"
        sessionData={STARTER}
        tableHeaderSlot={header}
      />,
    );
    const tiles = screen.getByTestId('table-phone-tiles');
    expect(await within(tiles).findByText('Map unavailable')).toBeInTheDocument();
    expect(
      within(tiles).queryByRole('button', { name: 'Open region map' }),
    ).not.toBeInTheDocument();
  });

  it("#1906: every map request names the session's hero, from the plaque to the open map", async () => {
    const hero = '6f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0b';
    render(
      <GameMainContent
        {...baseProps}
        campaignIdForHandler="campaign-1906"
        characterIdForHandler={hero}
        sessionData={STARTER}
        tableHeaderSlot={header}
      />,
    );
    await user.click(
      await screen.findByRole('button', { name: 'Open map, you are at Old Toll Bridge' }),
    );
    await screen.findByRole('tab', { name: 'Map' });
    const mapRequests = vi
      .mocked(fetchWithAuth)
      .mock.calls.map(([url]) => url)
      .filter((url) => String(url).startsWith('/v1/story-map/campaign-1906'));
    expect(mapRequests.length).toBeGreaterThan(0);
    expect(new Set(mapRequests)).toEqual(
      new Set([`/v1/story-map/campaign-1906?character=${hero}`]),
    );
  });

  it('#1884: phone tiles on a campaign with no story map keep "Map unavailable"', () => {
    render(<GameMainContent {...baseProps} tableHeaderSlot={header} />);
    const tiles = screen.getByTestId('table-phone-tiles');
    expect(within(tiles).getByText('Map unavailable')).toBeInTheDocument();
    expect(
      within(tiles).queryByRole('button', { name: 'Open region map' }),
    ).not.toBeInTheDocument();
  });

  it('#1884: phone tiles in a fight offer no region map', async () => {
    harness.fight = { active: true, round: 1, combatants: [] };
    render(<GameMainContent {...baseProps} sessionData={STARTER} tableHeaderSlot={header} />);
    // Let the map request answer, so an offer would have had time to show.
    await waitFor(() =>
      expect(vi.mocked(fetchWithAuth)).toHaveBeenCalledWith(
        '/v1/story-map/campaign-1?character=char-1',
      ),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const tiles = screen.getByTestId('table-phone-tiles');
    expect(within(tiles).getByText('Map unavailable')).toBeInTheDocument();
    expect(
      within(tiles).queryByRole('button', { name: 'Open region map' }),
    ).not.toBeInTheDocument();
  });
});
