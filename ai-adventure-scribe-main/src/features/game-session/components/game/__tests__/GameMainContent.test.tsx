import { act, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ENEMY_FAILS_SAVE,
  FIGHT_ROSTER,
  REEVES,
  SCHOLAR,
  spellAction,
} from '../../../../../../shared/test-fixtures/engine-results';
import { GameMainContent } from '../game-content/GameMainContent';
import { RollTray } from '../game-content/roll-tray-slot';

import type { SpellCastHandlerRef } from '../../game/spell-cast-handler';

import { setOpeningFailure } from '@/hooks/opening-failure';
import { trackDmWait } from '@/services/ai/dm-wait';
import { formatCombatEngineParts } from '@/services/combat/combat-outcome-transcript';
import {
  beginSheetCast,
  beginSheetCastCommit,
  finishSheetCast,
  reportSheetCastResult,
  resetSheetCastProgress,
} from '@/services/combat/sheet-cast-progress';

const state = vi.hoisted(() => ({
  queueStatus: 'idle',
  hasPendingRolls: false,
  pendingRequests: [] as Array<{ type: string; purpose?: string }>,
  currentRoll: null as null | {
    id: string;
    status: 'pending' | 'completed' | 'cancelled';
    description: string;
    purpose?: string;
    requestType: string;
    rollConfig?: { dieType: number; count: number; modifier: number };
  },
  getterRoll: null as null | {
    id: string;
    status: 'pending' | 'completed' | 'cancelled';
    description: string;
    purpose?: string;
    requestType: string;
    rollConfig?: { dieType: number; count: number; modifier: number };
  },
  lastChapterLabel: undefined as string | undefined,
  combatTurnUiState: {
    holder: null as string | null,
    pendingIntent: null as string | null,
    preflight: 'idle' as 'idle' | 'running' | 'ready' | 'unknown' | 'failed',
    error: undefined as string | undefined,
  },
  resumeCombatTurn: vi.fn(),
  tacticalMap: null as null | { id: string },
  combatChatPlaceholder: undefined as string | undefined,
  /** The real bar renders nothing out of combat. */
  barInCombat: false,
}));

// #2517: the fallen story log reads MessageContext; the rows are
// configurable so a test can prove the killing turn survives the swap.
let mockStoryMessages: Array<Record<string, unknown>> = [];
vi.mock('@/contexts/MessageContext', () => ({
  useMessageContext: () => ({ queueStatus: state.queueStatus, messages: mockStoryMessages }),
  useOptionalMessageContext: () => ({
    queueStatus: state.queueStatus,
    messages: mockStoryMessages,
  }),
}));
// #2517: the fallen end state reads the campaign name and the starter slug.
vi.mock('@/contexts/CampaignContext', () => ({
  useCampaign: () => ({ state: { campaign: { id: 'campaign-1', name: 'Abyssal Descent' } } }),
  useOptionalCampaign: () => ({
    state: { campaign: { id: 'campaign-1', name: 'Abyssal Descent' } },
  }),
}));
vi.mock('@/hooks/use-starter-campaigns', () => ({
  useStarterCampaigns: () => ({
    campaigns: [],
    featuredCampaigns: [],
    isLoading: false,
    error: null,
  }),
}));
vi.mock('@/contexts/GameContext', () => ({
  useGame: () => ({
    state: {
      diceRollQueue: {
        pendingRolls: state.currentRoll
          ? [{ rollConfig: { dieType: 20, count: 1, modifier: 0 }, ...state.currentRoll }]
          : [],
        currentRollId: state.currentRoll?.id,
        isProcessingRoll: false,
        completedBatchRolls: [],
      },
    },
    getCurrentDiceRoll: () => state.getterRoll,
  }),
}));
vi.mock('../overhaul/useOverhaulViewModel', () => ({
  useOverhaulViewModel: ({
    sceneBlurb,
    chapterLabel,
  }: {
    sceneBlurb: string;
    chapterLabel?: string;
  }) => {
    state.lastChapterLabel = chapterLabel;
    return {
      scene: { title: 'THE LIVE CAMPAIGN', blurb: sceneBlurb },
      campaign: { chapter: chapterLabel ?? 'Chapter 1' },
    };
  },
}));
vi.mock('../overhaul/CombatTurnBar', () => ({ CombatTurnBarLive: () => null }));
vi.mock('../overhaul/SceneHeader', () => ({
  SceneHeader: ({ title, blurb }: { title: string; blurb?: string }) => (
    <header data-testid="scene-header">
      {title}: {blurb}
    </header>
  ),
}));
vi.mock('../../chat/MessageList', () => ({
  MessageList: ({
    suppressEmptyState,
    containerRef,
    isDmWriting,
    barActions,
    storyEnded,
  }: {
    storyEnded?: boolean;
    suppressEmptyState: boolean;
    containerRef?: React.RefObject<HTMLDivElement>;
    isDmWriting?: boolean;
    barActions?: number;
  }) => (
    <div
      ref={containerRef}
      data-testid="message-list"
      data-suppress-empty={suppressEmptyState}
      data-bar-actions={barActions || undefined}
      data-story-ended={storyEnded || undefined}
    >
      streamed DM narrative
      {isDmWriting && <div>Dungeon Master is writing…</div>}
      <div data-testid="dice-card">d20: 18</div>
      <button>Quick action</button>
      {/* The real list portals the queue's roll prompt into the tray the same way. */}
      {state.currentRoll && (
        <RollTray>
          <button type="button">Roll Dice</button>
        </RollTray>
      )}
    </div>
  ),
}));
vi.mock('../../tactical/TacticalMapProvider', () => ({
  useTacticalMapContext: () =>
    state.tacticalMap ? { map: { entities: [], ...state.tacticalMap } } : null,
}));
// #1431: the live end screen reads the hero's portrait and identity from this record.
let mockCharacterRecord: Record<string, unknown> = {
  id: 'test-char-id',
  name: 'Test Character',
};
vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({
    state: {
      character: mockCharacterRecord,
    },
  }),
  useOptionalCharacter: () => ({
    state: {
      character: mockCharacterRecord,
    },
  }),
}));
// #90: the bar's own states are covered in CombatActionBar(.Live).test.tsx; here only its mount.
vi.mock('../CombatActionBar', () => ({
  CombatActionBarLive: ({
    onMove,
    onFightEnded,
    onAct,
  }: {
    onMove: () => void;
    onAct: () => void;
    onFightEnded: (endLine: string) => void;
  }) =>
    state.barInCombat ? (
      <div role="toolbar" aria-label="Your actions">
        <button type="button" onClick={() => onFightEnded('the end line')}>
          Killing blow
        </button>
        <button type="button" onClick={onAct}>
          Dodge
        </button>
        <button type="button" onClick={onMove}>
          Move
        </button>
      </div>
    ) : null,
  useCombatChatPlaceholder: () => state.combatChatPlaceholder,
}));
vi.mock('../../chat/ChatInput', () => ({
  ChatInput: ({
    onSendMessage,
    isDisabled,
    disabledReason,
    placeholder,
    onRetry,
  }: {
    onSendMessage: (value: string) => void;
    isDisabled: boolean;
    disabledReason?: string;
    placeholder?: string;
    onRetry?: unknown;
  }) => (
    <button
      data-testid="chat-input"
      data-has-retry={onRetry ? 'true' : undefined}
      disabled={isDisabled}
      data-disabled-reason={disabledReason}
      data-placeholder={placeholder}
      onClick={() => onSendMessage('I advance')}
    >
      Send
    </button>
  ),
}));
vi.mock('../TimelineRail', () => ({ TimelineRail: () => <aside data-testid="timeline-rail" /> }));
// The chronicle on the end screens (#2373) has its own test; here only which session it reads.
vi.mock('../game-content/StoryChronicle', () => ({
  ChronicleWay: ({ sessionId }: { sessionId: string }) => (
    <p data-testid="chronicle-way">{sessionId}</p>
  ),
  StoryChronicle: () => null,
}));
vi.mock('../game-content/TableContextCard', () => ({
  TableContextCard: () => <div data-testid="table-context-card" />,
}));
vi.mock('../../tactical/TacticalMapBoard', () => ({
  TacticalMapBoard: () => <div data-testid="tactical-map-board" />,
}));
vi.mock('@/components/safety/SafetyBanner', () => ({ SafetyBanner: () => <div>Safety</div> }));
// #2456: DeathScreen uses useNavigate; mock it for terminal-state tests.
// #1215: one shared mock, so a test can assert where the hero pick goes.
const routerMock = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => routerMock.navigate,
  };
});
const gamePanelControlsMock = vi.hoisted(() => ({
  calls: [] as Array<{ sessionId?: string | null }>,
}));
vi.mock('../game-content/GamePanelControls', () => ({
  GamePanelControls: (props: { sessionId?: string | null }) => {
    gamePanelControlsMock.calls.push(props);
    return <div>Panel controls</div>;
  },
}));

