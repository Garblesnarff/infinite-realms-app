import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  registerDmAutoplayPlayer,
  requestDmAutoplay,
  resetDmAutoplayBridgeForTests,
} from '../dm-line-autoplay';
import { DmLineAutoplay } from '../DmLineAutoplay';

import type { ChatMessage } from '@/types/game';

import { PlayerSettings } from '@/features/settings/PlayerSettings';
import { readTableSettings, writeTableSettings } from '@/features/settings/table-settings';
import {
  declineAiVoiceNotice,
  isStandardVoiceActive,
  reloadVoiceModeStatus,
  setNarrationAccountPlan,
  setVoiceMode,
} from '@/services/voice/voice-mode-store';

const authState = vi.hoisted(() => ({
  auth: undefined as { userPlan: string | null; userPlanLoading: boolean } | undefined,
}));

vi.mock('@/contexts/AuthContext', () => ({
  useOptionalAuth: () => ({ ...authState.auth, user: { id: 'autoplay-fixture' } }),
}));

vi.mock('@/contexts/VoiceContext', () => ({
  useVoiceContext: () => ({ playMessage: vi.fn() }),
}));

const dm = (id: string, text = `Line ${id}`): ChatMessage => ({ id, sender: 'dm', text });

const ListenButton = (): React.ReactElement => (
  <button type="button" aria-label="Listen to this message">
    Listen
  </button>
);

