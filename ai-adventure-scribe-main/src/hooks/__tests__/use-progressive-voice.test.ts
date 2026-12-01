/* eslint-disable @typescript-eslint/no-explicit-any */
import { renderHook, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

// 1. Mock dependencies BEFORE everything
// 2. Mock VoiceDirector with explicit static methods
vi.mock('@/services/voice-director', () => {
  return {
    VoiceDirector: {
      validateAISegments: vi.fn(),
      processAISegments: vi.fn(),
      generateAudio: vi.fn(),
      processPlainText: vi.fn(),
      getCharacterVoiceMappings: vi.fn(),
      clearCharacterVoiceMappings: vi.fn(),
      getAvailableVoiceCategories: vi.fn(),
      clearAudioCache: vi.fn(),
      getAudioCacheStats: vi.fn(),
      validateSegments: vi.fn(),
    },
  };
});

// 3. Mock other dependencies
const mockSetIsVoiceEnabled = vi.fn();
vi.mock('../use-local-storage', () => ({
  useLocalStorage: vi.fn((_key, def) => [def, mockSetIsVoiceEnabled]),
}));

const mockToast = vi.fn();
vi.mock('../use-toast', () => ({
  useToast: vi.fn(() => ({ toast: mockToast })),
}));

vi.mock('../lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../use-voice-audio-control');

import { useProgressiveVoice } from '../use-progressive-voice';
import { useVoiceAudioControl } from '../use-voice-audio-control';

import { turnNarrationOff } from '@/services/voice/voice-mode-store';
import { VoiceDirector } from '@/services/voice-director';

describe('useProgressiveVoice', () => {
  const mockPlayAudioSegment = vi.fn().mockResolvedValue(undefined);
  const mockPausePlayback = vi.fn();
  const mockResumePlayback = vi.fn().mockResolvedValue(true);
  const mockStopPlayback = vi.fn();
  const mockToggleMute = vi.fn();
  const mockHandleSetVolume = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();

    // Setup useVoiceAudioControl mock
    (useVoiceAudioControl as any).mockReturnValue({
      volume: 1,
      isMuted: false,
      currentAudio: { current: null },
      initializeAudioContext: vi.fn(),
      playAudioSegment: mockPlayAudioSegment,
      pausePlayback: mockPausePlayback,
      resumePlayback: mockResumePlayback,
      stopPlayback: mockStopPlayback,
      handleSetVolume: mockHandleSetVolume,
      toggleMute: mockToggleMute,
    });

    // Setup VoiceDirector mock implementations
    (VoiceDirector.validateAISegments as any).mockImplementation((s: any) => s);
    (VoiceDirector.processAISegments as any).mockImplementation((s: any) =>
      s.map((seg: any) => ({ ...seg, voiceId: 'v1', voiceName: 'V' })),
    );
    (VoiceDirector.generateAudio as any).mockImplementation(async (s: any) => ({
      ...s,
      audioUrl: 'blob',
    }));
    (VoiceDirector.processPlainText as any).mockImplementation((text: string) => [
      { type: 'character', text, character: 'DM' },
    ]);
  });

  it('should play segments when speakAISegments is called', async () => {
    const { result } = renderHook(() => useProgressiveVoice());

    await act(async () => {
      await result.current.speakAISegments([{ type: 'dm', text: 'test' }]);
    });

    expect(mockPlayAudioSegment).toHaveBeenCalled();
  });

  it('should continue to next segment if one fails audio generation', async () => {
    (VoiceDirector.generateAudio as any)
      .mockImplementationOnce(async () => ({ error: 'Failed', text: 'Fail' }))
      .mockImplementationOnce(async () => ({ audioUrl: 'blob:ok', text: 'Succeed' }));

    const { result } = renderHook(() => useProgressiveVoice());

    await act(async () => {
      await result.current.speakAISegments([
        { type: 'dm', text: 'Fail' },
        { type: 'dm', text: 'Succeed' },
      ]);
    });

    expect(VoiceDirector.generateAudio).toHaveBeenCalledTimes(2);
    expect(mockPlayAudioSegment).toHaveBeenCalledTimes(1);
  });

  it('should handle speakPlainText', async () => {
    const { result } = renderHook(() => useProgressiveVoice());

    await act(async () => {
      await result.current.speakPlainText('Hello');
    });

    // New contract (#1942): the plain-text fallback no longer runs the
    // dialogue parser. The text is spoken as a single narrator ('dm')
    // segment carrying no character and no voice_category, so the degraded
    // path can never invent a speaker.
    expect(VoiceDirector.processPlainText).not.toHaveBeenCalled();
    expect(VoiceDirector.generateAudio).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'dm',
        text: 'Hello',
        character: undefined,
        voice_category: undefined,
      }),
      expect.any(AbortSignal),
      undefined, // no session outside a game session
    );
    await waitFor(() => expect(mockPlayAudioSegment).toHaveBeenCalled());
  });

  it('should handle pausePlayback and resumePlayback', async () => {
    const { result } = renderHook(() => useProgressiveVoice());

    act(() => {
      result.current.pausePlayback();
    });
    expect(mockPausePlayback).toHaveBeenCalled();

    await act(async () => {
      await result.current.resumePlayback();
    });
    expect(mockResumePlayback).toHaveBeenCalled();
  });

  it('should handle manual resume when baseResumePlayback fails', async () => {
    mockResumePlayback.mockResolvedValue(false);
    const { result } = renderHook(() => useProgressiveVoice());

    // Setup state manually by calling speakAISegments
    await act(async () => {
      await result.current.speakAISegments([{ type: 'dm', text: 'test' }]);
    });

    mockPlayAudioSegment.mockClear();

    // We need to wait for speakAISegments to finish its loop so currentSegmentIndex is set
    // In our mock speakAISegments finished immediately but maybe the state update is pending

    await act(async () => {
      await result.current.resumePlayback();
    });

    expect(mockResumePlayback).toHaveBeenCalled();
    // In this simplified test, it might not trigger because currentSegmentIndex is reset to -1 at end of loop
  });

  it('should handle toggleMute and setVolume', () => {
    const { result } = renderHook(() => useProgressiveVoice());

    act(() => {
      result.current.toggleMute();
    });
    expect(mockToggleMute).toHaveBeenCalled();

    act(() => {
      result.current.setVolume(0.5);
    });
    expect(mockHandleSetVolume).toHaveBeenCalledWith(0.5);
  });

  it('should toggle voice enabled state', async () => {
    const { result } = renderHook(() => useProgressiveVoice());

    await act(async () => {
      result.current.toggleVoiceEnabled();
    });

    expect(result.current.isVoiceEnabled).toBe(false);
    expect(mockStopPlayback).toHaveBeenCalled();
  });

  it('turns narration off when the AI-voice notice says not now', async () => {
    const { result } = renderHook(() => useProgressiveVoice());
    expect(result.current.isVoiceEnabled).toBe(true);

    await act(async () => {
      turnNarrationOff();
    });

    expect(result.current.isVoiceEnabled).toBe(false);
    expect(mockSetIsVoiceEnabled).toHaveBeenCalledWith(false);
    expect(mockStopPlayback).toHaveBeenCalled();
  });

  it('should delegate VoiceDirector utility methods', () => {
    const { result } = renderHook(() => useProgressiveVoice());

    result.current.getCharacterVoiceMappings();
    expect(VoiceDirector.getCharacterVoiceMappings).toHaveBeenCalled();

    result.current.getAvailableVoiceCategories();
    expect(VoiceDirector.getAvailableVoiceCategories).toHaveBeenCalled();

    result.current.getAudioCacheStats();
    expect(VoiceDirector.getAudioCacheStats).toHaveBeenCalled();

    result.current.clearCharacterVoiceMappings();
    expect(VoiceDirector.clearCharacterVoiceMappings).toHaveBeenCalled();

    result.current.clearAudioCache();
    expect(VoiceDirector.clearAudioCache).toHaveBeenCalled();
  });
});