const sendMessage = vi.fn();
// #2048: the failed-turn Retry the handler offers, and whether the saved-reply reads run.
let mockFailedTurn = false;
let mockSavedReplyReading = false;
// #2456: configurable terminal state for death-screen tests.
let mockTerminalDeathState: {
  state: string;
  encounterId: string | null;
  receivedAt: number;
} | null = null;
/** #2320: the ending the handler reports; `endStory` makes it land on a mounted screen. */
let mockEnding: { summary: string; sessionId: string; receivedAt: number } | null = null;
let endStory: (ending: NonNullable<typeof mockEnding>) => void = () => {};
vi.mock('../message/MessageHandler', () => ({
  MessageHandler: ({
    children,
    onTerminalDeathStateChange,
    onCampaignCompletedStateChange,
  }: {
    onCampaignCompletedStateChange?: (state: typeof mockEnding) => void;
    children: (args: {
      handleSendMessage: typeof sendMessage;
      isProcessing: boolean;
      sendError: string | null;
      onRetry: () => Promise<void>;
      savedReplyReading: boolean;
      combatTurnUiState: typeof state.combatTurnUiState;
      onResumeTurn: typeof state.resumeCombatTurn;
      terminalDeathState: typeof mockTerminalDeathState;
    }) => React.ReactNode;
    onTerminalDeathStateChange?: (state: typeof mockTerminalDeathState) => void;
  }) => {
    // The real handler reports the terminal state up from the hook; the
    // mock does the same so GameMainContent can swap to the end state.
    React.useEffect(() => {
      onTerminalDeathStateChange?.(mockTerminalDeathState);
    }, [onTerminalDeathStateChange]);
    React.useEffect(() => {
      endStory = (ending) => onCampaignCompletedStateChange?.(ending);
      onCampaignCompletedStateChange?.(mockEnding);
    }, [onCampaignCompletedStateChange]);
    return children({
      handleSendMessage: sendMessage,
      isProcessing: false,
      sendError: mockFailedTurn ? 'Something went wrong while processing your turn.' : null,
      onRetry: mockFailedTurn ? async () => undefined : (undefined as never),
      savedReplyReading: mockSavedReplyReading,
      combatTurnUiState: state.combatTurnUiState,
      onResumeTurn: state.resumeCombatTurn,
      terminalDeathState: mockTerminalDeathState,
    });
  },
}));