describe('DmLineAutoplay', () => {
  let play: ReturnType<typeof vi.fn>;
  const standardAtPlay: boolean[] = [];

  beforeEach(() => {
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    reloadVoiceModeStatus();
    resetDmAutoplayBridgeForTests();
    authState.auth = { userPlan: 'free', userPlanLoading: false };
    // VoiceContext is mocked, so it never reports the plan. The store keeps
    // accountPlan for the whole Vitest worker. Match this file's auth, or a
    // neighbour that left "pro" or "free" decides this play.
    setNarrationAccountPlan('free');
    standardAtPlay.length = 0;
    play = vi.fn(() => {
      standardAtPlay.push(isStandardVoiceActive());
    });
    registerDmAutoplayPlayer(play);
    vi.spyOn(global, 'fetch');
  });

  afterEach(() => {
    setNarrationAccountPlan(undefined);
    resetDmAutoplayBridgeForTests();
    vi.restoreAllMocks();
    cleanup();
  });

  const enableAutoplay = (): void => {
    const current = readTableSettings('autoplay-fixture');
    writeTableSettings('autoplay-fixture', { ...current, narrationAutoPlay: true });
  };

  it('starts no line by itself after "Not now" in this session (#1941)', () => {
    enableAutoplay();
    declineAiVoiceNotice();
    const { rerender } = render(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old')]} />
      </>,
    );
    rerender(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old'), dm('new')]} />
      </>,
    );

    expect(play).not.toHaveBeenCalled();
  });

  it('does not play a redelivered message with the same id', () => {
    enableAutoplay();
    const { rerender } = render(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old')]} />
      </>,
    );
    rerender(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old'), dm('new', 'The door opens.')]} />
      </>,
    );
    expect(play).toHaveBeenCalledTimes(1);

    rerender(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old'), { ...dm('new', 'The door opens.') }]} />
      </>,
    );
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('does not play a line queued for a session that has gone', () => {
    enableAutoplay();
    resetDmAutoplayBridgeForTests();
    requestDmAutoplay('old', 'From the last table.');
    const { unmount } = render(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('seen')]} />
      </>,
    );
    unmount();
    const next = vi.fn();
    registerDmAutoplayPlayer(next);
    expect(next).not.toHaveBeenCalled();
  });

  it('does not speak history, and speaks a later DM line once', () => {
    enableAutoplay();
    const { rerender } = render(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old')]} />
      </>,
    );
    expect(play).not.toHaveBeenCalled();

    rerender(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old'), dm('new', 'The door opens.')]} />
      </>,
    );
    expect(play).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledWith('new', 'The door opens.', undefined);

    rerender(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old'), dm('new', 'The door opens.')]} />
      </>,
    );
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('follows the Settings switch on the same page, regardless of the retired flag', () => {
    localStorage.setItem('progressive-voice-enabled', '0');
    const table = (messages: ChatMessage[]) => (
      <>
        <ListenButton />
        <PlayerSettings />
        <DmLineAutoplay messages={messages} />
      </>
    );
    const { rerender } = render(table([dm('old')]));
    fireEvent.click(screen.getByRole('button', { name: 'Listen to this message' }));
    rerender(table([dm('old'), dm('silent')]));
    expect(play).not.toHaveBeenCalled();

    const setting = screen.getByRole('switch', { name: 'Read new DM messages aloud' });
    fireEvent.click(setting);
    expect(play).not.toHaveBeenCalled();
    rerender(table([dm('old'), dm('silent'), dm('read')]));
    expect(play).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledWith('read', 'Line read', undefined);

    fireEvent.click(setting);
    rerender(table([dm('old'), dm('silent'), dm('read'), dm('quiet')]));
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('plays Standard for a free account, even if premium was saved, and keeps the setting', () => {
    enableAutoplay();
    setVoiceMode('premium');
    const fetchSpy = vi.mocked(global.fetch);
    const { rerender } = render(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old')]} />
      </>,
    );
    rerender(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old'), dm('new')]} />
      </>,
    );

    expect(standardAtPlay).toEqual([true]);
    // #1941: the plan decides. Storing 'standard' here kept a later paid plan on the free voice.
    expect(localStorage.getItem('progressive-voice-mode')).toBe(JSON.stringify('premium'));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['this browser stored nothing', null],
    ['an older version stored standard for the free plan', JSON.stringify('standard')],
  ])('a free player who pays hears the premium voice: %s (#1941)', (_case, stored) => {
    if (stored) localStorage.setItem('progressive-voice-mode', stored);
    reloadVoiceModeStatus();
    enableAutoplay();
    const table = (messages: ChatMessage[]): React.ReactElement => (
      <DmLineAutoplay messages={messages} />
    );
    const { rerender } = render(table([dm('old')]));
    rerender(table([dm('old'), dm('free')]));
    expect(standardAtPlay).toEqual([true]);

    // The player pays, then opens the page again.
    authState.auth = { userPlan: 'pro', userPlanLoading: false };
    reloadVoiceModeStatus();
    rerender(table([dm('old'), dm('free'), dm('paid')]));

    expect(standardAtPlay).toEqual([true, false]);
    expect(localStorage.getItem('progressive-voice-mode')).not.toBe(JSON.stringify('standard'));
  });

  it('leaves a Legend account on premium and does not write Standard', () => {
    enableAutoplay();
    authState.auth = { userPlan: 'pro', userPlanLoading: false };
    setNarrationAccountPlan('pro');
    const { rerender } = render(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old')]} />
      </>,
    );
    rerender(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old'), dm('new')]} />
      </>,
    );

    expect(play).toHaveBeenCalledTimes(1);
    expect(standardAtPlay).toEqual([false]);
    expect(localStorage.getItem('progressive-voice-mode')).toBeNull();
  });

  it('does not play or write a mode while the plan is still loading', () => {
    enableAutoplay();
    authState.auth = { userPlan: null, userPlanLoading: true };
    setNarrationAccountPlan(null);
    const { rerender } = render(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old')]} />
      </>,
    );
    rerender(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old'), dm('new')]} />
      </>,
    );
    expect(play).not.toHaveBeenCalled();
    expect(localStorage.getItem('progressive-voice-mode')).toBeNull();

    authState.auth = { userPlan: 'free', userPlanLoading: false };
    setNarrationAccountPlan('free');
    rerender(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old'), dm('new')]} />
      </>,
    );
    expect(standardAtPlay).toEqual([true]);
  });

  it('stays off after an unrelated click', () => {
    const { rerender } = render(
      <>
        <button type="button">Send</button>
        <DmLineAutoplay messages={[dm('old')]} />
      </>,
    );
    fireEvent.click(document.querySelector('button') as HTMLButtonElement);
    rerender(
      <>
        <button type="button">Send</button>
        <DmLineAutoplay messages={[dm('old'), dm('new')]} />
      </>,
    );
    expect(play).not.toHaveBeenCalled();
  });
});
