import { act, renderHook } from '@testing-library/react';
import { createRef, type RefObject } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useScrollBehavior } from '../useScrollBehavior';

import type { ChatMessage } from '@/types/game';

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];

  observed: Element[] = [];

  private readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    FakeResizeObserver.instances.push(this);
  }

  observe(element: Element): void {
    this.observed.push(element);
  }

  unobserve(): void {}

  disconnect(): void {
    this.observed = [];
  }

  trigger(): void {
    this.callback([], this as unknown as ResizeObserver);
  }
}

const createContainer = (): { element: HTMLDivElement; messagesRef: RefObject<HTMLDivElement> } => {
  const element = document.createElement('div');
  Object.defineProperty(element, 'scrollHeight', { configurable: true, value: 500 });
  Object.defineProperty(element, 'clientHeight', { configurable: true, value: 300 });
  document.body.appendChild(element);
  const messagesRef = createRef<HTMLDivElement>();
  (messagesRef as { current: HTMLDivElement | null }).current = element;
  return { element, messagesRef };
};

afterEach(() => {
  FakeResizeObserver.instances = [];
  vi.unstubAllGlobals();
});

describe('useScrollBehavior combat entry', () => {
  it('pins the transcript to its newest line when combat starts', () => {
    const element = document.createElement('div');
    Object.defineProperty(element, 'scrollHeight', { configurable: true, value: 1200 });
    Object.defineProperty(element, 'clientHeight', { configurable: true, value: 300 });
    document.body.appendChild(element);
    const messagesRef = createRef<HTMLDivElement>();
    (messagesRef as { current: HTMLDivElement | null }).current = element;

    const { rerender, unmount } = renderHook(
      ({ isInCombat }) => useScrollBehavior(messagesRef, [], false, undefined, false, isInCombat),
      { initialProps: { isInCombat: false } },
    );

    element.scrollTop = 240;
    act(() => rerender({ isInCombat: true }));

    expect(element.scrollTop).toBe(1200);
    unmount();
    element.remove();
  });
});

describe('useScrollBehavior content growth (#713)', () => {
  it('re-pins to the bottom when an observed child grows', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const { element, messagesRef } = createContainer();
    const child = document.createElement('div');
    element.appendChild(child);

    const { unmount } = renderHook(() => useScrollBehavior(messagesRef, []));
    const observer = FakeResizeObserver.instances[0];
    expect(observer.observed).toContain(child);

    Object.defineProperty(element, 'scrollHeight', { configurable: true, value: 900 });
    act(() => observer.trigger());

    expect(element.scrollTop).toBe(900);
    unmount();
    element.remove();
  });

  it('does not move scrollTop when the user has scrolled up', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const { element, messagesRef } = createContainer();
    const child = document.createElement('div');
    element.appendChild(child);

    const { unmount } = renderHook(() => useScrollBehavior(messagesRef, []));
    const observer = FakeResizeObserver.instances[0];

    element.scrollTop = 0;
    act(() => {
      element.dispatchEvent(new Event('scroll'));
    });

    Object.defineProperty(element, 'scrollHeight', { configurable: true, value: 900 });
    act(() => observer.trigger());

    expect(element.scrollTop).toBe(0);
    unmount();
    element.remove();
  });

  it('follows within the 120 px threshold and holds still beyond it (#88)', () => {
    // Within 120 px of the bottom: a new message pulls the stream down.
    const near = createContainer();
    const nearHook = renderHook(
      ({ messages }: { messages: ChatMessage[] }) => useScrollBehavior(near.messagesRef, messages),
      { initialProps: { messages: [] as ChatMessage[] } },
    );
    near.element.scrollTop = 100; // 500 - 100 - 300 = 100 px from the bottom
    act(() => {
      near.element.dispatchEvent(new Event('scroll'));
    });
    act(() => {
      nearHook.rerender({ messages: [{ text: 'hi', sender: 'dm' }] });
    });
    expect(near.element.scrollTop).toBe(500);
    nearHook.unmount();
    near.element.remove();

    // Beyond 120 px: the stream holds still for the pill instead.
    const far = createContainer();
    const farHook = renderHook(
      ({ messages }: { messages: ChatMessage[] }) => useScrollBehavior(far.messagesRef, messages),
      { initialProps: { messages: [] as ChatMessage[] } },
    );
    far.element.scrollTop = 0; // 500 - 0 - 300 = 200 px from the bottom
    act(() => {
      far.element.dispatchEvent(new Event('scroll'));
    });
    act(() => {
      farHook.rerender({ messages: [{ text: 'hi', sender: 'dm' }] });
    });
    expect(far.element.scrollTop).toBe(0);
    farHook.unmount();
    far.element.remove();
  });

  it('observes a child appended after mount', async () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const { element, messagesRef } = createContainer();

    const { unmount } = renderHook(() => useScrollBehavior(messagesRef, []));
    const observer = FakeResizeObserver.instances[0];

    const child = document.createElement('div');
    element.appendChild(child);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(observer.observed).toContain(child);
    unmount();
    element.remove();
  });
});

// #2132: a 2,000 px stream in a 300 px window, with the newest reply's text at 1,200 px.
const createReplyContainer = (): ReturnType<typeof createContainer> => {
  const { element, messagesRef } = createContainer();
  Object.defineProperty(element, 'scrollHeight', { configurable: true, value: 2000 });
  const reply = document.createElement('article');
  reply.setAttribute('data-latest-reply', 'true');
  reply.getBoundingClientRect = () => ({ top: 1200 - element.scrollTop }) as DOMRect;
  const block = document.createElement('div');
  block.getBoundingClientRect = reply.getBoundingClientRect;
  block.appendChild(reply);
  element.appendChild(block);
  return { element, messagesRef };
};

