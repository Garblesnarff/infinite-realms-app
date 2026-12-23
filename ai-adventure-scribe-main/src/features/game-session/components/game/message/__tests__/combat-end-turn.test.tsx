/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * #2133: a fight that ended from the action bar gets one DM turn that tells its end. Real send
 * queue, send handler, message provider and cache, `useAIResponse` and `AIService`. The server is
 * an in-memory list, and the DM is stubbed at the client that posts `/generate`.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { looksLikeCombatIntent } from '../../../../../../../shared/combat-intent-prefilter';
import { formatCombatEndLine } from '../../../../../../../shared/combat-outcome-transcript';
import { END_REASON_KEYS } from '../../../../../../../shared/player-combat-wording';
import postCombatContext from '../../../../../../../shared/test-fixtures/post-combat-context-2133.json';
import { useMessageHandlerLogic } from '../use-message-handler-logic';

import type { ChatMessage } from '@/types/game';

import { MessageProvider, useMessageContext } from '@/contexts/MessageContext';
import { isRestRequest } from '@/hooks/ai/combat-notice';
import {
  hasPendingPlayerRoll,
  requestPlayerAttackRoll,
  setPlayerRollHost,
  settlePendingPlayerRoll,
} from '@/services/combat/player-roll-bridge';
import { parseDiceCommand } from '@/utils/diceCommandParser';

const SESSION = 'session-1';
const PENDING_KEY = 'ir:combat-end-facts-pending:';

const { generateText, getTacticalMapContext, server, toast, report, combat, dice } = vi.hoisted(
  () => ({
    dice: { pendingRolls: [] as any[], cancel: vi.fn() },
    generateText: vi.fn(),
    getTacticalMapContext: vi.fn(),
    server: { rows: [] as any[] },
    toast: vi.fn(),
    report: vi.fn(),
    combat: {
      state: { isInCombat: true, activeEncounter: { sessionId: 'session-1' } } as any,
      refreshCombatState: vi.fn(async () => null),
      recordDeathSaveTally: vi.fn(),
    },
  }),
);

vi.mock('@/infrastructure/api', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  llmApiClient: { generateText },
}));
vi.mock('@/services/user-data-api', () => ({
  isTerminalDefeatError: () => false,
  userDataApi: {
    listSessionMessages: vi.fn(async () => ({
      messages: server.rows.map((row) => ({ ...row })),
      total: server.rows.length,
    })),
    saveSessionMessages: vi.fn(async (_session: string, row: any) => {
      server.rows = [...server.rows.filter((saved) => saved.id !== row.id), { ...row }];
      return {};
    }),
    getSessionContext: vi.fn(async () => ({
      id: 'session-1',
      campaign_id: 'c',
      character_id: 'ch',
      campaign: { id: 'c', name: 'The Cage' },
      character: { id: 'ch', name: 'Hero' },
    })),
    getTacticalMapContext,
    reportClientFailure: report,
  },
}));
vi.mock('@/services/narrative/scene-state-client', () => ({
  fetchSceneState: vi.fn(async () => null),
}));
vi.mock('@/services/memory-manager', () => ({
  MemoryManager: {
    getRelevantMemories: vi.fn(async () => []),
    saveMemories: vi.fn(),
    extractMemories: vi.fn(async () => ({ memories: [] })),
  },
}));
vi.mock('@/hooks/ai/session-logger', () => ({
  logIncomingRolls: vi.fn(async () => undefined),
  logRollRequests: vi.fn(async () => undefined),
}));
vi.mock('@/services/voice-consistency-service', () => ({
  voiceConsistencyService: { processVoiceAssignments: vi.fn(async () => undefined) },
}));
vi.mock('@/hooks/use-session-story-socket', () => ({ useSessionStorySocket: () => vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'user-1' }, userPlan: 'pro' }),
}));
vi.mock('@/contexts/MemoryContext', () => ({
  useMemoryContext: () => ({ extractMemories: vi.fn(async () => undefined) }),
}));
vi.mock('@/contexts/GameContext', () => ({
  useGame: () => ({
    processAiResponse: vi.fn(),
    setGamePhase: vi.fn(),
    cancelDiceRoll: dice.cancel,
    state: { currentPhase: 'exploration', diceRollQueue: { pendingRolls: dice.pendingRolls } },
  }),
}));
vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({ state: { character: null }, dispatch: vi.fn() }),
}));
vi.mock('@/contexts/CombatContext', () => ({ useCombat: () => combat }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }), toast }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/lib/auth-gate', () => ({ waitForAuth: vi.fn(async () => undefined) }));
vi.mock('../saved-dm-reply', () => ({
  readSavedDmReply: vi.fn(async () => null),
  waitForSavedDmReply: vi.fn(async () => null),
}));
vi.mock('@/features/game-session/components/game/session/SessionValidator', () => ({
  useSessionValidator: () => vi.fn(async () => true),
}));

