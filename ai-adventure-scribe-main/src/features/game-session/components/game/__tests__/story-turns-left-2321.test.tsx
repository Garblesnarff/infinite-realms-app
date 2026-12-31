/**
 * #2321: the first word about the daily limit was the refusal, and it could come between an action
 * and its dice result. The game now says what the server has left, from three turns on.
 *
 * Real: GameMainContent, MessageHandler with its send queue, ChatInput, the REST client.
 * Stubbed: `fetch`, which answers with the body the real quota route gives (shared fixture, held
 * by story-turns-left-2321.real-db.test.ts), and the DM (`getAIResponse`), which spends the units.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  dailyStoryTurns,
  quotaStatusBody,
  type QuotaFixturePlan,
} from '../../../../../../shared/test-fixtures/story-turns-left-2321';
import { GameMainContent } from '../game-content/GameMainContent';
import {
  FOCUS_READ_GAP_MS,
  NO_TURN_LEFT_MESSAGE,
  storyTurnsFromQuota,
} from '../message/story-turns-left';

import type { SpellCastHandlerRef } from '../spell-cast-handler';

import { QuotaExceededError } from '@/infrastructure/api/rest-client';

const NOW = new Date('2026-12-25T20:00:00.000Z');
const RESET = '2026-12-26T00:00:00.000Z';
const RESET_TEXT = new Date(RESET).toLocaleString(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

/** The server's side: the units of today, and the DM that spends them. */
const server = vi.hoisted(() => ({
  plan: 'free' as 'free' | 'pro' | 'tester',
  remaining: 15,
  resetAt: '',
  status: 200,
  reads: 0,
}));
const harness = vi.hoisted(() => ({
  userId: 'user-1' as string | undefined,
  inFight: false,
  getAIResponse: vi.fn(),
  sendMessage: vi.fn(),
  currentRoll: null as string | null,
  /** The plan of the sign-in: the voice, the heroes and the chronicle follow it. */
  userPlan: 'free',
  refreshUserPlan: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useOptionalAuth: () =>
    harness.userId
      ? {
          user: { id: harness.userId },
          userPlan: harness.userPlan,
          refreshUserPlan: harness.refreshUserPlan,
        }
      : undefined,
}));
vi.mock('@/lib/auth-gate', () => ({ waitForAuth: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/hooks/use-ai-response', () => ({
  useAIResponse: () => ({ getAIResponse: harness.getAIResponse }),
}));
vi.mock('@/contexts/MemoryContext', () => ({
  useMemoryContext: () => ({ extractMemories: vi.fn().mockResolvedValue(undefined) }),
}));
vi.mock('@/contexts/MessageContext', () => {
  const messages: unknown[] = [];
  const value = {
    messages,
    messagesReady: true,
    isLoading: false,
    sendMessage: harness.sendMessage,
    updateMessage: vi.fn(),
    removeMessage: vi.fn(),
    queueStatus: 'idle',
  };
  return { useMessageContext: () => value };
});
vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({ state: { character: null }, dispatch: vi.fn() }),
  useOptionalCharacter: () => undefined,
}));
vi.mock('@/contexts/CampaignContext', () => ({
  useCampaign: () => ({ state: { campaign: { id: 'campaign-1', name: 'Stranger Feast' } } }),
  useOptionalCampaign: () => undefined,
}));
vi.mock('@/contexts/GameContext', () => ({
  useGame: () => ({
    processAiResponse: vi.fn(),
    state: {
      isInCombat: harness.inFight,
      diceRollQueue: {
        currentRollId: harness.currentRoll,
        pendingRolls: harness.currentRoll
          ? [
              {
                id: harness.currentRoll,
                requestType: 'skill_check',
                description: 'Stealth check',
                rollConfig: { dieType: 20, count: 1, modifier: 0 },
                timestamp: new Date(0),
                status: 'pending',
              },
            ]
          : [],
      },
    },
  }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/utils/safetyCommands', () => ({
  checkSafetyCommands: vi.fn().mockResolvedValue({ isSafetyCommand: false }),
  processSafetyCommand: vi.fn(),
}));
vi.mock('@/utils/error-handler', () => ({ handleAsyncError: vi.fn() }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('../session/SessionValidator', () => ({
  useSessionValidator: () => vi.fn().mockResolvedValue(true),
}));
vi.mock('../message/use-held-entry-recovery', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHeldEntryRecovery: vi.fn(),
}));
vi.mock('../message/saved-dm-reply', () => ({
  readSavedDmReply: vi.fn().mockResolvedValue(null),
  waitForSavedDmReply: vi.fn().mockResolvedValue(null),
}));
vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useParams: () => ({}),
}));
vi.mock('../overhaul/useOverhaulViewModel', () => ({
  useOverhaulViewModel: () => ({
    scene: { title: 'STRANGER FEAST', blurb: '' },
    party: [],
    combat: { active: harness.inFight, round: 1, combatants: [] },
  }),
}));
vi.mock('../overhaul/CombatTurnBar', () => ({ CombatTurnBarLive: () => null }));
vi.mock('../overhaul/SceneHeader', () => ({ SceneHeader: () => null }));
vi.mock('../game-content/TableContextCard', () => ({ TableContextCard: () => null }));
vi.mock('../game-content/GamePanelControls', () => ({ GamePanelControls: () => null }));
vi.mock('../CombatActionBar', () => ({
  CombatActionBarLive: () => null,
  useCombatChatPlaceholder: () => undefined,
}));
vi.mock('../dying/DyingComposerSlot', () => ({
  DyingComposerSlot: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('../../chat/MessageList', () => ({ MessageList: () => null }));
vi.mock('../../story-map/RegionMapOffer', () => ({ RegionMapOffer: () => null }));
vi.mock('../TimelineRail', () => ({ TimelineRail: () => null }));
vi.mock('../../tactical/TacticalMapProvider', () => ({ useTacticalMapContext: () => undefined }));
vi.mock('../../tactical/TacticalMapBoard', () => ({ TacticalMapBoard: () => null }));
vi.mock('@/components/safety/SafetyBanner', () => ({ SafetyBanner: () => null }));
vi.mock('@/hooks/use-starter-campaigns', () => ({
  useStarterCampaigns: () => ({ campaigns: [], isLoading: false }),
}));

const props = {
  sessionId: 'session-2321',
  campaignIdForHandler: 'campaign-1',
  characterIdForHandler: 'char-1',
  sessionData: { id: 'session-2321', turn_count: 2 } as never,
  updateGameSessionState: vi.fn().mockResolvedValue(undefined),
  showSceneBlurb: false,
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

const settle = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
};
const line = (): string | null => screen.queryByTestId('story-turns-left')?.textContent ?? null;

const openGame = async (
  plan: QuotaFixturePlan,
  remaining: number,
  more: Partial<typeof props> = {},
): Promise<ReturnType<typeof render>> => {
  Object.assign(server, { plan, remaining });
  const view = render(<GameMainContent {...props} {...more} />);
  await settle();
  return view;
};
const write = async (text: string): Promise<void> => {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  });
  await settle();
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  sessionStorage.clear();
  Object.assign(server, { plan: 'free', remaining: 15, resetAt: RESET, status: 200, reads: 0 });
  Object.assign(harness, { userId: 'user-1', inFight: false, currentRoll: null });
  harness.sendMessage.mockReset().mockResolvedValue(undefined);
  // The DM answers a turn for one unit, and the route refuses when none is left.
  harness.getAIResponse.mockReset().mockImplementation(async () => {
    if (server.remaining === 0) throw new QuotaExceededError('API 402', server.resetAt);
    server.remaining -= 1;
    return { text: 'The door opens.', sender: 'dm', rollRequests: [] };
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      if (!String(input).endsWith('/v1/llm/quota')) return new Response('{}', { status: 404 });
      server.reads += 1;
      return new Response(
        JSON.stringify(
          quotaStatusBody(server.plan, server.remaining, {
            daily: server.resetAt,
            monthly: '2027-01-01T00:00:00.000Z',
          }),
        ),
        { status: server.status, headers: { 'content-type': 'application/json' } },
      );
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the game says how many story turns are left today (#2321)', () => {
  it('counts down from three, once for each finished turn, and says when the limit ends', async () => {
    await openGame('free', 5);
    expect(line()).toBeNull();
    expect(server.reads).toBe(1);

    await write('I open the door');
    expect(line()).toBeNull();
    await write('I go in');
    expect(line()).toBe('3 story turns left today');
    await write('I look around');
    expect(line()).toBe('2 story turns left today');
    await write('I sit down');
    expect(line()).toBe('1 story turn left today. If the DM asks for a roll, you need 2.');
    await write('I wait');
    expect(line()).toBe(
      `You've reached today's story turn limit. It resets ${RESET_TEXT}. Send your message after the reset, or upgrade to Legend on your Account page for higher limits.`,
    );
    expect(server.reads).toBe(6);
  });

  it('does not say that a roll needs 2 while the roll of that turn waits', async () => {
    harness.currentRoll = 'roll-1';
    await openGame('free', 1);
    expect(line()).toBe('1 story turn left today');
  });

  it('is right after a failed turn whose unit was given back', async () => {
    await openGame('free', 3);
    harness.getAIResponse.mockRejectedValueOnce(new Error('the storyteller did not answer'));
    await write('I open the door');
    expect(harness.getAIResponse).toHaveBeenCalledTimes(1);
    expect(line()).toBe('3 story turns left today');
    expect(server.reads).toBe(2);
  });

  it('reads again when the player comes back to the tab, at most once in the gap', async () => {
    await openGame('free', 3);
    // Two turns were played in another tab.
    server.remaining = 1;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(FOCUS_READ_GAP_MS);
    });
    expect(line()).toContain('1 story turn left today');
    expect(server.reads).toBe(2);
  });

  it('reads the plan of the sign-in again when he paid on another device, and only then (#2393)', async () => {
    harness.refreshUserPlan.mockReset().mockImplementation(async () => {
      harness.userPlan = server.plan;
    });
    const comeBack = (): Promise<void> =>
      act(async () => {
        window.dispatchEvent(new Event('focus'));
        await vi.advanceTimersByTimeAsync(FOCUS_READ_GAP_MS);
      });
    await openGame('free', 3);
    await comeBack();
    expect(harness.refreshUserPlan).not.toHaveBeenCalled();
    server.plan = 'pro';
    await comeBack();
    expect(harness.refreshUserPlan).toHaveBeenCalledTimes(1);
    await write('I open the door');
    await comeBack();
    expect(harness.refreshUserPlan).toHaveBeenCalledTimes(1);
    harness.userPlan = 'free';
  });

  it('takes the line away at the reset', async () => {
    await openGame('free', 0);
    expect(line()).toContain('It resets');
    Object.assign(server, { remaining: 15, resetAt: '2026-12-27T00:00:00.000Z' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000 + 1100);
    });
    expect(line()).toBeNull();
    expect(server.reads).toBe(2);
  });

  it('counts the opening scene: the first read is after it', async () => {
    const view = await openGame('free', 4, { isGeneratingGreeting: true });
    expect(server.reads).toBe(0);
    server.remaining = 3;
    view.rerender(<GameMainContent {...props} />);
    await settle();
    expect(line()).toBe('3 story turns left today');
    expect(server.reads).toBe(1);
  });

  it('shows no line when the count is not known', async () => {
    server.status = 503;
    await openGame('free', 0);
    expect(server.reads).toBe(1);
    expect(line()).toBeNull();
  });

  it('forgets a count that could not be read again', async () => {
    await openGame('free', 3);
    server.status = 500;
    await write('I open the door');
    expect(line()).toBeNull();
  });
});

