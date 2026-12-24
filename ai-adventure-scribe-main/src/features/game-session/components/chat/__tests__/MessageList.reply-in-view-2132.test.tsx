/**
 * #2132: the four replies that Hark's retest of 12-24 still found out of view, each through the
 * real MessageList, MessageListContainer, MessageRenderer, DMMessage and useScrollBehavior.
 *
 * jsdom has no layout, so the stream below gives each row a height and places the rows in order.
 * A browser moves the position by itself when the layout changes, and its scroll event can come
 * before the resize observer; `layoutScroll` does both, as Chromium does.
 */
import { act, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageList } from '../MessageList';

import type { ChatMessage } from '@/types/game';

import { buildCombatSummaryMessageFromServer } from '@/features/game-session/hooks/use-deferred-combat-summary';

const harness = vi.hoisted(() => ({
  messages: [] as ChatMessage[],
  images: {} as Record<string, { url: string; prompt: string }>,
}));

vi.mock('@/contexts/MessageContext', () => ({
  useMessageContext: () => ({
    messages: harness.messages,
    isLoading: false,
    messagesReady: true,
    sendMessage: vi.fn(),
    hasMore: false,
    loadMore: vi.fn(),
    isFetchingMore: false,
    failedSends: [],
    clearFailedSend: vi.fn(),
  }),
}));
vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({ state: { character: null } }),
  useOptionalCharacter: () => null,
}));
vi.mock('@/contexts/CampaignContext', () => ({
  useCampaign: () => ({ state: { campaign: null } }),
  useOptionalCampaign: () => null,
}));
vi.mock('@/contexts/CombatContext', () => ({
  useCombat: () => ({
    state: { isInCombat: false, activeEncounter: null },
    refreshCombatState: vi.fn(),
  }),
  useOptionalCombat: () => null,
}));
vi.mock('@/contexts/CampaignAssetsContext', () => ({
  useCampaignAssetsContext: () => ({ getAssetImageUrl: vi.fn(), getAsset: () => null, assets: [] }),
}));
vi.mock('@/contexts/GameContext', () => ({
  useGame: () => ({
    state: { diceRollQueue: { pendingRolls: [] } },
    processAiResponse: vi.fn(),
  }),
}));
vi.mock('react-router-dom', () => ({ useParams: () => ({}) }));
vi.mock('../message-list/AiVoiceNotice', () => ({ AiVoiceNotice: () => null }));
vi.mock('../message-list/MessageVoicePlayer', () => ({ MessageVoicePlayer: () => null }));
vi.mock('../message-list/DmLineAutoplay', () => ({ DmLineAutoplay: () => null }));
vi.mock('../message-list/useImageGeneration', () => ({
  useImageGeneration: () => ({
    generatingFor: new Set(),
    imageByMessage: harness.images,
    genErrorByMessage: {},
    handleGenerateScene: vi.fn(),
  }),
}));
vi.mock('../message-list/use-message-dice-rolls', () => ({
  useMessageDiceRolls: () => ({
    currentRoll: null,
    rollRequest: null,
    handleManualResult: vi.fn(),
    handleCancelRoll: vi.fn(),
    handleRetryRoll: vi.fn(),
    isRetrying: false,
    lastRollRef: { current: null },
    pendingRollId: null,
    rollError: null,
    completedRoll: null,
  }),
}));
vi.mock('@/hooks/combat/use-player-roll-host', () => ({ usePlayerRollHost: vi.fn() }));

const ART = 240;
const REPLY = 600;
const LINE = 60;
let box = 300;
let resized: Array<() => void> = [];

const rowsOf = (log: Element): Element[] => [...log.querySelectorAll('[id^="m-"]')];
const artOf = (row: Element): number => (row.querySelector('figure') ? ART : 0);
const heightOf = (row: Element): number =>
  row.querySelector('article[aria-label="Dungeon Master message"]') ? artOf(row) + REPLY : LINE;
const contentHeight = (log: Element): number =>
  Math.max(
    box,
    rowsOf(log).reduce((sum, row) => sum + heightOf(row), 0),
  );
