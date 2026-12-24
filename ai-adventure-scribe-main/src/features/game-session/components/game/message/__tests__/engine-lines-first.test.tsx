/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * #144: the engine's lines are on screen while the DM is still narrating them, once. Real send
 * handler, real message provider, queue and cache, real MessageList and real resolution step.
 * The server is an in-memory list and the DM is a deferred promise.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageList } from '../../../chat/MessageList';
import { useMessageHandlerLogic } from '../use-message-handler-logic';

import { MessageProvider } from '@/contexts/MessageContext';

const { chatWithDM, execute, getAIResponse, server, shown, updates } = vi.hoisted(() => ({
  chatWithDM: vi.fn(),
  execute: vi.fn(),
  getAIResponse: vi.fn(),
  server: { run: 0, rows: [] as any[], rewrite: (text: string) => text },
  shown: { messages: [] as any[], log: [] as any[][] },
  updates: { gate: false },
}));

vi.mock('@/services/user-data-api', () => ({
  isTerminalDefeatError: () => false,
  userDataApi: {
    listSessionMessages: vi.fn(async () => ({
      messages: server.rows.map((row) => ({ ...row })),
      total: server.rows.length,
    })),
    saveSessionMessages: vi.fn(async (_session: string, row: any) => {
      // A save is a network round trip, never instant.
      const { run } = server;
      await new Promise((ok) => setTimeout(ok, 5));
      // A save left over from the test before is not this test's row.
      if (run !== server.run) return {};
      if (!server.rows.some((saved) => saved.id === row.id))
        server.rows.push({ ...row, message: server.rewrite(row.message) });
      else
        server.rows = server.rows.map((saved) =>
          saved.id === row.id ? { ...row, message: server.rewrite(row.message) } : saved,
        );
      return {};
    }),
    reportClientFailure: vi.fn(),
  },
}));
vi.mock('@/hooks/use-session-story-socket', () => ({ useSessionStorySocket: () => vi.fn() }));
vi.mock('@/webmcp/use-companion-scene', () => ({ useCompanionScene: () => ({ data: null }) }));
vi.mock('@/webmcp/companion-api', () => ({ getActiveCompanions: () => [] }));
vi.mock('@/hooks/use-ai-response', () => ({ useAIResponse: () => ({ getAIResponse }) }));
vi.mock('@/services/ai-service', () => ({ AIService: { chatWithDM } }));
vi.mock('@/services/combat/combat-action-executor', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  executeStructuredCombatActionWithBoundary: execute,
}));
vi.mock('@/services/combat/player-attack-roll', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  askPlayerForAttackDie: vi.fn().mockResolvedValue({ d20: 15, autoRolled: false }),
}));
vi.mock('@/services/combat/end-turn-already-moved', () => ({
  endTurnUnlessAlreadyMoved: vi.fn().mockResolvedValue({}),
}));
vi.mock('@/services/session-state-service', () => ({
  SessionStateService: { appendRollEvent: vi.fn() },
}));
/** The real gate asks again only for invented strikes; here it rejects the first reply once. */
vi.mock('@/hooks/ai/narration-gate', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  gateInventedExtraStrike: async ({ narration, regenerate }: any) =>
    updates.gate ? regenerate('invented strike') : narration,
}));
vi.mock('@/contexts/MemoryContext', () => ({
  useMemoryContext: () => ({ extractMemories: vi.fn().mockResolvedValue(undefined) }),
}));
vi.mock('@/contexts/GameContext', () => ({
  useGame: () => ({ processAiResponse: vi.fn(), state: { diceRollQueue: { pendingRolls: [] } } }),
}));
vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({ state: { character: null } }),
}));
vi.mock('@/contexts/CampaignContext', () => ({
  useCampaign: () => ({ state: { campaign: null } }),
}));
vi.mock('@/contexts/CombatContext', () => ({
  useCombat: () => ({ state: { isInCombat: true } }),
}));
vi.mock('@/contexts/CampaignAssetsContext', () => ({
  useCampaignAssetsContext: () => ({ getAssetImageUrl: vi.fn() }),
}));
vi.mock('react-router-dom', () => ({ useParams: () => ({}) }));
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
  toast: vi.fn(),
}));
vi.mock('@/utils/safetyCommands', () => ({
  checkSafetyCommands: vi.fn().mockResolvedValue({ isSafetyCommand: false }),
  processSafetyCommand: vi.fn(),
}));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/lib/auth-gate', () => ({ waitForAuth: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../saved-dm-reply', () => ({
  readSavedDmReply: vi.fn().mockResolvedValue(null),
  waitForSavedDmReply: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/features/game-session/components/game/session/SessionValidator', () => ({
  useSessionValidator: () => vi.fn().mockResolvedValue(true),
}));
vi.mock('../../../chat/message-list/useImageGeneration', () => ({
  useImageGeneration: () => ({ imageByMessage: {}, genErrorByMessage: {} }),
}));
vi.mock('../../../chat/message-list/useScrollBehavior', () => ({ useScrollBehavior: vi.fn() }));
vi.mock('../../../chat/message-list/MessageListContainer', () => ({
  MessageListContainer: (props: { messages: any[] }) => {
    shown.messages = props.messages;
    shown.log.push(props.messages);
    return null;
  },
}));