const baseProps = {
  sessionId: 'session-1',
  campaignIdForHandler: 'campaign-1',
  characterIdForHandler: 'character-1',
  sessionData: {
    id: 'session-1',
    turn_count: 7,
    current_scene_description: 'Moonlight spills across the ruins. [ASSET:test]',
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

const handlerRef = { spellCastHandlerRef: { current: null } };

describe('GameMainContent overhaul behavior contract', () => {
  beforeEach(() => {
    state.combatChatPlaceholder = undefined;
    state.barInCombat = false;
    mockStoryMessages = [];
    state.queueStatus = 'idle';
    state.hasPendingRolls = false;
    state.pendingRequests = [];
    state.currentRoll = null;
    state.getterRoll = null;
    state.lastChapterLabel = undefined;
    state.combatTurnUiState = {
      holder: null,
      pendingIntent: null,
      preflight: 'idle',
      error: undefined,
    };
    state.resumeCombatTurn.mockClear();
    state.tacticalMap = null;
    sendMessage.mockClear();
    mockTerminalDeathState = null;
    mockSavedReplyReading = false;
    mockFailedTurn = false;
    document.body.replaceChildren();
    const header = document.createElement('div');
    const controls = document.createElement('div');
    const roll = document.createElement('div');
    roll.dataset.testid = 'table-roll-slot';
    roll.className = 'ir-table-roll-host';
    document.body.append(header, controls, roll);
    Object.assign(baseProps, {
      tableHeaderSlot: header,
      tableControlsSlot: controls,
      tableRollSlot: roll,
    });
  });

  it('keeps the live message, dice, quick-action, timeline, and input surfaces in the navy center stage', () => {
    const { container } = render(<GameMainContent {...baseProps} />);

    expect(screen.getByTestId('scene-header')).toHaveTextContent('THE LIVE CAMPAIGN');
    expect(screen.getByTestId('message-list')).toHaveTextContent('streamed DM narrative');
    expect(screen.getByTestId('dice-card')).toHaveTextContent('d20: 18');
    expect(screen.getByRole('button', { name: 'Quick action' })).toBeInTheDocument();
    expect(screen.getByTestId('timeline-rail')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('chat-input'));
    expect(sendMessage).toHaveBeenCalledWith('I advance');
    expect(container.firstChild).toMatchSnapshot();
  });

  it.each([
    [true, 'on the right'],
    [false, 'above'],
  ])('points the roll hint at the Table tray (wide: %s) (#2134)', (wide, where) => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: wide, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
    state.currentRoll = {
      id: 'save-1',
      status: 'pending',
      requestType: 'saving_throw',
      description: 'Wisdom saving throw',
    };
    render(<GameMainContent {...baseProps} />);

    expect(screen.getByTestId('chat-input')).toHaveAttribute(
      'data-disabled-reason',
      `Tap the Roll d20 ${where} to continue`,
    );
    vi.unstubAllGlobals();
  });

  it('preserves streaming and initial-greeting states', () => {
    state.queueStatus = 'processing';
    render(<GameMainContent {...baseProps} isGeneratingGreeting />);

    // #88: the wait moved from the composer line to the stream's writing row.
    expect(screen.queryByTestId('composer-status')).not.toBeInTheDocument();
    expect(screen.getByTestId('message-list')).toHaveTextContent('Dungeon Master is writing…');
    expect(screen.getByTestId('story-box')).not.toHaveTextContent('Checking whose turn');
    expect(screen.getByText('Your story is starting')).toBeInTheDocument();
    expect(screen.getByText(/for Test Character in Abyssal Descent/)).toBeInTheDocument();
    expect(screen.getByTestId('message-list')).toHaveAttribute('data-suppress-empty', 'true');
    expect(screen.getByTestId('chat-input')).toBeDisabled();
    expect(screen.getByTestId('chat-input')).toHaveAttribute(
      'data-disabled-reason',
      'You can type once the scene appears',
    );
  });

  // #865: a greeting generation that outlives its stall deadline swaps the
  // spinner for a retry control instead of spinning forever.
  it('offers a retry control on the opening-scene overlay once the wait has stalled', () => {
    const onRetryGreeting = vi.fn();
    render(
      <GameMainContent
        {...baseProps}
        isGeneratingGreeting
        greetingTimedOut
        onRetryGreeting={onRetryGreeting}
      />,
    );

    expect(screen.getByText('Your story is starting')).toBeInTheDocument();
    expect(screen.getByText(/taking longer than usual/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetryGreeting).toHaveBeenCalledTimes(1);
  });

  it('says why the opening scene did not come, with Try again (#2320)', () => {
    const onRetryGreeting = vi.fn();
    setOpeningFailure('The connection was lost. Your hero is saved.');
    render(
      <GameMainContent {...baseProps} isGeneratingGreeting onRetryGreeting={onRetryGreeting} />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('The connection was lost.');
    expect(screen.getByText('Your story has not started yet')).toBeInTheDocument();
    expect(screen.queryByText(/ten seconds/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetryGreeting).toHaveBeenCalledTimes(1);

    act(() => setOpeningFailure(null));
    expect(screen.getByText('Your story is starting')).toBeInTheDocument();
  });

  it('shows no retry control while the opening scene is within its deadline', () => {
    render(<GameMainContent {...baseProps} isGeneratingGreeting />);

    expect(screen.getByText('Your story is starting')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  // #2048 review: while the saved-reply reads run the server may already have applied the turn,
  // so the composer's Retry (a second send of the same input) is not offered.
  it('offers the composer Retry for a failed turn, and hides it while the saved-reply reads run (#2048)', () => {
    mockFailedTurn = true;
    // GameMainContent is memoized and the handler stub reads module state, so each case mounts fresh.
    const offered = render(<GameMainContent {...baseProps} />);
    expect(screen.getByTestId('chat-input')).toHaveAttribute('data-has-retry', 'true');
    offered.unmount();

    mockSavedReplyReading = true;
    const reading = render(<GameMainContent {...baseProps} />);
    expect(screen.getByTestId('chat-input')).not.toHaveAttribute('data-has-retry');
    expect(screen.getByText('Checking if the reply was saved…')).toHaveAttribute('role', 'status');
    reading.unmount();

    mockSavedReplyReading = false;
    render(<GameMainContent {...baseProps} />);
    expect(screen.getByTestId('chat-input')).toHaveAttribute('data-has-retry', 'true');
    expect(screen.queryByText('Checking if the reply was saved…')).not.toBeInTheDocument();
  });

  it('renders no dead retry button when no retry handler is wired', () => {
    render(<GameMainContent {...baseProps} isGeneratingGreeting greetingTimedOut />);

    expect(screen.getByText(/taking longer than usual/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  // #2418: the pill read the message queue, which only covers the database write of the player's
  // message. It must stay up for the whole wait for the DM, whatever the queue says.
  // #88: the pill is now the stream's writing row.
  it('keeps the "Dungeon Master is writing" row up for the whole DM call, not the queue write', async () => {
    state.queueStatus = 'idle';
    let answer!: () => void;
    const call = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const { rerender } = render(<GameMainContent {...baseProps} {...handlerRef} />);
    expect(screen.queryByText('Dungeon Master is writing…')).not.toBeInTheDocument();

    act(() => {
      void trackDmWait(call);
    });
    expect(screen.getByText('Dungeon Master is writing…')).toBeInTheDocument();
    // The queue write finishes long before the reply: the row stays.
    state.queueStatus = 'idle';
    rerender(<GameMainContent {...baseProps} {...handlerRef} />);
    expect(screen.getByText('Dungeon Master is writing…')).toBeInTheDocument();

    await act(async () => {
      answer();
      await call;
    });
    expect(screen.queryByText('Dungeon Master is writing…')).not.toBeInTheDocument();
  });

  it('scrolls the feed to its newest card when a cast resolves (#2418)', () => {
    render(<GameMainContent {...baseProps} {...handlerRef} />);
    const feed = screen.getByTestId('message-list');
    Object.defineProperty(feed, 'scrollHeight', { configurable: true, value: 900 });
    feed.scrollTop = 0;

    act(() => {
      beginSheetCast('Acid Splash');
      beginSheetCastCommit('Captain Sarah Reeves');
      reportSheetCastResult(
        formatCombatEngineParts(spellAction(SCHOLAR, REEVES), ENEMY_FAILS_SAVE, FIGHT_ROSTER)[0]
          .card,
      );
      finishSheetCast();
    });

    expect(feed.scrollTop).toBe(900);
    act(() => resetSheetCastProgress());
  });

  it('puts the pill away while a roll waits for the player, even with a DM call counted', async () => {
    state.currentRoll = {
      id: 'save-1',
      status: 'pending',
      requestType: 'saving_throw',
      description: 'Wisdom saving throw',
    };
    let answer!: () => void;
    const call = new Promise<void>((resolve) => {
      answer = resolve;
    });
    render(<GameMainContent {...baseProps} {...handlerRef} />);

    act(() => {
      void trackDmWait(call);
    });
    expect(screen.queryByText('Dungeon Master is writing…')).not.toBeInTheDocument();

    await act(async () => {
      answer();
      await call;
    });
  });

  it('hides the preflight banner out of combat but keeps the composer locked mid-turn (#219)', () => {
    state.combatTurnUiState = {
      holder: null,
      pendingIntent: null,
      preflight: 'running',
      error: undefined,
    };

    // No isCombatDetected: an ordinary out-of-combat turn.
    render(<GameMainContent {...baseProps} {...handlerRef} />);

    expect(screen.queryByText('Checking whose turn it is…')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Resume turn|Resuming/ })).not.toBeInTheDocument();
    // The lock itself is unchanged: the turn is still in flight.
    expect(screen.getByTestId('chat-input')).toBeDisabled();
  });

  it('hides the combat-turn recovery states out of combat too (#219)', () => {
    state.combatTurnUiState = {
      holder: null,
      pendingIntent: null,
      preflight: 'unknown',
      error: undefined,
    };

    render(<GameMainContent {...baseProps} {...handlerRef} />);

    expect(screen.queryByRole('button', { name: 'Resume turn' })).not.toBeInTheDocument();
    expect(screen.getByTestId('chat-input')).not.toBeDisabled();
  });

  it('blocks input while a dice request is pending', () => {
    state.currentRoll = {
      id: 'save-1',
      status: 'pending',
      requestType: 'saving_throw',
      description: 'Wisdom saving throw',
    };
    render(<GameMainContent {...baseProps} />);

    expect(screen.getByRole('status')).toHaveTextContent('Your roll: Wisdom saving throw');
    expect(screen.getByText('Tap the Roll d20 above')).toBeInTheDocument();
    expect(screen.getByTestId('chat-input')).toBeDisabled();
    expect(screen.getByTestId('chat-input')).toHaveAttribute(
      'data-disabled-reason',
      'Tap the Roll d20 above to continue',
    );
  });

  it('names the real die on a d100 roll, not "Roll d20" (#2068)', () => {
    state.currentRoll = {
      id: 'pct-1',
      status: 'pending',
      requestType: 'check',
      description: 'Wild magic surge',
      rollConfig: { dieType: 100, count: 1, modifier: 0 },
    };
    render(<GameMainContent {...baseProps} />);

    expect(screen.getByText('Tap the Roll d100 above')).toBeInTheDocument();
    expect(screen.getByTestId('chat-input')).toHaveAttribute(
      'data-disabled-reason',
      'Tap the Roll d100 above to continue',
    );
  });

  it('shows no Roll required badge in the composer strip (M-002, #84)', () => {
    state.currentRoll = {
      id: 'save-1',
      status: 'pending',
      requestType: 'saving_throw',
      description: 'Wisdom saving throw',
    };
    render(<GameMainContent {...baseProps} />);

    expect(screen.getByRole('status')).toHaveTextContent('Your roll: Wisdom saving throw');
    expect(screen.queryByText('Roll required')).not.toBeInTheDocument();
  });

  it('mounts the action bar above the chat box and hides it while a roll is pending (#90)', () => {
    state.barInCombat = true;
    state.combatChatPlaceholder =
      'Or describe what you do… e.g. “I feint high and cut at its legs”';
    const { unmount } = render(<GameMainContent {...baseProps} isCombatDetected />);
    const bar = screen.getByRole('toolbar', { name: 'Your actions' });
    const input = screen.getByTestId('chat-input');
    // The bar sits above the chat box in document order.
    expect(bar.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(input).toHaveAttribute(
      'data-placeholder',
      'Or describe what you do… e.g. “I feint high and cut at its legs”',
    );
    unmount();

    state.currentRoll = {
      id: 'attack-1',
      status: 'pending',
      requestType: 'attack',
      description: 'Longsword attack',
    };
    render(<GameMainContent {...baseProps} isCombatDetected />);
    expect(screen.queryByRole('toolbar', { name: 'Your actions' })).toBeNull();
  });

  it('opens the map sheet when the bar asks for move mode on a phone (#90)', () => {
    state.barInCombat = true;
    state.tacticalMap = { id: 'map-1' };
    render(<GameMainContent {...baseProps} isCombatDetected />);
    expect(screen.queryByRole('dialog', { name: 'Tactical map' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    expect(screen.getByRole('dialog', { name: 'Tactical map' })).toBeInTheDocument();
  });

  it('sends the end of a fight the action bar ended as a DM turn (#2133)', () => {
    state.barInCombat = true;
    render(<GameMainContent {...baseProps} isCombatDetected />);
    fireEvent.click(screen.getByRole('button', { name: 'Killing blow' }));
    expect(sendMessage.mock.calls).toEqual([['the end line', { intent: 'combat_end_turn' }]]);
  });

  it('tells the story column about each press on the action bar (#2132)', () => {
    state.barInCombat = true;
    render(<GameMainContent {...baseProps} isCombatDetected />);
    const story = screen.getByTestId('message-list');
    expect(story).not.toHaveAttribute('data-bar-actions');
    fireEvent.click(screen.getByRole('button', { name: 'Dodge' }));
    expect(story).toHaveAttribute('data-bar-actions', '1');
  });

  it('enables the composer after a move-only action and the NPC turn hand back to the player', () => {
    state.combatTurnUiState = {
      holder: 'player-1',
      pendingIntent: null,
      preflight: 'ready',
      error: undefined,
    };

    render(<GameMainContent {...baseProps} isCombatDetected />);

    expect(screen.getByTestId('chat-input')).not.toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Resume turn' })).toBeNull();
  });

  it('shows the dice-queue attack on the roll pill ahead of the combat checking pill', () => {
    state.currentRoll = {
      id: 'attack-1',
      status: 'pending',
      requestType: 'attack',
      description: 'Longsword attack vs …',
    };
    state.combatTurnUiState = {
      holder: null,
      pendingIntent: null,
      preflight: 'running',
      error: undefined,
    };

    render(<GameMainContent {...baseProps} isCombatDetected />);

    expect(screen.getByRole('status')).toHaveTextContent('Your roll: Longsword attack vs …');
    expect(screen.getByText('Tap the Roll d20 above')).toBeInTheDocument();
    expect(screen.queryByText('Checking whose turn it is…')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resume turn' })).not.toBeInTheDocument();
    expect(screen.getByTestId('chat-input')).toBeDisabled();
  });

  it('lets the queue label own the banner and lock even when a chat roll is also parsed', () => {
    state.currentRoll = {
      id: 'attack-1',
      status: 'pending',
      requestType: 'attack',
      description: 'Longsword attack vs …',
    };
    state.hasPendingRolls = true;
    state.pendingRequests = [{ type: 'saving throw', purpose: 'Wisdom saving throw' }];

    render(<GameMainContent {...baseProps} />);

    expect(screen.getByRole('status')).toHaveTextContent('Your roll: Longsword attack vs …');
    expect(screen.getByText('Tap the Roll d20 above')).toBeInTheDocument();
    expect(screen.queryByText(/Wisdom saving throw/)).not.toBeInTheDocument();
    expect(screen.queryByText(/saving throw roll above/)).not.toBeInTheDocument();
    expect(screen.getByTestId('chat-input')).toBeDisabled();
  });

  it('never shows the roll banner or locks input for a chat-parsed roll with no queued popup', () => {
    // #2234: engine prose "the-apprentice cast Acid Splash at …" parsed as a spell attack.
    // No queue entry means no dice popup, so there is nothing the player could click.
    state.hasPendingRolls = true;
    state.pendingRequests = [{ type: 'attack', purpose: 'Acid Splash spell attack' }];

    render(<GameMainContent {...baseProps} />);

    expect(screen.queryByText(/Your roll:/)).not.toBeInTheDocument();
    expect(screen.queryByText('Roll required')).not.toBeInTheDocument();
    expect(screen.queryByText(/Please complete/)).not.toBeInTheDocument();
    expect(screen.getByTestId('chat-input')).not.toBeDisabled();
  });

  it('drops the banner and lock once the queued roll is no longer pending', () => {
    state.currentRoll = {
      id: 'attack-1',
      status: 'cancelled',
      requestType: 'attack',
      description: 'Acid Splash spell attack vs Flavor-Elemental',
    };

    render(<GameMainContent {...baseProps} />);

    expect(screen.queryByText('Roll required')).not.toBeInTheDocument();
    expect(screen.getByTestId('chat-input')).not.toBeDisabled();
  });

  it('ignores a getCurrentDiceRoll result that is not on diceRollQueue state', () => {
    state.getterRoll = {
      id: 'stale-1',
      status: 'pending',
      requestType: 'attack',
      description: 'Stale longsword',
    };

    render(<GameMainContent {...baseProps} />);

    expect(screen.queryByText(/Stale longsword/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Your roll:/)).not.toBeInTheDocument();
    expect(screen.getByTestId('chat-input')).not.toBeDisabled();
  });

  it('shows Resume turn for an unknown holder and reruns the recovery preflight', () => {
    state.combatTurnUiState = {
      holder: null,
      pendingIntent: null,
      preflight: 'unknown',
      error: undefined,
    };

    render(<GameMainContent {...baseProps} isCombatDetected />);

    const resumeButton = screen.getByRole('button', { name: 'Resume turn' });
    expect(screen.getByTestId('composer-status')).toContainElement(resumeButton);
    expect(screen.getByTestId('message-list')).not.toHaveTextContent('Resume turn');
    expect(screen.getByTestId('story-box')).not.toHaveTextContent('Checking whose turn');
    expect(resumeButton).toBeInTheDocument();
    expect(screen.getByTestId('chat-input')).toBeDisabled();

    fireEvent.click(resumeButton);
    expect(state.resumeCombatTurn).toHaveBeenCalledTimes(1);
  });

  it('says in plain words that combat turn recovery failed (#2320)', () => {
    state.combatTurnUiState = {
      holder: 'npc-1',
      pendingIntent: null,
      preflight: 'failed',
      error: 'NPC turn runner unavailable',
    };

    render(<GameMainContent {...baseProps} isCombatDetected />);

    expect(screen.getByRole('status')).toHaveTextContent('We could not load whose turn it is.');
    expect(screen.queryByText(/NPC turn runner unavailable/)).toBeNull();
    expect(screen.getByTestId('chat-input')).toBeDisabled();
  });

  it('never shows an engine line in the scene subtitle (#2256)', () => {
    render(
      <GameMainContent
        {...baseProps}
        sessionData={
          {
            ...(baseProps.sessionData as unknown as Record<string, unknown>),
            current_scene_description:
              '⚙️ Engine: The Veteran rolled 14 + 5 = 19 vs AC 12 — HIT. The goblin reels back.',
          } as never
        }
      />,
    );

    const header = screen.getByTestId('scene-header');
    expect(header).not.toHaveTextContent('Engine:');
    expect(header).not.toHaveTextContent('⚙');
    expect(header).not.toHaveTextContent('rolled 14');
  });

  it('does not treat session turn_count as a campaign chapter number', () => {
    render(
      <GameMainContent
        {...baseProps}
        sessionData={
          {
            ...(baseProps.sessionData as unknown as Record<string, unknown>),
            turn_count: 15,
          } as never
        }
        showSceneBlurb={false}
      />,
    );

    expect(state.lastChapterLabel).toBe('Chapter 1');
    expect(screen.getByTestId('scene-header')).not.toHaveTextContent('Chapter 15');
  });
  describe('the last page of a finished one-shot (#2320)', () => {
    const ending = { summary: 'The garden is safe.', sessionId: 'session-1', receivedAt: 1 };
    afterEach(() => {
      mockEnding = null;
      mockCharacterRecord = { id: 'test-char-id', name: 'Test Character' };
    });

    it('stays until the player asks how it ended, and nothing more can be typed', () => {
      const onFallenChange = vi.fn();
      const onStoryEndedChange = vi.fn();
      render(
        <GameMainContent
          {...baseProps}
          onFallenChange={onFallenChange}
          onStoryEndedChange={onStoryEndedChange}
        />,
        { wrapper: MemoryRouter },
      );
      expect(screen.getByTestId('chat-input')).toBeInTheDocument();
      expect(onStoryEndedChange).toHaveBeenLastCalledWith(false);

      act(() => endStory(ending));
      expect(onStoryEndedChange).toHaveBeenLastCalledWith(true);

      expect(screen.getByTestId('message-list')).toHaveTextContent('streamed DM narrative');
      expect(screen.getByTestId('message-list')).toHaveAttribute('data-story-ended', 'true');
      expect(screen.getByText('The adventure is complete.')).toHaveAttribute('role', 'status');
      expect(screen.queryByTestId('chat-input')).toBeNull();
      expect(screen.queryByTestId('completion-screen')).toBeNull();
      const button = screen.getByRole('button', { name: 'See how it ended' });
      // A space bar pressed to scroll must not take the page away.
      expect(button).not.toHaveFocus();
      expect(onFallenChange).not.toHaveBeenCalledWith(true);

      fireEvent.click(button);
      expect(screen.getByTestId('completion-screen')).toBeInTheDocument();
      expect(screen.getByTestId('completion-screen-summary')).toHaveTextContent(ending.summary);
      expect(screen.getByTestId('chronicle-way')).toHaveTextContent(baseProps.sessionData.id);
      expect(screen.queryByTestId('message-list')).toBeNull();
      expect(onFallenChange).toHaveBeenLastCalledWith(true);
    });

    it('shows the XP of the ending when the sheet was read again before the press', () => {
      mockCharacterRecord = { id: 'test-char-id', name: 'Test Character', experience: 900 };
      const { rerender } = render(<GameMainContent {...baseProps} />, { wrapper: MemoryRouter });
      act(() => endStory(ending));

      // The refresh after the ending turn puts a new character object in the context.
      mockCharacterRecord = { ...mockCharacterRecord, experience: 1350 };
      rerender(<GameMainContent {...baseProps} showTracker />);
      fireEvent.click(screen.getByRole('button', { name: 'See how it ended' }));

      expect(screen.getByTestId('completion-screen-experience')).toHaveTextContent('1,350 XP');
    });

    it('has the portrait and who the hero is at once, not only after a reload (#2373)', () => {
      mockCharacterRecord = {
        id: 'test-char-id',
        name: 'Ilse',
        level: 5,
        race: { name: 'Elf' },
        class: { name: 'Wizard' },
        avatar_url: 'https://pictures.example.test/ilse.png',
      };
      render(<GameMainContent {...baseProps} />, { wrapper: MemoryRouter });
      act(() => endStory(ending));
      fireEvent.click(screen.getByRole('button', { name: 'See how it ended' }));
      expect(screen.getByText('Elf · Wizard · Level 5')).toBeInTheDocument();
      expect(screen.getByRole('img', { name: 'Ilse' })).toHaveAttribute(
        'src',
        expect.stringContaining('ilse.png'),
      );
    });

    it('shows no XP while the sheet is still the one from before the ending', () => {
      mockCharacterRecord = { id: 'test-char-id', name: 'Test Character', experience: 900 };
      render(<GameMainContent {...baseProps} />, { wrapper: MemoryRouter });
      act(() => endStory(ending));
      fireEvent.click(screen.getByRole('button', { name: 'See how it ended' }));
      expect(screen.queryByTestId('completion-screen-experience')).toBeNull();
    });

    it('an ending of another session changes nothing', () => {
      render(<GameMainContent {...baseProps} />, { wrapper: MemoryRouter });
      act(() => endStory({ ...ending, sessionId: 'session-9' }));
      expect(screen.getByTestId('chat-input')).toBeInTheDocument();
      expect(screen.queryByTestId('story-end-bar')).toBeNull();
    });
  });

  describe('roll tray and tactical map placement (#2252)', () => {
    it('portals the roll into the table roll slot, not into the stream or the composer', () => {
      state.currentRoll = {
        id: 'attack-1',
        status: 'pending',
        requestType: 'attack',
        description: 'Longsword attack vs Faceless Stalker',
      };
      render(<GameMainContent {...baseProps} isCombatDetected />);

      const rollButton = screen.getByRole('button', { name: 'Roll Dice' });
      const slot = screen.getByTestId('table-roll-slot');
      const stream = screen.getByTestId('message-list');
      const composer = screen.getByTestId('chat-input');

      expect(slot).toContainElement(rollButton);
      expect(stream).not.toContainElement(rollButton);
      expect(composer).not.toContainElement(rollButton);
      expect(screen.getByTestId('story-box')).not.toContainElement(rollButton);
    });

    it('leaves the table roll slot empty and shows no roll status when no roll is pending', () => {
      render(<GameMainContent {...baseProps} />);

      expect(screen.getByText('It opens when the DM asks for a roll.')).toBeInTheDocument();
      expect(
        screen.getByTestId('table-roll-slot').querySelector('.ir-stable-roll-slot'),
      ).toBeEmptyDOMElement();
      expect(screen.queryByRole('button', { name: 'Roll Dice' })).not.toBeInTheDocument();
      expect(screen.queryByText(/Your roll:/)).not.toBeInTheDocument();
    });

    it('keeps the tactical map out of the center column when the rail shows it', () => {
      state.tacticalMap = { id: 'map-1' };
      render(<GameMainContent {...baseProps} mapInRail />);

      expect(screen.queryByTestId('tactical-map-board')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Open map' })).not.toBeInTheDocument();
    });

    it('opens the map in a sheet above the dock, never over the tray or the composer', () => {
      state.tacticalMap = { id: 'map-1' };
      state.currentRoll = {
        id: 'attack-1',
        status: 'pending',
        requestType: 'attack',
        description: 'Longsword attack vs Faceless Stalker',
      };
      render(<GameMainContent {...baseProps} isLeftCollapsed />);

      expect(screen.queryByTestId('tactical-map-board')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Open map' }));

      const sheet = screen.getByRole('dialog', { name: 'Tactical map' });
      expect(sheet).toContainElement(screen.getByTestId('tactical-map-board'));
      // The sheet is not an ancestor of the tray or the chat box, and does not sit inside them.
      const slot = screen.getByTestId('table-roll-slot');
      const composer = screen.getByTestId('chat-input');
      expect(sheet).not.toContainElement(slot);
      expect(sheet).not.toContainElement(composer);
      expect(slot).not.toContainElement(sheet);
      expect(screen.getByRole('button', { name: 'Roll Dice' })).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Close map' }));
      expect(screen.queryByRole('dialog', { name: 'Tactical map' })).not.toBeInTheDocument();
    });

    it('offers no map button when there is no tactical map', () => {
      render(<GameMainContent {...baseProps} isLeftCollapsed />);
      expect(screen.queryByRole('button', { name: 'Open map' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Open full map' })).not.toBeInTheDocument();
      expect(screen.getByText('Map unavailable')).toBeInTheDocument();
    });
  });

  it('#2456: renders the death screen when terminalDeathState is set', () => {
    mockTerminalDeathState = {
      state: 'party_defeated',
      encounterId: 'encounter-789',
      receivedAt: Date.now(),
    };
    render(<GameMainContent {...baseProps} />);
    expect(screen.getByTestId('death-screen')).toBeInTheDocument();
  });

  it('#1431: the live death screen shows the portrait and identity, and fades in', () => {
    mockCharacterRecord = {
      id: 'test-char-id',
      name: 'The Scholar',
      image_url: 'https://example.test/scholar.png',
      race: { name: 'Human' },
      class: { name: 'Wizard' },
      level: 1,
    };
    mockTerminalDeathState = {
      state: 'party_defeated',
      encounterId: 'encounter-789',
      receivedAt: Date.now(),
    };
    try {
      render(<GameMainContent {...baseProps} />);
      expect(screen.getByRole('img', { name: 'The Scholar' })).toHaveAttribute(
        'src',
        'https://example.test/scholar.png',
      );
      expect(screen.getByText('Human · Wizard · Level 1')).toBeInTheDocument();
      expect(screen.getByTestId('death-screen')).toHaveClass('ir-end-fade-in');
    } finally {
      mockCharacterRecord = { id: 'test-char-id', name: 'Test Character' };
    }
  });

  it("#1215 session path: the fallen hero pick is enabled and opens this campaign's hero choice", () => {
    mockTerminalDeathState = {
      state: 'party_defeated',
      encounterId: 'encounter-789',
      receivedAt: Date.now(),
    };
    routerMock.navigate.mockClear();
    render(<GameMainContent {...baseProps} />);

    const chooseHero = screen.getByTestId('death-screen-new-character');
    expect(chooseHero).toBeEnabled();
    expect(screen.getByText(/Abyssal Descent goes on/)).toBeInTheDocument();
    fireEvent.click(chooseHero);
    expect(routerMock.navigate).toHaveBeenCalledWith('/app/characters/create?campaign=campaign-1');
  });

  it('#2517: a defeated session renders no composer under the death screen', () => {
    mockTerminalDeathState = {
      state: 'party_defeated',
      encounterId: 'encounter-789',
      receivedAt: Date.now(),
    };
    render(<GameMainContent {...baseProps} />);
    expect(screen.getByTestId('death-screen')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-input')).not.toBeInTheDocument();
  });

  it('#2517: the killing turn’s story survives the swap into the end state', () => {
    mockTerminalDeathState = {
      state: 'party_defeated',
      encounterId: 'encounter-789',
      receivedAt: Date.now(),
    };
    // The killing turn as history holds it: the player's last action, the
    // engine rows, and the DM reply. MessageContext lives above the game
    // column, so the swap retains the story while omitting the engine row.
    mockStoryMessages = [
      { id: 'm1', text: 'I stay in melee and attack again. I will not retreat.', sender: 'player' },
      {
        id: 'm2',
        text: 'Vitruvian Spider rolled 11 + 3 = 14 vs AC 11 — HIT. The Scholar is dead.',
        sender: 'system',
      },
      { id: 'm3', text: 'The spider’s fangs find the gap in your guard.', sender: 'dm' },
    ];
    render(<GameMainContent {...baseProps} />);
    expect(screen.getByTestId('death-screen')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('death-screen-read-story'));
    expect(screen.getByTestId('death-screen-story-log')).toBeInTheDocument();
    expect(
      screen.getByText('I stay in melee and attack again. I will not retreat.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/The Scholar is dead/)).not.toBeInTheDocument();
    expect(screen.getByText('The spider’s fangs find the gap in your guard.')).toBeInTheDocument();
    // And the end state still owns the page: no composer comes back.
    expect(screen.queryByTestId('chat-input')).not.toBeInTheDocument();
  });

  it('forwards the resolved sessionId to GamePanelControls on a continuation URL with no session query', () => {
    gamePanelControlsMock.calls.length = 0;
    render(
      <MemoryRouter initialEntries={['/app/game/c1?character=h1']}>
        <GameMainContent
          {...baseProps}
          sessionId="resolved-session-uuid"
          sessionData={
            {
              ...(baseProps.sessionData as unknown as Record<string, unknown>),
              id: 'resolved-session-uuid',
            } as never
          }
        />
      </MemoryRouter>,
    );

    expect(gamePanelControlsMock.calls.at(-1)?.sessionId).toBe('resolved-session-uuid');
  });

  it('renders a Home link to /app left of the panel buttons without ending the session (#1705)', () => {
    const updateGameSessionState = vi.fn();
    render(<GameMainContent {...baseProps} updateGameSessionState={updateGameSessionState} />);

    const homeLink = screen.getByRole('link', { name: 'Back to your adventures' });
    const panelsNav = screen.getByRole('navigation', { name: 'Table panels' });

    expect(homeLink).toHaveAttribute('href', '/app');
    expect(
      homeLink.compareDocumentPosition(panelsNav) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    homeLink.addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(homeLink);
    expect(updateGameSessionState).not.toHaveBeenCalled();
  });
});

describe('GameMainContent dying outside a fight (#1811)', () => {
  afterEach(() => {
    mockCharacterRecord = { id: 'test-char-id', name: 'Test Character' };
  });

  it('shows You are dying on the composer when the hero is dying and not in a fight', () => {
    mockCharacterRecord = {
      id: 'test-char-id',
      name: 'Test Character',
      character_stats: { current_hit_points: 0, vital_state: 'dying' },
    };
    render(<GameMainContent {...baseProps} isCombatDetected={false} />);
    // #2383: what to do, and what 10 or more means.
    expect(screen.getByTestId('dying-status')).toHaveTextContent(
      'You are dying. Send any message to roll a death save. 10 or more is a success. Three successes save you, three failures kill you.',
    );
  });

  it('rolls one death save for two quick presses of Send', async () => {
    mockCharacterRecord = {
      id: 'test-char-id',
      name: 'Test Character',
      character_stats: { current_hit_points: 0, vital_state: 'dying' },
    };
    let settle = (): void => {};
    sendMessage.mockClear();
    sendMessage.mockImplementationOnce(
      () => new Promise<void>((resolve) => (settle = resolve)) as never,
    );
    render(<GameMainContent {...baseProps} isCombatDetected={false} />);
    fireEvent.click(screen.getByTestId('chat-input'));
    fireEvent.click(screen.getByTestId('chat-input'));
    expect(sendMessage).toHaveBeenCalledTimes(1);

    await act(async () => settle());
    fireEvent.click(screen.getByTestId('chat-input'));
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it('does not show You are dying while a fight is live', () => {
    mockCharacterRecord = {
      id: 'test-char-id',
      name: 'Test Character',
      character_stats: { current_hit_points: 0, vital_state: 'dying' },
    };
    render(<GameMainContent {...baseProps} isCombatDetected />);
    expect(screen.queryByTestId('dying-status')).not.toBeInTheDocument();
  });
});
