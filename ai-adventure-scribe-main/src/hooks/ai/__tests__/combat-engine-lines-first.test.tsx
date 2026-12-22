/* eslint-disable @typescript-eslint/no-explicit-any */
import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import mainRequest from './fixtures/combat-narration-request-144.json';

import type { ChatMessage } from '@/types/game';

import { newestDmLineToSpeak } from '@/features/game-session/components/chat/message-list/dm-line-autoplay';
import { MessageList } from '@/features/game-session/components/chat/MessageList';

/**
 * #144: the engine's lines are on screen while the DM is still narrating them. Real resolution
 * step and real MessageList; the DM is a deferred promise.
 */
const { chatWithDM, execute, mockContext, shown } = vi.hoisted(() => ({
  chatWithDM: vi.fn(),
  execute: vi.fn(),
  shown: { messages: [] as any[] },
  mockContext: {
    messages: [] as any[],
    isLoading: false,
    messagesReady: true,
    sendMessage: vi.fn(),
    hasMore: false,
    loadMore: vi.fn(),
    isFetchingMore: false,
    failedSends: [],
    clearFailedSend: vi.fn(),
  },
}));

vi.mock('@/services/ai-service', () => ({ AIService: { chatWithDM } }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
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
vi.mock('@/contexts/MessageContext', () => ({ useMessageContext: () => mockContext }));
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
vi.mock('@/features/game-session/components/chat/message-list/useImageGeneration', () => ({
  useImageGeneration: () => ({ imageByMessage: {}, genErrorByMessage: {} }),
}));
vi.mock('@/features/game-session/components/chat/message-list/useScrollBehavior', () => ({
  useScrollBehavior: vi.fn(),
}));
vi.mock('@/features/game-session/components/chat/message-list/MessageListContainer', () => ({
  MessageListContainer: (props: { messages: unknown[] }) => {
    shown.messages = props.messages;
    return null;
  },
}));

const { resolveDeclaredCombatActions } = await import('../combat-resolution-step');

const HERO = { id: 'hero-1', name: 'The Hero', participantType: 'player' };
const WOLF = { id: 'wolf-1', name: 'Wolf', participantType: 'monster' };
const NARRATION = 'The axe bites deep.';

const resolve = () =>
  resolveDeclaredCombatActions({
    encounterId: 'enc-1',
    sessionId: 'session-1',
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
    declarationText: 'You swing at the wolf.',
    participants: [HERO, WOLF],
    aiContext: { sessionId: 'session-1', gameState: {} } as any,
    conversationHistory: [],
    turnCount: 3,
  } as any);

const before: ChatMessage = { id: 'p1', sender: 'player', text: 'I attack the wolf.' };
/** A new prop each time: MessageList is memoised and the mocked context cannot re-render it. */
let renders = 0;
const list = () => (
  <MessageList sessionId="session-1" containerRef={{ current: null, render: renders++ } as any} />
);
const deferred = () => {
  let settle!: { ok: (v: unknown) => void; fail: (e: Error) => void };
  const promise = new Promise((ok, fail) => (settle = { ok, fail }));
  return { promise, ...settle };
};
/** Everything in the request but the clock-made id and time of the setup entry. */
const requestOf = (params: any) =>
  JSON.parse(
    JSON.stringify(params, (key, value) =>
      key === 'timestamp' || (key === 'id' && String(value).startsWith('resolution-setup-'))
        ? undefined
        : value,
    ),
  );

async function startPendingNarration() {
  const narration = deferred();
  chatWithDM.mockReturnValue(narration.promise);
  const view = render(list());
  let turn!: Promise<any>;
  await act(async () => {
    turn = resolve();
    turn.catch(() => {});
    await vi.waitFor(() => expect(chatWithDM).toHaveBeenCalled());
  });
  return { narration, view, turn };
}

describe('the engine result shows before the narration returns (#144)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockContext.messages = [before];
    execute.mockResolvedValue({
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
    });
  });

  it('shows the engine line while the narration is pending, then the saved reply only', async () => {
    const { narration, view, turn } = await startPendingNarration();

    expect(shown.messages).toHaveLength(2);
    const preview = shown.messages[1] as ChatMessage;
    expect(preview.text).toContain('⚙️ Engine:');
    expect(preview.text).not.toContain(NARRATION);
    expect(newestDmLineToSpeak(shown.messages, new Set())).toBeNull();

    let reply: any;
    await act(async () => {
      narration.ok({ text: NARRATION });
      reply = await turn;
    });
    // The saved shape: engine lines first, inside the one DM reply.
    expect(reply.text).toBe(`${preview.text}\n\n${NARRATION}`);
    expect(reply.combatEngineBlocks).toEqual(preview.context?.combatEngineBlocks);

    const saved: ChatMessage = { id: 'dm1', sender: 'dm', text: reply.text };
    mockContext.messages = [before, saved];
    view.rerender(list());
    expect(shown.messages).toEqual([before, saved]);
  });

  it('keeps the line, above later rows, when the narration fails', async () => {
    const { narration, view, turn } = await startPendingNarration();

    await act(async () => {
      narration.fail(new Error('timeout'));
      await expect(turn).rejects.toThrow('timeout');
    });
    const failure: ChatMessage = { id: 's1', sender: 'system', text: 'Something went wrong.' };
    mockContext.messages = [before, failure];
    view.rerender(list());

    expect(shown.messages.map((m) => m.id)).toEqual(['p1', expect.any(String), 's1']);
    expect(shown.messages[1].text).toContain('⚙️ Engine:');
  });

  it('sends the DM the same narration request as before', async () => {
    chatWithDM.mockResolvedValue({ text: NARRATION });
    await resolve();

    expect(chatWithDM).toHaveBeenCalledTimes(1);
    expect(requestOf(chatWithDM.mock.calls[0][0])).toEqual(mainRequest);
  });
});