const { showEngineLinesPreview } = await import('@/services/combat/engine-lines-preview');
const { resolveDeclaredCombatActions } = await import('@/hooks/ai/combat-resolution-step');

const HERO = { id: 'hero-1', name: 'The Hero', participantType: 'player' };
const WOLF = { id: 'wolf-1', name: 'Wolf', participantType: 'monster' };
const NARRATION = 'The axe bites deep.';
const DECLARATION = 'You raise the axe.';

const engineRows = (messages: any[]) => messages.filter((m) => m.text.includes('Engine:'));
const deferred = () => {
  let settle!: { ok: (v: unknown) => void; fail: (e: Error) => void };
  const promise = new Promise((ok, fail) => (settle = { ok, fail }));
  return { promise, ...settle };
};

/** A fight turn as `getAIResponse` runs it: the resolution step, then its reply. */
const fightTurn =
  ({ declaration = false } = {}) =>
  async (...args: any[]) => {
    const [, sessionId, , , onTextReady, dmMessageId] = args;
    if (declaration)
      await onTextReady(
        { id: dmMessageId, text: DECLARATION, sender: 'dm', context: {} },
        { suppressRender: false },
      );
    const result = await resolveDeclaredCombatActions({
      encounterId: 'enc-1',
      sessionId,
      combatActions: [
        {
          actor_id: HERO.id,
          action_type: 'attack',
          target_ids: [WOLF.id],
          weapon_id: 'greataxe',
          spell_id: null,
          slot_level: null,
          movement_feet: 0,
        },
      ],
      declarationText: DECLARATION,
      participants: [HERO, WOLF],
      aiContext: { sessionId, gameState: {} },
      conversationHistory: [],
      turnCount: 3,
    } as any);
    return {
      text: result.text,
      sender: 'dm',
      timestamp: new Date().toISOString(),
      context: { intent: 'response', combatEngineBlocks: result.combatEngineBlocks },
    };
  };

let send: (input: string) => Promise<void>;
const Harness = () => {
  send = useMessageHandlerLogic({
    sessionId: 'session-1',
    campaignId: 'campaign-1',
    characterId: 'character-1',
    turnCount: 1,
    updateGameSessionState: vi.fn().mockResolvedValue(undefined),
  }).handleSendMessage;
  return <MessageList sessionId="session-1" />;
};

async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MessageProvider sessionId="session-1">
        <Harness />
      </MessageProvider>
    </QueryClientProvider>,
  );
  // The session's messages are loaded before the player can type.
  await waitFor(() => expect(client.getQueryCache().getAll()[0]?.state.data).toBeDefined());
  return client;
}

/** Sends, and returns once the engine lines are up and the narration is still pending. */
async function sendAndWaitForLine() {
  const narration = deferred();
  chatWithDM.mockReturnValueOnce(narration.promise);
  let turn!: Promise<void>;
  act(() => {
    turn = send('I attack the wolf.');
    turn.catch(() => {});
  });
  // Outside act, so the screen renders between the steps as it does in the app.
  await waitFor(() => expect(chatWithDM).toHaveBeenCalled());
  await waitFor(() => expect(engineRows(shown.messages)).toHaveLength(1));
  return { narration, turn };
}

/** From the first screen with the engine line on it, no screen had none or two. */
const expectOneLineThroughout = () => {
  const counts = shown.log.map((messages) => engineRows(messages).length);
  expect(counts.slice(counts.indexOf(1))).toEqual(counts.slice(counts.indexOf(1)).map(() => 1));
};

async function finish(narration: ReturnType<typeof deferred>, turn: Promise<void>, client: any) {
  act(() => narration.ok({ text: NARRATION }));
  await turn;
  await waitFor(() =>
    expect(server.rows.some((row) => row.message.includes(NARRATION))).toBe(true),
  );
  await act(async () => {
    await client.invalidateQueries();
  });
}