const topOf = (node: Element): number => {
  const log = node.closest('[role="log"]');
  const row = node.closest('[id^="m-"]');
  if (!log || !row) return 0;
  const rows = rowsOf(log);
  const above = rows.slice(0, rows.indexOf(row)).reduce((sum, each) => sum + heightOf(each), 0);
  return above + (node.tagName === 'ARTICLE' ? artOf(row) : 0) - log.scrollTop;
};

const logRef = createRef<HTMLDivElement>();
// MessageList is memoized: a new callback makes it read the harness again.
let barActions = 0;
const tree = () => (
  <MessageList
    barActions={barActions}
    sessionId="session-2132"
    containerRef={logRef}
    onSendFullMessage={async () => undefined}
  />
);
let view: ReturnType<typeof render>;

const log = (): HTMLDivElement => logRef.current!;
/** Rows arrive, then the browser tells the page about the scroll the hook made. */
const arrive = (...rows: ChatMessage[]): void => {
  harness.messages = [...harness.messages, ...rows];
  act(() => view.rerender(tree()));
  act(() => void log().dispatchEvent(new Event('scroll')));
};
/** A press on the combat bar, which adds no player row. */
const pressBar = (): void => {
  barActions += 1;
  act(() => view.rerender(tree()));
  act(() => void log().dispatchEvent(new Event('scroll')));
};
const playerScrolls = (by: number): void => {
  act(() => {
    log().scrollTop += by;
    log().dispatchEvent(new Event('scroll'));
  });
};
/** The browser moved the position with the layout; then the resize observer runs. */
const layoutScroll = (by: number): void => {
  act(() => {
    log().scrollTop += by;
    log().dispatchEvent(new Event('scroll'));
  });
  act(() => resized.forEach((run) => run()));
};
/** The first line of the reply that holds `words`, from the top of the stream's box. */
const firstLine = (words: string): number =>
  topOf(screen.getByText(new RegExp(words)).closest('article')!);
const expectInView = (words: string): void => {
  expect(firstLine(words)).toBeGreaterThanOrEqual(0);
  expect(firstLine(words)).toBeLessThan(box - LINE);
};

const dm = (id: string, text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  text,
  sender: 'dm',
  ...extra,
});
const says = (id: string, text: string): ChatMessage => ({ id, text, sender: 'player' });

beforeEach(() => {
  box = 300;
  barActions = 0;
  resized = [];
  harness.messages = [];
  harness.images = {};
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(run: () => void) {
        resized.push(run);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.getAttribute('role') === 'log' ? contentHeight(this) : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.getAttribute('role') === 'log' ? box : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return { top: topOf(this) } as DOMRect;
  });
  view = render(tree());
  // A browser stops at the end of the content.
  let position = 0;
  Object.defineProperty(log(), 'scrollTop', {
    configurable: true,
    get: () => position,
    set: (value: number) => {
      position = Math.max(0, Math.min(value, contentHeight(log()) - box));
    },
  });
  log().scrollTo = ((options: ScrollToOptions) => {
    log().scrollTop = options.top ?? 0;
  }) as typeof HTMLElement.prototype.scrollTo;
});