describe('what each plan reads (#2321)', () => {
  it.each([0, 1, 3])('a tester reads nothing with %i left', async (remaining) => {
    await openGame('tester', remaining);
    expect(server.reads).toBe(1);
    expect(line()).toBeNull();
  });

  it('Legend counts down at its own limit and is never told to upgrade', async () => {
    await openGame('pro', 3);
    expect(dailyStoryTurns('pro')).toBe(40);
    expect(line()).toBe('3 story turns left today');
    server.remaining = 1;
    await write('I open the door');
    expect(line()).toBe(
      `You've reached today's story turn limit. It resets ${RESET_TEXT}. Send your message after the reset.`,
    );

    // The refusal by the message box does not say it either.
    await write('I go in');
    expect(screen.getByRole('alert')).toHaveTextContent(NO_TURN_LEFT_MESSAGE);
    expect(line()).toContain("today's story turn limit");
    expect(document.body.textContent).not.toMatch(/upgrade/i);
  });

  it('a refused free player reads the limit one time, and has Retry', async () => {
    await openGame('free', 0);
    await write('I open the door');
    expect(document.body.textContent?.match(/story turn limit/g)).toHaveLength(1);
    expect(line()).toContain('upgrade to Legend');
    expect(screen.getByRole('alert')).toHaveTextContent(NO_TURN_LEFT_MESSAGE);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('a refused player whose count is not known reads the whole refusal', async () => {
    server.status = 503;
    await openGame('free', 0);
    await write('I open the door');
    expect(screen.getByRole('alert')).toHaveTextContent(`It resets ${RESET_TEXT}`);
    expect(line()).toBeNull();
  });

  it.each([
    ['nothing', null],
    ['an empty body', {}],
    ['a count that is no number', { plan: 'free', remaining: '2', resetAt: RESET }],
    ['a negative count', { plan: 'free', remaining: -1, resetAt: RESET }],
    ['no reset time', { plan: 'free', remaining: 2 }],
    ['a plan it does not know', { plan: 'gold', remaining: 2, resetAt: RESET }],
  ])('does not make a count from %s', (_name, body) => {
    expect(storyTurnsFromQuota(body)).toBeNull();
  });
});

describe('in a fight (#2321)', () => {
  beforeEach(() => {
    harness.inFight = true;
  });

  it('at 1 it names what costs two there', async () => {
    await openGame('free', 1);
    expect(line()).toBe('1 story turn left today. A written action can need 2.');
  });

  it('at 0 it says that the buttons still work', async () => {
    await openGame('free', 0);
    expect(line()).toBe(
      `You've reached today's story turn limit. It resets ${RESET_TEXT}. Attack, Move and End turn still work.`,
    );
  });
});