describe('the engine result shows before the narration returns (#144)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    server.run += 1;
    server.rows = [];
    server.rewrite = (text) => text;
    shown.messages = [];
    shown.log = [];
    updates.gate = false;
    getAIResponse.mockImplementation(fightTurn());
    // A real server call: the player's row is on screen before the result comes back.
    const answer = {
      boundary: null,
      outcomes: [],
      result: {
        hit: true,
        d20: 15,
        attackBonus: 5,
        totalAttackRoll: 20,
        targetAC: 13,
        actorName: 'The Hero',
        targetName: 'Wolf',
        weaponResolution: { resolved: 'Greataxe' },
        finalDamage: 9,
        damageType: 'slashing',
        targetNewHp: 2,
        targetIsConscious: true,
      },
    };
    execute.mockImplementation(() => new Promise((ok) => setTimeout(() => ok(answer), 10)));
  });
  afterEach(cleanup);

  it('shows an engine row while the narration is pending, then the saved reply only', async () => {
    const client = await mount();
    const { narration, turn } = await sendAndWaitForLine();

    const [preview] = engineRows(shown.messages);
    expect(preview.sender).toBe('system');
    expect(preview.context.engineCards).toHaveLength(1);
    expect(shown.messages.at(-1)).toBe(preview);
    expect(server.rows.map((row) => row.speaker_type)).toEqual(['player']);

    await finish(narration, turn, client);
    expect(engineRows(shown.messages)).toEqual([expect.objectContaining({ sender: 'dm' })]);
    expectOneLineThroughout();
    // The mark is for the screen: it is not saved.
    expect(JSON.stringify(server.rows)).not.toContain('replacesEnginePreview');
  });

  it('keeps one line when the reply replaces a row with the same id', async () => {
    getAIResponse.mockImplementation(fightTurn({ declaration: true }));
    const client = await mount();
    const { narration, turn } = await sendAndWaitForLine();
    expect(shown.messages.map((m) => m.text)).toContain(DECLARATION);

    await finish(narration, turn, client);
    expect(engineRows(shown.messages)).toHaveLength(1);
    expectOneLineThroughout();
  });

  it('keeps one line when the saved text differs from the preview', async () => {
    server.rewrite = (text) => text.replace('⚙️ Engine:', '[ASSET:wolf] Engine:');
    const client = await mount();
    const { narration, turn } = await sendAndWaitForLine();

    await finish(narration, turn, client);
    expect(engineRows(shown.messages)).toEqual([expect.objectContaining({ sender: 'dm' })]);
  });

  it('keeps one line when the gate rejects the narration and asks again', async () => {
    updates.gate = true;
    chatWithDM.mockResolvedValue({ text: NARRATION });
    const client = await mount();
    const { narration, turn } = await sendAndWaitForLine();

    await finish(narration, turn, client);
    expect(chatWithDM).toHaveBeenCalledTimes(2);
    expect(engineRows(shown.messages)).toHaveLength(1);
    expectOneLineThroughout();
  });

  // #2160: the result stands, so the line is a saved row and a later send does not remove it. The
  // send settles: a rejected one leaves the action in the composer, ready to be sent again.
  it('keeps the line after a failed narration, also after the next send', async () => {
    await mount();
    const { narration, turn } = await sendAndWaitForLine();

    await act(async () => {
      narration.fail(new Error('timeout'));
      await expect(turn).resolves.toBeUndefined();
    });
    await waitFor(() => expect(server.rows).toHaveLength(2));
    await waitFor(() =>
      expect(engineRows(shown.messages)).toEqual([expect.objectContaining({ sender: 'system' })]),
    );
    // Below the player's message, and saved.
    expect(
      engineRows(server.rows.map((r) => ({ ...r, sender: r.speaker_type, text: r.message }))),
    ).toHaveLength(1);
    expect(shown.messages.map((m) => m.text).findIndex((t) => t.includes('Engine:'))).toBe(1);

    getAIResponse.mockResolvedValue({ text: 'The inn is quiet.', sender: 'dm', context: {} });
    await act(async () => {
      await send('I look around.');
    });
    await waitFor(() => expect(shown.messages.map((m) => m.text)).toContain('The inn is quiet.'));
    expect(engineRows(shown.messages)).toHaveLength(1);
    expect(shown.messages.every((m) => !String(m.id).startsWith('engine-lines-preview'))).toBe(
      true,
    );
  });

  it('keeps one line when the reply waits on a roll and the lines are saved on their own', async () => {
    getAIResponse.mockImplementation(async (...args: any[]) => {
      const onEngineNotice = args[6];
      const reply = await fightTurn()(...args);
      const engineBlocks = reply.context.combatEngineBlocks as any[];
      const [block] = engineBlocks;
      onEngineNotice({
        text: block.lines.join(),
        persist: true,
        cards: [...block.cards],
        engineBlocks,
      });
      const roll = { type: 'check', formula: '1d20', purpose: 'Arcana check' };
      return { text: NARRATION, sender: 'dm', context: {}, rollRequests: [roll] };
    });
    const client = await mount();
    const { narration, turn } = await sendAndWaitForLine();

    act(() => narration.ok({ text: NARRATION }));
    await turn;
    await waitFor(() =>
      expect(server.rows.some((row) => row.speaker_type === 'system')).toBe(true),
    );
    await act(async () => {
      await client.invalidateQueries();
    });
    expect(engineRows(shown.messages)).toEqual([expect.objectContaining({ sender: 'system' })]);
    expect(shown.messages.every((m) => !String(m.id).startsWith('engine-lines-preview'))).toBe(
      true,
    );
    expectOneLineThroughout();
  });

  it('keeps one line when the lines have no card and the reply waits on a roll', async () => {
    const line = '⚙️ Engine: the spell is placed on the map and waits for you.';
    getAIResponse.mockImplementation(async (...args: any[]) => {
      const engineBlocks = [{ sequence: 0, round: 1, source: 'player' as const, lines: [line] }];
      showEngineLinesPreview('session-1', engineBlocks);
      await chatWithDM();
      args[6]({ text: line, persist: true, engineBlocks });
      const roll = { type: 'check', formula: '1d20', purpose: 'Arcana check' };
      return { text: NARRATION, sender: 'dm', context: {}, rollRequests: [roll] };
    });
    await mount();
    const { narration, turn } = await sendAndWaitForLine();

    act(() => narration.ok({}));
    await turn;
    await waitFor(() =>
      expect(server.rows.some((row) => row.speaker_type === 'system')).toBe(true),
    );
    await waitFor(() =>
      expect(engineRows(shown.messages)).toEqual([expect.objectContaining({ sender: 'system' })]),
    );
    expect(shown.messages.every((m) => !String(m.id).startsWith('engine-lines-preview'))).toBe(
      true,
    );
    expectOneLineThroughout();
  });

  it('keeps the lines up when another notice of the turn starts with the same words', async () => {
    const line = '⚙️ Engine: the spell waits for you.';
    const other = `${line} Pick a target first.`;
    getAIResponse.mockImplementation(async (...args: any[]) => {
      showEngineLinesPreview('session-1', [
        { sequence: 0, round: 1, source: 'player', lines: [line] },
      ]);
      args[6]({ text: other, persist: true });
      await chatWithDM();
      return { text: NARRATION, sender: 'dm', context: {} };
    });
    await mount();
    const narration = deferred();
    chatWithDM.mockReturnValueOnce(narration.promise);
    let turn!: Promise<void>;
    act(() => {
      turn = send('I cast it.');
    });
    await waitFor(() => expect(server.rows.map((row) => row.message)).toContain(other));
    await waitFor(() => expect(shown.messages.map((m) => m.text)).toContain(other));
    expect(shown.messages.map((m) => m.text)).toContain(line);

    act(() => narration.ok({}));
    await turn;
  });

  it('keeps a local notice above the reply, as before', async () => {
    getAIResponse.mockImplementation(async (...args: any[]) => ({
      ...(await fightTurn()(...args)),
      localNotice: 'Your next action is queued.',
    }));
    const client = await mount();
    const { narration, turn } = await sendAndWaitForLine();

    await finish(narration, turn, client);
    // Both saves are done, so nothing of this turn runs into the next test.
    await waitFor(() =>
      expect(server.rows.map((row) => row.message)).toContain('Your next action is queued.'),
    );
    // The first screen with the reply on it. A later refetch orders rows as the server does.
    const first = shown.log
      .map((messages) => messages.map((m) => m.text))
      .find((texts) => texts.some((text) => text.includes(NARRATION)))!;
    const notice = first.indexOf('Your next action is queued.');
    expect(notice).toBeGreaterThanOrEqual(0);
    expect(notice).toBeLessThan(first.findIndex((text) => text.includes(NARRATION)));
  });

  it('replaces the preview when a second one is announced', async () => {
    const client = await mount();
    const { narration, turn } = await sendAndWaitForLine();
    const [first] = engineRows(shown.messages);

    act(() =>
      showEngineLinesPreview('session-1', [
        { sequence: 0, round: 2, source: 'player', lines: ['⚙️ Engine: second roll.'] },
      ]),
    );

    expect(engineRows(shown.messages).map((m) => m.text)).toEqual(['⚙️ Engine: second roll.']);
    expect(shown.messages).not.toContain(first);
    await finish(narration, turn, client);
    expect(engineRows(shown.messages)).toEqual([expect.objectContaining({ sender: 'dm' })]);
  });
});
