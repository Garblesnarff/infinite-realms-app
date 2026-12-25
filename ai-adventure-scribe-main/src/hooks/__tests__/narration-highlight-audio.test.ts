import { renderHook, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useVoiceAudioControl } from '../use-voice-audio-control';

import {
  readNarrationHighlight,
  resetNarrationHighlightForTests,
} from '@/services/voice/narration-highlight';

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

class MockAudio {
  src = '';
  volume = 1;
  playbackRate = 1;
  currentTime = 0;
  private listeners: Record<string, Set<(data?: unknown) => void>> = {};

  addEventListener(event: string, callback: (data?: unknown) => void) {
    if (!this.listeners[event]) this.listeners[event] = new Set();
    this.listeners[event].add(callback);
  }

  removeEventListener(event: string, callback: (data?: unknown) => void) {
    this.listeners[event]?.delete(callback);
  }

  play = vi.fn().mockResolvedValue(undefined);
  pause = vi.fn();
  load = vi.fn();

  trigger(event: string) {
    this.listeners[event]?.forEach((callback) => callback());
  }
}

describe('playAudioSegment narration highlight', () => {
  let audio: MockAudio;

  beforeEach(() => {
    resetNarrationHighlightForTests();
    window.localStorage.clear();
    audio = new MockAudio();
    vi.stubGlobal(
      'Audio',
      vi.fn(() => audio),
    );
    vi.stubGlobal('URL', { revokeObjectURL: vi.fn() });
  });

  it('marks the segment while its clip is starting and clears the mark when the clip ends', async () => {
    const { result } = renderHook(() => useVoiceAudioControl());
    let playPromise = Promise.resolve();
    act(() => {
      playPromise = result.current.playAudioSegment(
        { text: 'The door opens.', audioUrl: 'blob:clip', character: 'Narrator' } as never,
        0,
      );
    });

    expect(readNarrationHighlight()).toEqual({ index: 0, text: 'The door opens.' });

    act(() => {
      audio.trigger('ended');
    });
    await playPromise;
    expect(readNarrationHighlight()).toBeNull();
  });

  it('marks the line on the screen, not the shortened words at the place of the clip (#63)', () => {
    const { result } = renderHook(() => useVoiceAudioControl());
    const source = { index: 2, text: 'You take 3 damage and fall.' };
    act(() => {
      void result.current.playAudioSegment(
        { text: 'You take damage and fall.', audioUrl: 'blob:clip', source } as never,
        0,
      );
    });

    expect(readNarrationHighlight()).toEqual(source);
  });
});