describe('useScrollBehavior newest reply (#2132)', () => {
  const player: ChatMessage = { text: 'I open the door.', sender: 'player' };
  const dm: ChatMessage = { text: 'The door opens.', sender: 'dm' };
  const engine: ChatMessage = { text: 'Initiative is rolled.', sender: 'system' };

  const mount = () => {
    const container = createReplyContainer();
    const hook = renderHook(
      ({ messages }: { messages: ChatMessage[] }) =>
        useScrollBehavior(container.messagesRef, messages),
      { initialProps: { messages: [player] } },
    );
    return { ...container, ...hook };
  };

  it('keeps the bottom for the player line, then shows the reply from its first line', () => {
    const { element, rerender, unmount } = mount();
    expect(element.scrollTop).toBe(2000);
    act(() => rerender({ messages: [player, dm] }));
    expect(element.scrollTop).toBe(1184);
    act(() => {
      element.dispatchEvent(new Event('scroll'));
    });
    // The same reply re-read from the server, then an engine line that comes with it.
    act(() => rerender({ messages: [player, { ...dm, id: 'saved' }] }));
    expect(element.scrollTop).toBe(1184);
    unmount();
    element.remove();
  });

  it('holds the reply when an engine line follows it, and leaves for the player line', () => {
    const { element, rerender, unmount } = mount();
    act(() => rerender({ messages: [player, dm] }));
    act(() => {
      element.dispatchEvent(new Event('scroll'));
    });
    act(() => rerender({ messages: [player, dm, engine] }));
    expect(element.scrollTop).toBe(1184);
    // The player's line, with an engine line behind it in the same update.
    act(() => rerender({ messages: [player, dm, engine, player, engine] }));
    expect(element.scrollTop).toBe(2000);
    unmount();
    element.remove();
  });

  it('brings the player back to the bottom when they send a line', () => {
    const { element, rerender, unmount } = mount();
    act(() => rerender({ messages: [player, dm] }));
    element.scrollTop = 100;
    act(() => {
      element.dispatchEvent(new Event('scroll'));
    });
    act(() => rerender({ messages: [player, dm, engine] }));
    expect(element.scrollTop).toBe(100);
    act(() => rerender({ messages: [player, dm, engine, player] }));
    expect(element.scrollTop).toBe(2000);
    unmount();
    element.remove();
  });

  // #2402: the page dropped the words that brought the foe in, and went to an old paragraph.
  it('goes to the newest line, not to an old reply, when the newest reply leaves the page', () => {
    const { element, rerender, unmount } = mount();
    const foeComes: ChatMessage = { text: 'Something climbs on board.', sender: 'dm' };
    act(() => rerender({ messages: [player, dm] }));
    act(() => rerender({ messages: [player, dm, player, foeComes] }));
    expect(element.scrollTop).toBe(1184);
    act(() => rerender({ messages: [player, dm, player, foeComes, engine] }));
    act(() => rerender({ messages: [player, dm, player, engine] }));
    expect(element.scrollTop).toBe(2000);
    // The saved row brings the words back: they are read from their first line.
    act(() => rerender({ messages: [player, dm, player, foeComes, engine] }));
    expect(element.scrollTop).toBe(1184);
    unmount();
    element.remove();
  });

  // #2402: the rows as the server and the action bar save them.
  const fightRow = (context: Record<string, unknown>): ChatMessage =>
    ({ text: 'A line of the fight.', sender: 'system', context }) as unknown as ChatMessage;
  const foeActs = fightRow({ intent: 'combat_npc_result', combatEncounterId: 'e', actionId: 'a' });
  const heroMoves = fightRow({ ...foeActs.context, intent: 'combat_player_result' });
  const heroStrikes = fightRow({ engineCards: [{ kind: 'attack' }] });
  const initiative = fightRow({ engineCards: [{ kind: 'initiative' }] });

  it.each([
    ['the words that opened the fight, before anyone acted', [initiative], 1184],
    ['the newest line, after a foe acted', [initiative, foeActs], 2000],
    ['the newest line, after the hero struck', [initiative, heroStrikes], 2000],
  ])('a reload in a fight shows %s', (_where, since, top) => {
    const { element, messagesRef } = createReplyContainer();
    const { unmount } = renderHook(() => useScrollBehavior(messagesRef, [player, dm, ...since]));
    expect(element.scrollTop).toBe(top);
    unmount();
    element.remove();
  });

  it('goes to the newest line when the hero moves on the board, not when a foe acts', () => {
    const { element, rerender, unmount } = mount();
    act(() => rerender({ messages: [player, dm] }));
    act(() => rerender({ messages: [player, dm, foeActs] }));
    expect(element.scrollTop).toBe(1184);
    act(() => rerender({ messages: [player, dm, foeActs, heroMoves] }));
    expect(element.scrollTop).toBe(2000);
    unmount();
    element.remove();
  });

  it('shows a reply that waited on a roll from its first line once it is revealed', () => {
    const { element, rerender, unmount } = mount();
    const waiting: ChatMessage = {
      ...dm,
      context: { intent: 'pending_roll_request' },
    };
    act(() => rerender({ messages: [player, waiting] }));
    expect(element.scrollTop).toBe(2000);
    // The answered roll reveals the reply behind the player's line.
    act(() => rerender({ messages: [player, dm, { text: 'I rolled 14.', sender: 'player' }] }));
    expect(element.scrollTop).toBe(1184);
    unmount();
    element.remove();
  });
});