const END_LINE = formatCombatEndLine('last_hostile_defeated')!;
const NARRATION = 'Silence settles over the broken cage.';
const reply = JSON.stringify({ text: NARRATION, narration_segments: [], options: [] });

let handler: ReturnType<typeof useMessageHandlerLogic>;
let messages: ChatMessage[] = [];
let mounts = 0;
const realNow = Date.now.bind(Date);
const updateGameSessionState = vi.fn(async () => undefined);

const Harness = () => {
  messages = useMessageContext().messages;
  handler = useMessageHandlerLogic({
    sessionId: SESSION,
    campaignId: 'c',
    characterId: 'ch',
    turnCount: 4,
    updateGameSessionState,
  });
  return null;
};

/** The session as the tab holds it when the bar's last blow lands: the fight seen, then over. */
async function mountAfterFight() {
  // `AIService` joins equal calls made within two seconds: each mount is a later time.
  mounts += 1;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + mounts * 10_000);
  server.rows = [
    { id: 'dm-1', message: 'The ape rattles its cage.', speaker_type: 'dm', context: {} },
    {
      id: 'end-1',
      message: `⚙️ Engine: Hero hit Ape for 15 damage.\n\n${END_LINE}`,
      speaker_type: 'system',
      context: { combat_ended: true },
    },
  ].map((row, index) => ({
    ...row,
    session_id: SESSION,
    sequence_number: index + 1,
    timestamp: `2026-01-01T00:00:0${index}.000Z`,
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MessageProvider sessionId={SESSION}>
        <Harness />
      </MessageProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(messages).toHaveLength(2));
  expect(window.sessionStorage.getItem(PENDING_KEY + SESSION)).toBe('1');
}

const endTurn = () =>
  act(async () => handler.handleSendMessage(END_LINE, { intent: 'combat_end_turn' }));

/** The posted body, less this one request's own random row id. */
const bodyOf = (call: any): string => {
  const { dmReply, ...params } = call;
  return JSON.stringify({ ...params, dmReply: { ...dmReply, messageId: 'row' } });
};

describe('the DM tells the end of a fight the action bar ended (#2133)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    generateText.mockResolvedValue(reply);
    getTacticalMapContext.mockImplementation(async () => ({
      ok: true,
      json: async () => ({ ...postCombatContext, deliveryToken: 'tok-2133' }),
    }));
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('asks once, shows the narration, and adds no player row and no turn', async () => {
    await mountAfterFight();
    await endTurn();
    await waitFor(() => expect(messages.at(-1)?.text).toContain(NARRATION));

    expect(generateText).toHaveBeenCalledTimes(1);
    expect(generateText.mock.calls[0][0].prompt).toContain('THE FIGHT IS OVER');
    expect(messages.filter((row) => row.sender === 'player')).toEqual([]);
    expect(server.rows.filter((row) => row.speaker_type === 'player')).toEqual([]);
    const counts = (updateGameSessionState.mock.calls as any[]).map(
      ([update]) => update({ turn_count: 4 }).turn_count,
    );
    expect(counts.every((count) => count === 4)).toBe(true);
    expect(handler.isProcessing).toBe(false);

    // The fight's end is told: a second ask for the same fight makes no request.
    await endTurn();
    expect(generateText).toHaveBeenCalledTimes(1);
  });

  it('posts the bytes a typed message with the same words posts', async () => {
    await mountAfterFight();
    await endTurn();
    const ended = bodyOf(generateText.mock.calls[0][0]);
    cleanup();
    window.sessionStorage.clear();
    generateText.mockClear();

    await mountAfterFight();
    await act(async () => handler.handleSendMessage(END_LINE));

    expect(messages.some((row) => row.sender === 'player')).toBe(true);
    expect(bodyOf(generateText.mock.calls[0][0])).toBe(ended);
  });

  it('makes no request when a message the player sent first told the end', async () => {
    await mountAfterFight();
    await act(async () => {
      const typed = handler.handleSendMessage('I look around.');
      await Promise.all([
        typed,
        handler.handleSendMessage(END_LINE, { intent: 'combat_end_turn' }),
      ]);
    });
    expect(generateText).toHaveBeenCalledTimes(1);
    expect(generateText.mock.calls[0][0].prompt).toContain('THE FIGHT IS OVER');
  });

  it('shows nothing and blocks nothing when the call fails, and keeps the facts', async () => {
    await mountAfterFight();
    const before = messages.map((row) => row.text);
    generateText.mockImplementation(async (params: any) => {
      params.onStream?.('The ape cr');
      // The half sentence is on screen before the stream breaks.
      await new Promise((ok) => setTimeout(ok, 20));
      throw new Error('provider down');
    });
    await endTurn();

    expect(generateText).toHaveBeenCalled();
    expect(messages.map((row) => row.text)).toEqual(before);
    expect(server.rows).toHaveLength(2);
    expect(toast).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
    expect(handler.sendError).toBeNull();
    expect(handler.isProcessing).toBe(false);

    // The player's next message still tells the DM how the fight ended.
    generateText.mockClear();
    generateText.mockResolvedValue(reply);
    await act(async () => handler.handleSendMessage('I look around.'));
    expect(generateText.mock.calls[0][0].prompt).toContain('THE FIGHT IS OVER');
  });

  describe('with rolls still waiting on the player', () => {
    const STEALTH = {
      id: 'roll-1',
      status: 'pending',
      requestType: 'check',
      description: 'Stealth',
    };
    beforeEach(() => {
      dice.pendingRolls = [STEALTH];
      setPlayerRollHost({ present: () => ({ rollId: 'attack-1', dismiss: vi.fn() }) });
      void requestPlayerAttackRoll({ label: 'attack Greataxe' } as any);
      expect(hasPendingPlayerRoll()).toBe(true);
    });
    afterEach(() => {
      settlePendingPlayerRoll({ d20: null });
      setPlayerRollHost(null);
      dice.pendingRolls = [];
    });
    const tookRollLines = () =>
      messages.filter((row) => row.text.includes('because you took another action'));

    it.each(['answers', 'fails'])('leaves them open when the call %s', async (outcome) => {
      if (outcome === 'fails') generateText.mockRejectedValue(new Error('provider down'));
      await mountAfterFight();
      await endTurn();

      expect(generateText).toHaveBeenCalled();
      expect(hasPendingPlayerRoll()).toBe(true);
      expect(dice.cancel).not.toHaveBeenCalled();
      expect(tookRollLines()).toEqual([]);
    });

    it('still sets them aside for a message the player types', async () => {
      await mountAfterFight();
      await act(async () => handler.handleSendMessage('I look around.'));

      expect(hasPendingPlayerRoll()).toBe(false);
      expect(dice.cancel).toHaveBeenCalledWith('roll-1');
      await waitFor(() => expect(tookRollLines()).toHaveLength(2));
    });
  });

  it.each(END_REASON_KEYS)('the end line for %s is no attack, rest or dice command', (reason) => {
    const line = formatCombatEndLine(reason)!;
    expect(looksLikeCombatIntent(line)).toBe(false);
    expect(isRestRequest(line)).toBe(false);
    expect(parseDiceCommand(line)).toBeNull();
  });
});
