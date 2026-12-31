import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useBackClosesPanel } from '../use-back-closes-panel';

/** jsdom moves through its history as a browser does: later, and then it sends popstate. */
const wait = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));
const back = async () => {
  window.history.back();
  await wait();
};
const forward = async () => {
  window.history.forward();
  await wait();
};
const at = () => window.location.pathname;

const mount = (phone = true) =>
  renderHook(() => {
    const [panel, setPanel] = useState<string | null>(null);
    useBackClosesPanel(phone && panel !== null, () => setPanel(null));
    return { panel, setPanel };
  });
let view: ReturnType<typeof mount>;
const open = async (panel: string | null) => {
  act(() => view.result.current.setPanel(panel));
  await wait();
};
const panel = () => view.result.current.panel;

describe('useBackClosesPanel (#2402)', () => {
  beforeEach(() => {
    window.history.pushState({ idx: 1 }, '', '/explore/twelve-bells');
    window.history.pushState({ idx: 2 }, '', '/app/game/1');
  });
  afterEach(async () => {
    view.unmount();
    await wait();
  });

  it('Back closes the panel and stays; Back again leaves', async () => {
    view = mount();
    await open('map');
    expect(at()).toBe('/app/game/1');
    await back();
    expect([at(), panel()]).toEqual(['/app/game/1', null]);
    await back();
    expect(at()).toBe('/explore/twelve-bells');
  });

  it('a panel closed by its own button leaves no empty step', async () => {
    view = mount();
    await open('map');
    await open(null);
    await back();
    expect(at()).toBe('/explore/twelve-bells');
  });

  it('two panels after each other: one Back closes, the next leaves', async () => {
    view = mount();
    await open('map');
    await open(null);
    await open('journal');
    // From one panel straight to another.
    await open('tracker');
    await back();
    expect([at(), panel()]).toEqual(['/app/game/1', null]);
    await back();
    expect(at()).toBe('/explore/twelve-bells');
  });

  it('closed and opened again at once, before the browser has stepped back', async () => {
    view = mount();
    await open('map');
    act(() => view.result.current.setPanel(null));
    act(() => view.result.current.setPanel('journal'));
    await wait();
    expect(panel()).toBe('journal');
    await back();
    expect([at(), panel()]).toEqual(['/app/game/1', null]);
    await back();
    expect(at()).toBe('/explore/twelve-bells');
  });

  it('Forward after Back shows the story, and Back still leaves with one press', async () => {
    view = mount();
    await open('map');
    await back();
    await forward();
    expect([at(), panel()]).toEqual(['/app/game/1', null]);
    await back();
    expect(at()).toBe('/explore/twelve-bells');
  });

  it('a reload with a panel open shows the story, and Back leaves with one press', async () => {
    view = mount();
    await open('map');
    // The browser keeps the entry and its state; the page starts again with no panel.
    view.unmount();
    view = mount();
    await wait();
    expect([at(), panel()]).toEqual(['/app/game/1', null]);
    await back();
    expect(at()).toBe('/explore/twelve-bells');
  });

  it('keeps what the router wrote on the entry', async () => {
    view = mount();
    await open('map');
    expect(window.history.state).toMatchObject({ idx: 2 });
  });

  it('does nothing on a wide screen', async () => {
    view = mount(false);
    const steps = window.history.length;
    await open('map');
    expect(window.history.length).toBe(steps);
    await back();
    expect(at()).toBe('/explore/twelve-bells');
  });

  it('the end page inside the game page: Back, Forward and Back again stay one step each (#2402)', async () => {
    const outer = mount();
    view = mount();
    await wait();
    await open('story');
    await back();
    expect([at(), panel()]).toEqual(['/app/game/1', null]);
    // Two steps back would throw him out of the game. jsdom makes one of them, so they are counted.
    const stepBack = vi.spyOn(window.history, 'back');
    await forward();
    expect(stepBack).toHaveBeenCalledTimes(1);
    stepBack.mockRestore();
    expect([at(), panel()]).toEqual(['/app/game/1', null]);
    await back();
    expect(at()).toBe('/explore/twelve-bells');
    outer.unmount();
  });

  it('a panel of the game page that closes as the end page comes takes one step back', async () => {
    const outer = mount();
    act(() => outer.result.current.setPanel('journal'));
    await wait();
    view = mount();
    act(() => outer.result.current.setPanel(null));
    await wait();
    expect(at()).toBe('/app/game/1');
    await back();
    expect(at()).toBe('/explore/twelve-bells');
    outer.unmount();
  });
});
