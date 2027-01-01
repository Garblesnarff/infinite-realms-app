/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @typescript-eslint/no-unsafe-function-type */
/* eslint-disable @typescript-eslint/explicit-function-return-type */
/* eslint-disable max-lines */
import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { useVoiceAudioControl } from '../use-voice-audio-control';

import { readTableSettings, writeTableSettings } from '@/features/settings/table-settings';
import { setNarrationSpeedUser } from '@/services/voice/narration-speed';

// Mock logger
vi.mock('@/lib/logger', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

// Mock Audio
class MockAudio {
  src = '';
  volume = 1;
  playbackRate = 1;
  currentTime = 0;
  private listeners: Record<string, Set<Function>> = {};

  addEventListener(event: string, callback: Function) {
    if (!this.listeners[event]) this.listeners[event] = new Set();
    this.listeners[event].add(callback);
  }

  removeEventListener(event: string, callback: Function) {
    this.listeners[event]?.delete(callback);
  }

  play = vi.fn().mockResolvedValue(undefined);
  pause = vi.fn();
  load = vi.fn();

  // Helper to trigger events in tests
  trigger(event: string, data?: any) {
    this.listeners[event]?.forEach((cb) => cb(data));
  }
}

describe('useVoiceAudioControl', () => {
  let mockAudioInstances: MockAudio[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    setNarrationSpeedUser(null);
    mockAudioInstances = [];

    // Setup global Audio mock
    vi.stubGlobal(
      'Audio',
      vi.fn(() => {
        const instance = new MockAudio();
        mockAudioInstances.push(instance);
        return instance;
      }),
    );

    // Setup global URL mock
    vi.stubGlobal('URL', {
      revokeObjectURL: vi.fn(),
    });
  });

  it('should initialize with default volume and muted state', () => {
    const { result } = renderHook(() => useVoiceAudioControl());
    expect(result.current.volume).toBe(1);
    expect(result.current.isMuted).toBe(false);
  });

  it('should initializeAudioContext correctly', () => {
    const { result } = renderHook(() => useVoiceAudioControl());
    let audio: any;

    act(() => {
      audio = result.current.initializeAudioContext();
    });

    expect(Audio).toHaveBeenCalled();
    expect(audio).toBeInstanceOf(MockAudio);
    expect(audio.volume).toBe(1);

    // Should not create a second one if called again
    act(() => {
      const secondAudio = result.current.initializeAudioContext();
      expect(secondAudio).toBe(audio);
      expect(Audio).toHaveBeenCalledTimes(1);
    });
  });

  it('should respect muted state in initializeAudioContext', () => {
    window.localStorage.setItem('progressive-voice-muted', '1');
    const { result } = renderHook(() => useVoiceAudioControl());

    let audio: any;
    act(() => {
      audio = result.current.initializeAudioContext();
    });

    expect(audio.volume).toBe(0);
  });

  it('should playAudioSegment successfully', async () => {
    const onSegmentStart = vi.fn();
    const onSegmentEnd = vi.fn();
    const { result } = renderHook(() => useVoiceAudioControl({ onSegmentStart, onSegmentEnd }));

    const segment = {
      character: 'Test Character',
      text: 'Test Text',
      audioUrl: 'blob:test-url',
    } as any;

    let playPromise: Promise<void>;
    act(() => {
      playPromise = result.current.playAudioSegment(segment, 0);
    });

    const audio = mockAudioInstances[0];
    expect(audio.src).toBe(segment.audioUrl);
    expect(audio.load).toHaveBeenCalled();
    expect(onSegmentStart).not.toHaveBeenCalled();

    // Trigger loadeddata and let play() resolve.
    await act(async () => {
      audio.trigger('loadeddata');
    });
    expect(onSegmentStart).toHaveBeenCalledWith(0);

    expect(audio.play).toHaveBeenCalled();
    expect(audio.playbackRate).toBe(1);

    // Trigger ended
    act(() => {
      audio.trigger('ended');
    });

    await playPromise!;
    expect(onSegmentEnd).toHaveBeenCalledWith(0, segment.audioUrl);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(segment.audioUrl);
  });

  it('sets playbackRate from the stored narration speed', async () => {
    setNarrationSpeedUser('user-a');
    writeTableSettings('user-a', { ...readTableSettings('user-a'), narrationSpeed: 1.25 });
    const { result } = renderHook(() => useVoiceAudioControl());
    const segment = {
      character: 'Narrator',
      text: 'The door opens.',
      audioUrl: 'blob:rate',
    } as any;

    let playPromise = Promise.resolve();
    act(() => {
      playPromise = result.current.playAudioSegment(segment, 0);
    });

    const audio = mockAudioInstances[0];
    act(() => {
      audio.trigger('loadeddata');
    });
    expect(audio.playbackRate).toBe(1.25);

    act(() => {
      audio.trigger('ended');
    });
    await playPromise;
  });

  it('should handle missing audioUrl in playAudioSegment', async () => {
    const { result } = renderHook(() => useVoiceAudioControl());
    const segment = { audioUrl: '' } as any;

    await result.current.playAudioSegment(segment, 0);
    expect(Audio).not.toHaveBeenCalled();
  });

  it('should handle audio error in playAudioSegment', async () => {
    const { result } = renderHook(() => useVoiceAudioControl());
    const segment = {
      audioUrl: 'blob:test-url',
      text: 'Error text',
      character: 'Error character',
    } as any;

    let playPromise: Promise<void>;
    act(() => {
      playPromise = result.current.playAudioSegment(segment, 0);
    });

    const audio = mockAudioInstances[0];
    act(() => {
      audio.trigger('error', new Event('error'));
    });

    await expect(playPromise!).rejects.toThrow('Audio could not play');
  });

  it('should handle audio abort in playAudioSegment', async () => {
    const { result } = renderHook(() => useVoiceAudioControl());
    const segment = {
      audioUrl: 'blob:test-url',
      text: 'Abort text',
      character: 'Abort character',
    } as any;

    let playPromise: Promise<void>;
    act(() => {
      playPromise = result.current.playAudioSegment(segment, 0);
    });

    const audio = mockAudioInstances[0];
    act(() => {
      audio.trigger('loadeddata');
      audio.trigger('abort');
    });

    await playPromise!;
  });

  it('plays each line on the element from the tap, however late the line is (#1941)', async () => {
    const { result } = renderHook(() => useVoiceAudioControl());
    const line = (n: number) => ({ audioUrl: `blob:line-${n}`, text: `Line ${n}` }) as any;
    act(() => {
      result.current.initializeAudioContext();
    });
    const [audio] = mockAudioInstances;
    expect(audio.load).toHaveBeenCalledTimes(1);

    for (const n of [1, 2, 3]) {
      let isDone = false;
      let playPromise: Promise<void>;
      act(() => {
        playPromise = result.current.playAudioSegment(line(n), n).then(() => {
          isDone = true;
        });
      });
      expect(audio.src).toBe(`blob:line-${n}`);
      // A new address on a used element fires `abort` for the line before it.
      await act(async () => {
        audio.trigger('abort');
      });
      expect(isDone).toBe(false);
      await act(async () => {
        audio.trigger('loadeddata');
      });
      act(() => {
        audio.trigger('ended');
      });
      await playPromise!;
    }
    expect(audio.play).toHaveBeenCalledTimes(3);
    expect(mockAudioInstances).toHaveLength(1);
  });

  it('makes the player at the first tap on the page, for lines that play by themselves', () => {
    const { result } = renderHook(() => useVoiceAudioControl());
    expect(mockAudioInstances).toHaveLength(0);

    document.body.click();
    document.body.click();
    expect(mockAudioInstances[0].load).toHaveBeenCalledTimes(1);
    act(() => {
      result.current.playAudioSegment({ audioUrl: 'blob:late', text: 'Late' } as any, 0);
    });

    expect(mockAudioInstances).toHaveLength(1);
    expect(mockAudioInstances[0].src).toBe('blob:late');
  });

  it('a new line stops the line that still plays', async () => {
    const { result } = renderHook(() => useVoiceAudioControl());
    act(() => {
      result.current.initializeAudioContext();
    });
    let first: Promise<void>;
    act(() => {
      first = result.current.playAudioSegment({ audioUrl: 'blob:1', text: 'One' } as any, 0);
    });
    act(() => {
      result.current.playAudioSegment({ audioUrl: 'blob:2', text: 'Two' } as any, 1);
    });
    await first!;
    expect(mockAudioInstances[0].src).toBe('blob:2');
  });

  it('should pausePlayback correctly', async () => {
    const onPlaybackPause = vi.fn();
    const { result } = renderHook(() => useVoiceAudioControl({ onPlaybackPause }));

    // Start playing first to set currentAudio
    const segment = {
      audioUrl: 'blob:test-url',
      text: 'Pause text',
      character: 'Pause character',
    } as any;
    act(() => {
      result.current.playAudioSegment(segment, 0);
    });
    const audio = mockAudioInstances[0];
    act(() => {
      audio.trigger('loadeddata');
    });

    act(() => {
      result.current.pausePlayback();
    });

    expect(audio.pause).toHaveBeenCalled();
    expect(onPlaybackPause).toHaveBeenCalled();
  });

  it('should resumePlayback correctly', async () => {
    const onPlaybackResume = vi.fn();
    const { result } = renderHook(() => useVoiceAudioControl({ onPlaybackResume }));

    // Start playing first to set currentAudio
    const segment = {
      audioUrl: 'blob:test-url',
      text: 'Resume text',
      character: 'Resume character',
    } as any;
    act(() => {
      result.current.playAudioSegment(segment, 0);
    });
    const audio = mockAudioInstances[0];
    act(() => {
      audio.trigger('loadeddata');
    });

    let resumeResult: boolean;
    await act(async () => {
      resumeResult = await result.current.resumePlayback();
    });

    expect(audio.play).toHaveBeenCalledTimes(2); // Once for initial play, once for resume
    expect(onPlaybackResume).toHaveBeenCalled();
    expect(resumeResult!).toBe(true);
  });

  it('should return false when resumePlayback is called with no audio', async () => {
    const { result } = renderHook(() => useVoiceAudioControl());
    let resumeResult: boolean;
    await act(async () => {
      resumeResult = await result.current.resumePlayback();
    });
    expect(resumeResult!).toBe(false);
  });

  it('should stopPlayback correctly', () => {
    const onPlaybackStop = vi.fn();
    const { result } = renderHook(() => useVoiceAudioControl({ onPlaybackStop }));

    const segment = {
      audioUrl: 'blob:test-url',
      text: 'Stop text',
      character: 'Stop character',
    } as any;
    act(() => {
      result.current.playAudioSegment(segment, 0);
    });
    const audio = mockAudioInstances[0];
    act(() => {
      audio.trigger('loadeddata');
    });

    act(() => {
      result.current.stopPlayback([segment]);
    });

    expect(audio.pause).toHaveBeenCalled();
    expect(audio.currentTime).toBe(0);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(segment.audioUrl);
    expect(onPlaybackStop).toHaveBeenCalled();
  });

  it('does not start a cancelled clip when the browser finishes loading it', async () => {
    const onSegmentStart = vi.fn();
    const { result } = renderHook(() => useVoiceAudioControl({ onSegmentStart }));
    const segment = { audioUrl: 'blob:cancelled', text: 'Old line.' } as any;
    const playback = result.current.playAudioSegment(segment, 0);
    const audio = mockAudioInstances[0];

    act(() => {
      result.current.stopPlayback([segment]);
      audio.trigger('loadeddata');
    });

    await playback;
    expect(audio.play).not.toHaveBeenCalled();
    expect(onSegmentStart).not.toHaveBeenCalled();
  });

  it('should handleSetVolume correctly', () => {
    const { result } = renderHook(() => useVoiceAudioControl());

    // Mock current audio
    const segment = {
      audioUrl: 'blob:test-url',
      text: 'Volume text',
      character: 'Volume character',
    } as any;
    act(() => {
      result.current.playAudioSegment(segment, 0);
    });
    const audio = mockAudioInstances[0];
    act(() => {
      audio.trigger('loadeddata');
    });

    act(() => {
      result.current.handleSetVolume(0.5);
    });

    expect(result.current.volume).toBe(0.5);
    expect(audio.volume).toBe(0.5);
    expect(window.localStorage.getItem('progressive-voice-volume')).toBe('0.5');
  });

  it('should clamp volume between 0 and 1', () => {
    const { result } = renderHook(() => useVoiceAudioControl());

    act(() => {
      result.current.handleSetVolume(1.5);
    });
    expect(result.current.volume).toBe(1);

    act(() => {
      result.current.handleSetVolume(-0.5);
    });
    expect(result.current.volume).toBe(0);
  });

  it('should toggleMute correctly', () => {
    const { result } = renderHook(() => useVoiceAudioControl());

    // Mock current audio
    const segment = {
      audioUrl: 'blob:test-url',
      text: 'Mute text',
      character: 'Mute character',
    } as any;
    act(() => {
      result.current.playAudioSegment(segment, 0);
    });
    const audio = mockAudioInstances[0];
    act(() => {
      audio.trigger('loadeddata');
    });

    act(() => {
      result.current.toggleMute();
    });

    expect(result.current.isMuted).toBe(true);
    expect(audio.volume).toBe(0);
    expect(window.localStorage.getItem('progressive-voice-muted')).toBe('1');

    act(() => {
      result.current.toggleMute();
    });

    expect(result.current.isMuted).toBe(false);
    expect(audio.volume).toBe(1);
    expect(window.localStorage.getItem('progressive-voice-muted')).toBe('0');
  });

  it('should maintain referential stability for the returned object', () => {
    const { result, rerender } = renderHook(() => useVoiceAudioControl());
    const initialRef = result.current;

    rerender();

    expect(result.current).toBe(initialRef);
  });
});
