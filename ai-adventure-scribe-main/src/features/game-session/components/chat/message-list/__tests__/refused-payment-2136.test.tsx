/**
 * #2136: the server refused a payment, but the DM's prose handed the item over. The engine line
 * stood under the prose with the word "Note", so the player read two stories.
 */
import { act, render, screen, within } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ensureGoldNotices,
  GOLD_MOVED,
  GOLD_REFUSED,
} from '../../../../../../../server-bun/src/services/dm/story-gold';
import { MessageListContainer } from '../MessageListContainer';

import type { ChatMessage } from '@/types/game';

import { CharacterProvider } from '@/contexts/CharacterContext';
import { CombatProvider } from '@/contexts/CombatContext';

const goldEvents = vi.hoisted(() => ({
  rows: [] as Array<{ itemName: string; change: string; quantity: number }>,
}));
// The first read lists the purse events; the read with `limit` asks if the line is stored already.
vi.mock('../../../../../../../db/client', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => Object.assign(Promise.resolve(goldEvents.rows), { limit: async () => [] }),
      }),
    }),
  },
}));
vi.mock('@/contexts/GameContext', () => ({
  useGame: () => ({
    state: { diceRollQueue: { pendingRolls: [] }, currentPhase: 'exploration' },
    processAiResponse: vi.fn(),
  }),
}));
vi.mock('../use-message-dice-rolls', () => ({
  useMessageDiceRolls: () => ({
    currentRoll: null,
    rollRequest: null,
    handleManualResult: vi.fn(),
    handleCancelRoll: vi.fn(),
    lastRollRef: { current: null },
    pendingRollId: null,
    rollError: null,
  }),
}));
vi.mock('../MessageVoicePlayer', () => ({ MessageVoicePlayer: () => null }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/combat/use-player-roll-host', () => ({ usePlayerRollHost: vi.fn() }));
vi.mock('@/services/auth/TokenService', async (importOriginal) =>
  (await import('@/test/token-service-mock')).createTokenServiceMock(importOriginal, {
    getAuthHeaders: vi.fn(() => ({ Authorization: 'Bearer <redacted>' })),
    getAccessToken: vi.fn(() => 'test'),
  }),
);

const SESSION_ID = 'session-2136';
const REFUSAL = /Not enough gold: 10 gp needed, you have 4 gp\./;

/** The row as the server writes it: the text and context come from `ensureGoldNotices`. */
const goldRow = async (id: string, event: string, quantity: number): Promise<ChatMessage> => {
  goldEvents.rows = [{ itemName: event, change: 'lose', quantity }];
  const written: ChatMessage[] = [];
  await ensureGoldNotices(
    {
      sessionId: SESSION_ID,
      userId: 'u1',
      characterId: 'c1',
      playerMessageAt: new Date('2026-12-24T02:40:00Z'),
      purse: 4,
    },
    async ({ text, context }) => {
      written.push({ id, sender: 'system', text, context: context as ChatMessage['context'] });
    },
  );
  expect(written).toHaveLength(1);
  return written[0]!;
};

const player = (id: string, text: string): ChatMessage => ({ id, sender: 'player', text });
const dm = (id: string, text: string): ChatMessage => ({ id, sender: 'dm', text });
const ask = player('p1', 'I buy the draught for 10 gold.');
const prose = dm('d1', 'Marta slides the healing draught across the counter. It is yours.');

// One set of handlers, as in the app: a new handler would redraw every row and hide a missed one.
const fixed = {
  messagesRef: createRef<HTMLDivElement>(),
  expandedMessages: new Set<string>(),
  setExpandedMessages: vi.fn(),
  imageByMessage: {},
  generatingFor: new Set<string>(),
  genErrorByMessage: {},
  onGenerateScene: vi.fn(),
  onOptionSelect: vi.fn(),
  onSendMessage: vi.fn(),
  onSendFullMessage: vi.fn(),
};
const list = (messages: ChatMessage[]): JSX.Element => (
  <CharacterProvider>
    <CombatProvider sessionId={SESSION_ID}>
      <MessageListContainer {...fixed} messages={messages} sessionId={SESSION_ID} messagesReady />
    </CombatProvider>
  </CharacterProvider>
);
const settle = (): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(11_000);
  });
const show = async (messages: ChatMessage[]): Promise<void> => {
  render(list(messages));
  await settle();
};

/** The order in which the player reads the given texts. */
const expectOrder = (...texts: RegExp[]): void => {
  const nodes = texts.map((text) => screen.getByText(text));
  nodes.slice(1).forEach((node, index) => {
    expect(
      nodes[index]!.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a payment the server refused (#2136)', () => {
  it('shows above the prose of its turn, marked as a sale that did not happen', async () => {
    await show([ask, prose, await goldRow('g1', GOLD_REFUSED, 10)]);

    expectOrder(/I buy the draught/, REFUSAL, /Marta slides/);
    const line = screen.getByTestId('engine-line');
    expect(line).toHaveAttribute('data-outcome', 'refused');
    expect(line).toHaveTextContent('Rules engine · no sale');
    expect(line).toHaveTextContent('no item changed hands, whatever the story says.');
    expect(within(line).getByTestId('engine-line-pill')).toHaveTextContent('Refused');
    // The newest reply opens on the refusal, not under it.
    expect(line.closest('[data-latest-reply]')).not.toBeNull();
    expect(document.querySelectorAll('[data-latest-reply]')).toHaveLength(1);
  });

  it('comes up above prose that is already on screen', async () => {
    const { rerender } = render(list([ask, prose]));
    await settle();
    rerender(list([ask, prose, await goldRow('g1', GOLD_REFUSED, 10)]));

    expectOrder(/I buy the draught/, REFUSAL, /Marta slides/);
  });

  it('opens the reply on the refusal when the live row came before the reply', async () => {
    await show([ask, await goldRow('g1', GOLD_REFUSED, 10), prose]);

    expectOrder(/I buy the draught/, REFUSAL, /Marta slides/);
    expect(screen.getByTestId('engine-line').closest('[data-latest-reply]')).not.toBeNull();
  });

  it('stays in its own turn, and goes with the second reply of a turn with a roll', async () => {
    await show([
      ask,
      dm('d0', 'Marta names her price and waits.'),
      prose,
      await goldRow('g1', GOLD_REFUSED, 10),
      player('p2', 'I leave the shop.'),
      dm('d2', 'Rain meets you at the door.'),
    ]);

    expectOrder(/names her price/, REFUSAL, /Marta slides/, /I leave the shop/, /Rain meets you/);
    expect(document.querySelector('[data-latest-reply]')).toHaveTextContent('Rain meets you');
  });

  it('stays on screen in a turn with no reply', async () => {
    await show([prose, ask, await goldRow('g1', GOLD_REFUSED, 10)]);

    expectOrder(/Marta slides/, /I buy the draught/, REFUSAL);
  });

  it('leaves a payment that went through, and prose about gold, as they were', async () => {
    const paid = await goldRow('g1', GOLD_MOVED, 10);
    await show([ask, dm('d1', 'Not enough gold: that is what Marta always says.'), paid]);

    expectOrder(/I buy the draught/, /what Marta always says/, /−10 gp\. 4 gp left\./);
    expect(screen.getByTestId('engine-line')).toHaveAttribute('data-outcome', 'info');
  });
});