afterEach(() => {
  view.unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a DM reply that arrives with another row starts in view (#2132)', () => {
  it('the opening reply, when the scene art comes after it', () => {
    arrive(dm('recap', 'Last time, on the road.'), dm('opening', 'The gate stands open.'));
    expectInView('The gate stands open');
    // The art takes its place above the text, and the browser moves the position with it.
    harness.images = { opening: { url: '/gate.jpg', prompt: 'gate' } };
    act(() => view.rerender(tree()));
    layoutScroll(ART - 40);
    expectInView('The gate stands open');
    // The next row must not find a "player who scrolled away".
    arrive({ id: 'engine', sender: 'system', text: 'Initiative is rolled.' });
    expectInView('The gate stands open');
    expect(screen.queryByText('New message ↓')).not.toBeInTheDocument();
  });

  it('the reply that a second roll reveals, when the player had read down the last one', () => {
    const asks = {
      rollRequests: [{ type: 'check', formula: '1d20+2', purpose: 'Perception', dc: 10 }],
    } as unknown as Partial<ChatMessage>;
    const roll = (id: string): ChatMessage => ({
      id,
      sender: 'player',
      text: 'Perception: 14 success',
      context: { intent: 'dice_roll' },
    });
    arrive(says('p1', 'I search.'));
    arrive(dm('r1', 'Something glints.', asks));
    arrive(roll('roll-1'));
    expectInView('Something glints');
    playerScrolls(100);
    arrive(dm('r2', 'It is a key.', asks));
    arrive(roll('roll-2'));
    expectInView('It is a key');
    expect(screen.queryByText('New message ↓')).not.toBeInTheDocument();
    arrive(dm('r3', 'The key turns.'));
    expectInView('The key turns');
  });

  it('the victory reply, when the fight panel closes and the summary follows', () => {
    arrive(dm('r0', 'The ape roars.'), says('p1', 'I strike.'));
    arrive(dm('victory', 'The ape falls.', { context: { combatEnded: true } }));
    expectInView('The ape falls');
    // The fight's panel gives its height back to the story, and the end of the stream moves.
    box = 420;
    layoutScroll(-90);
    arrive({
      ...buildCombatSummaryMessageFromServer({
        encounterId: 'e1',
        rounds: 2,
        totalDamage: 9,
        participants: [
          { participantId: 'a', name: 'Ape', damageDealt: 0, damageTaken: 9, status: 'dead' },
        ],
      }),
      id: 'summary',
    });
    expectInView('The ape falls');
    expect(screen.queryByText('New message ↓')).not.toBeInTheDocument();
  });

  it('the victory reply after a press on the action bar, when the player had read down', () => {
    arrive(dm('r0', 'The ape turns on you.'));
    playerScrolls(60);
    pressBar();
    arrive({ id: 'engine', sender: 'system', text: 'The ape is dead. The fight is over.' });
    arrive(dm('victory', 'The ape falls.'));
    expectInView('The ape falls');
    expect(screen.queryByText('New message ↓')).not.toBeInTheDocument();
  });

  it('still leaves a player who reads far up after the press where they are', () => {
    arrive(dm('r0', 'The ape turns on you.'));
    pressBar();
    playerScrolls(-250);
    const before = log().scrollTop;
    arrive(dm('victory', 'The ape falls.'));
    expect(log().scrollTop).toBe(before);
  });

  it('keeps "More below" off the first line in a very short box, and shows it further down', () => {
    box = 110;
    arrive(dm('r0', 'The hall is dark.'));
    expectInView('The hall is dark');
    expect(screen.queryByText('More below ↓')).not.toBeInTheDocument();
    playerScrolls(60);
    expect(screen.getByText('More below ↓')).toBeInTheDocument();
  });

  it("the reply to an 'examine', when an engine line is saved after it as a DM row", () => {
    arrive(says('p1', 'I examine the box.'));
    arrive(dm('r1', 'Dust lies thick on the lid.'));
    arrive(dm('e1', '⚙️ Engine: You rolled 14 + 2 = 16 vs DC 12 — SUCCESS.'));
    expectInView('Dust lies thick');
  });

  it('still leaves a player who scrolled away where they are', () => {
    arrive(dm('r0', 'The hall is dark.'), says('p1', 'I wait.'));
    playerScrolls(-300);
    const before = log().scrollTop;
    arrive(dm('r1', 'A bell rings.'));
    expect(log().scrollTop).toBe(before);
    expect(screen.getByText('New message ↓')).toBeInTheDocument();
  });

  it('leaves a player who reads back where they are when older rows load in front', () => {
    arrive(dm('r0', 'The hall is dark.'), says('p1', 'I wait.'), dm('r1', 'A bell rings.'));
    playerScrolls(-600);
    const before = log().scrollTop;
    harness.messages = [says('old-1', 'I knock.'), dm('old-2', 'No answer.'), ...harness.messages];
    act(() => view.rerender(tree()));
    expect(log().scrollTop).toBe(before);
  });
});
