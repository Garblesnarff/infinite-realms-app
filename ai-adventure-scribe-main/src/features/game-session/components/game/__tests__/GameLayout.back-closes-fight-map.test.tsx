import { act, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GameLayout } from '../game-content/GameLayout';

/**
 * #2402: the phone's Back button closes the fight map and stays in the story, as it does for the
 * journal and the tracker. Real: the layout, the story column and the history hook.
 */

const viewport = vi.hoisted(() => ({ width: 390 }));
const fight = vi.hoisted(() => ({ on: true }));

vi.mock('../game-content/EndSessionButton', () => ({
  EndSessionButton: () => <button>End session</button>,
}));

vi.mock('@/contexts/SceneBackgroundContext', () => ({
  useSceneBackground: () => ({ currentBackgroundUrl: null, isTransitioning: false }),
}));
vi.mock('@/contexts/MessageContext', () => ({
  useMessageContext: () => ({ queueStatus: 'idle', messages: [] }),
}));
vi.mock('@/contexts/GameContext', () => ({
  useGame: () => ({
    state: {
      diceRollQueue: {
        pendingRolls: [],
        currentRollId: undefined,
        isProcessingRoll: false,
        completedBatchRolls: [],
      },
    },
  }),
}));
vi.mock('../overhaul/useOverhaulViewModel', () => ({
  useOverhaulViewModel: () => ({
    scene: { title: 'THE ETERNAL FEAST', blurb: '' },
    campaign: { chapter: 'Chapter 1' },
  }),
}));
vi.mock('../overhaul/CombatTurnBar', () => ({
  CombatTurnBarLive: ({ onOpenMap }: { onOpenMap?: () => void }) => (
    <button onClick={onOpenMap}>Turn bar map</button>
  ),
}));
vi.mock('../overhaul/SceneHeader', () => ({
  SceneHeader: ({ title }: { title: string }) => <header>{title}</header>,
}));
vi.mock('../../chat/MessageList', () => ({
  MessageList: () => <div data-testid="message-list">The DM speaks.</div>,
}));
vi.mock('../TimelineRail', () => ({ TimelineRail: () => null }));
vi.mock('@/components/safety/SafetyBanner', () => ({ SafetyBanner: () => null }));
vi.mock('../../chat/ChatInput', () => ({
  ChatInput: () => <textarea data-testid="composer" aria-label="Message the DM" />,
}));
vi.mock('../message/MessageHandler', () => ({
  MessageHandler: ({ children }: { children: (args: unknown) => React.ReactNode }) =>
    children({
      handleSendMessage: vi.fn(),
      isProcessing: false,
      combatTurnUiState: { holder: null, pendingIntent: null, preflight: 'idle' },
      onResumeTurn: vi.fn(),
    }),
}));
vi.mock('../../tactical/TacticalMapProvider', () => ({
  TacticalMapProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useTacticalMapContext: () => (fight.on ? { map: { id: 'map-1', entities: [] } } : null),
}));
vi.mock('../game-content/GamePanelControls', () => ({
  GamePanelControls: ({
    onLeftToggle,
    onRightToggle,
  }: {
    onLeftToggle: () => void;
    onRightToggle: () => void;
  }) => (
    <>
      <button onClick={onLeftToggle}>Toggle Campaign</button>
      <button onClick={onRightToggle}>Toggle Character</button>
    </>
  ),
}));
vi.mock('../game-content/GameLeftPanel', () => ({
  GameLeftPanel: ({ isCollapsed }: { isCollapsed: boolean }) =>
    isCollapsed ? null : <div data-testid="campaign-rail">Campaign</div>,
}));
vi.mock('../MemoryPanel', () => ({
  GameSidePanel: () => <div data-testid="character-sheet">Character sheet</div>,
}));
vi.mock('../game-content/TableContextCard', () => ({
  TableContextCard: () => <div data-testid="table-context-card" />,
}));
vi.mock('../../tactical/TacticalMapBoard', () => ({
  TacticalMapBoard: () => <div>The board</div>,
}));
vi.mock('../game-content/GameCombatSheet', () => ({ GameCombatSheet: () => null }));

/** A matchMedia that answers min-/max-width queries for `viewport.width`. */
function matchMediaForViewport(query: string): MediaQueryList {
  const min = /min-width:\s*(\d+)px/.exec(query);
  const max = /max-width:\s*(\d+)px/.exec(query);
  const matches =
    (!min || viewport.width >= Number(min[1])) && (!max || viewport.width <= Number(max[1]));
  return {
    matches,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  } as MediaQueryList;
}

const layoutProps = {
  sessionId: 'session-1',
  campaignIdForHandler: 'campaign-1',
  characterIdForHandler: 'character-1',
  sessionData: { id: 'session-1', turn_count: 3 } as never,
  updateGameSessionState: vi.fn(),
  showSceneBlurb: false,
  onSceneBlurbToggle: vi.fn(),
  combatMode: false,
  showTracker: false,
  setShowTracker: vi.fn(),
  isCombatDetected: true,
  isGeneratingGreeting: false,
  innerHandleAIResponse: vi.fn(),
  spellCastHandlerRef: { current: null },
  contentWarnings: [],
  comfortLevel: 'pg13' as const,
  showSafetyInfo: false,
  isLeftCollapsed: true,
  isRightCollapsed: true,
  setIsLeftCollapsed: vi.fn(),
  setIsRightCollapsed: vi.fn(),
};

/** jsdom moves through its history as a browser does: later, and then it sends popstate. */
const wait = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));
const back = async () => {
  window.history.back();
  await wait();
};
const at = () => window.location.pathname;
const map = () => screen.queryByRole('dialog', { name: 'Tactical map' });
const openMap = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Turn bar map' }));
  await wait();
};

describe('Back and the fight map (#2402)', () => {
  beforeEach(() => {
    fight.on = true;
    vi.spyOn(window, 'matchMedia').mockImplementation(matchMediaForViewport);
    window.history.pushState({ idx: 1 }, '', '/explore/twelve-bells');
    window.history.pushState({ idx: 2 }, '', '/app/game/1');
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Back closes the map and stays; Back again leaves', async () => {
    render(<GameLayout {...layoutProps} />);
    await openMap();
    expect(map()).toBeInTheDocument();
    await back();
    expect([at(), map()]).toEqual(['/app/game/1', null]);
    await back();
    expect(at()).toBe('/explore/twelve-bells');
  });

  it('a map that goes away with its fight leaves no empty step', async () => {
    const { rerender } = render(<GameLayout {...layoutProps} />);
    await openMap();
    fight.on = false;
    rerender(<GameLayout {...layoutProps} sessionData={{ id: 'session-1' } as never} />);
    await wait();
    expect(map()).toBeNull();
    await back();
    expect(at()).toBe('/explore/twelve-bells');
  });
});
