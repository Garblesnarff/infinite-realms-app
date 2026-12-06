import { cleanup, fireEvent, render } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  registerDmAutoplayPlayer,
  requestDmAutoplay,
  resetDmAutoplayBridgeForTests,
} from '../dm-line-autoplay';
import { DmLineAutoplay } from '../DmLineAutoplay';

import type { ChatMessage } from '@/types/game';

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
  useOptionalAuth: () => authState.auth,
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

  const arm = (): void => {
    fireEvent.click(document.querySelector('button') as HTMLButtonElement);
  };

  it('starts no line by itself after "Not now" in this session (#1941)', () => {
    declineAiVoiceNotice();
    const { rerender } = render(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old')]} />
      </>,
    );
    arm();
    rerender(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old'), dm('new')]} />
      </>,
    );

    expect(play).not.toHaveBeenCalled();
  });

  it('does not play a redelivered message with the same id', () => {
    const { rerender } = render(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old')]} />
      </>,
    );
    arm();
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
    const { rerender } = render(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old')]} />
      </>,
    );
    arm();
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

  it('stays silent until Listen, and stays silent when narration is off', () => {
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

    localStorage.setItem('progressive-voice-enabled', '0');
    arm();
    rerender(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old'), dm('new'), dm('after')]} />
      </>,
    );
    expect(play).not.toHaveBeenCalled();
  });

  it('forces Standard before play for a free account, even if premium was saved', () => {
    setVoiceMode('premium');
    const fetchSpy = vi.mocked(global.fetch);
    const { rerender } = render(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old')]} />
      </>,
    );
    arm();
    rerender(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old'), dm('new')]} />
      </>,
    );

    expect(standardAtPlay).toEqual([true]);
    expect(localStorage.getItem('progressive-voice-mode')).toBe(JSON.stringify('standard'));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('leaves a Legend account on premium and does not write Standard', () => {
    authState.auth = { userPlan: 'pro', userPlanLoading: false };
    setNarrationAccountPlan('pro');
    const { rerender } = render(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old')]} />
      </>,
    );
    arm();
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
    authState.auth = { userPlan: null, userPlanLoading: true };
    setNarrationAccountPlan(null);
    const { rerender } = render(
      <>
        <ListenButton />
        <DmLineAutoplay messages={[dm('old')]} />
      </>,
    );
    arm();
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

  it('does not treat a click that is not Listen as the gesture', () => {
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
