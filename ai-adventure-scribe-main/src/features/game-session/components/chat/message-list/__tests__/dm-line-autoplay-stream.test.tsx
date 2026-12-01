import { cleanup, fireEvent, render } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerDmAutoplayPlayer, resetDmAutoplayBridgeForTests } from '../dm-line-autoplay';
import { DmLineAutoplay } from '../DmLineAutoplay';

import type { ChatMessage } from '@/types/game';

import { reloadVoiceModeStatus } from '@/services/voice/voice-mode-store';

vi.mock('@/contexts/AuthContext', () => ({
  useOptionalAuth: () => ({ userPlan: 'free', userPlanLoading: false }),
}));

vi.mock('@/contexts/VoiceContext', () => ({
  useVoiceContext: () => ({ playMessage: vi.fn() }),
}));

const dm = (id: string, text = id): ChatMessage => ({ id, sender: 'dm', text });

describe('DmLineAutoplay stream and withheld lines', () => {
  const play = vi.fn();

  beforeEach(() => {
    cleanup();
    localStorage.clear();
    reloadVoiceModeStatus();
    resetDmAutoplayBridgeForTests();
    play.mockClear();
    registerDmAutoplayPlayer(play);
  });

  it('waits until the DM finishes, and skips a withheld roll reply until it is on screen', () => {
    const withheld: ChatMessage = {
      id: 'roll',
      sender: 'dm',
      text: 'Roll.',
      context: { intent: 'pending_roll_request' },
    };
    const { rerender } = render(
      <>
        <button type="button" aria-label="Listen to this message">
          Listen
        </button>
        <DmLineAutoplay messages={[dm('old')]} isDmWriting />
      </>,
    );
    fireEvent.click(document.querySelector('button') as HTMLButtonElement);
    rerender(
      <>
        <button type="button" aria-label="Listen to this message">
          Listen
        </button>
        <DmLineAutoplay messages={[dm('old'), dm('partial', 'The')]} isDmWriting />
      </>,
    );
    expect(play).not.toHaveBeenCalled();
    rerender(
      <>
        <button type="button" aria-label="Listen to this message">
          Listen
        </button>
        <DmLineAutoplay messages={[dm('old'), dm('partial', 'The door opens.'), withheld]} />
      </>,
    );
    expect(play).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledWith('partial', 'The door opens.', undefined);
    rerender(
      <>
        <button type="button" aria-label="Listen to this message">
          Listen
        </button>
        <DmLineAutoplay
          messages={[dm('old'), dm('partial', 'The door opens.'), dm('roll', 'You make it.')]}
        />
      </>,
    );
    expect(play).toHaveBeenLastCalledWith('roll', 'You make it.', undefined);
  });
});
