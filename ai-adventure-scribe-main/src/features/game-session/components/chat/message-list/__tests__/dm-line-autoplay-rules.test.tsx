import { render } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  autoplayVoiceAction,
  newestDmLineToSpeak,
  registerDmAutoplayPlayer,
  requestDmAutoplay,
  resetDmAutoplayBridgeForTests,
  useRegisterDmAutoplay,
} from '../dm-line-autoplay';

import type { ChatMessage } from '@/types/game';

const playFromContext = vi.hoisted(() => vi.fn());

vi.mock('@/contexts/VoiceContext', () => ({
  useVoiceContext: () => ({ playMessage: playFromContext }),
}));

const dm = (id: string): ChatMessage => ({ id, sender: 'dm', text: id });

describe('autoplay voice choice', () => {
  it('keeps premium for a paid plan and Standard for every other known plan', () => {
    expect(autoplayVoiceAction({ authPresent: true, plan: 'pro', planLoading: false })).toBe(
      'premium',
    );
    expect(autoplayVoiceAction({ authPresent: true, plan: 'enterprise', planLoading: false })).toBe(
      'premium',
    );
    expect(autoplayVoiceAction({ authPresent: true, plan: 'tester', planLoading: false })).toBe(
      'premium',
    );
    expect(autoplayVoiceAction({ authPresent: true, plan: 'free', planLoading: false })).toBe(
      'standard',
    );
    expect(autoplayVoiceAction({ authPresent: true, plan: 'unknown', planLoading: false })).toBe(
      'standard',
    );
    expect(autoplayVoiceAction({ authPresent: false, plan: null, planLoading: false })).toBe(
      'standard',
    );
  });

  it('waits while the plan is missing', () => {
    expect(autoplayVoiceAction({ authPresent: true, plan: null, planLoading: true })).toBe('wait');
    expect(autoplayVoiceAction({ authPresent: true, plan: null, planLoading: false })).toBe('wait');
  });

  it('returns only a new DM line', () => {
    const seen = new Set(['old']);
    expect(newestDmLineToSpeak([dm('old'), { id: 'p', sender: 'player', text: 'hi' }], seen)).toBe(
      null,
    );
    expect(newestDmLineToSpeak([dm('old'), dm('new')], seen)?.id).toBe('new');
    seen.add('new');
    expect(newestDmLineToSpeak([dm('old'), dm('new'), dm('later')], seen)?.id).toBe('later');
    expect(newestDmLineToSpeak([dm('new'), { sender: 'dm', text: 'no id' }], new Set())).toBeNull();
  });
});

describe('autoplay bridge', () => {
  beforeEach(() => {
    resetDmAutoplayBridgeForTests();
    playFromContext.mockClear();
  });

  it('plays through VoiceProvider once the message row has registered', () => {
    function Probe(): React.ReactElement {
      useRegisterDmAutoplay();
      return <span />;
    }
    requestDmAutoplay('queued', 'Waiting.');
    expect(playFromContext).not.toHaveBeenCalled();
    render(<Probe />);
    expect(playFromContext).toHaveBeenCalledWith('queued', 'Waiting.', undefined);
  });

  it('keeps playing after one of two rows unmounts its registration', () => {
    const play = vi.fn();
    const unregisterFirst = registerDmAutoplayPlayer(play);
    const unregisterSecond = registerDmAutoplayPlayer(play);
    unregisterFirst();
    requestDmAutoplay('still', 'Here.');
    expect(play).toHaveBeenCalledWith('still', 'Here.', undefined);
    unregisterSecond();
    play.mockClear();
    requestDmAutoplay('gone', 'No row.');
    expect(play).not.toHaveBeenCalled();
  });
});
