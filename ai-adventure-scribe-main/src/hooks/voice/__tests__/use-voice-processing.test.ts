/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable max-lines */
import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
  useVoiceProcessing,
  clearVoiceSegmentAudioCache,
  getVoiceSegmentAudioCacheSize,
  hashSegmentText,
  SEGMENT_AUDIO_CACHE_MAX,
} from '../use-voice-processing';

import { logger } from '@/lib/logger';
import { getVoiceCastNpcs, resetVoiceCastForTests } from '@/services/voice/npc-voice-cast-list';
import { VoiceDirector } from '@/services/voice-director';

// Mock VoiceDirector
vi.mock('@/services/voice-director', () => ({
  VoiceDirector: {
    generateAudio: vi.fn(),
    validateAISegments: vi.fn(),
    processAISegments: vi.fn(),
    castAISegments: vi.fn(async (segments) => segments),
    processPlainText: vi.fn(),
  },
}));

// Mock logger
vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
  },
}));

describe('useVoiceProcessing', () => {
  const mockSetState = vi.fn();
  const mockToast = vi.fn();
  const mockPlayAudioSegment = vi.fn();
  const mockInitializeAudioContext = vi.fn();
  const mockStopPlayback = vi.fn();
  const mockBaseResumePlayback = vi.fn();

  const defaultProps = {
    state: {
      isProcessing: false,
      isPlaying: false,
      isPaused: false,
      segments: [],
      currentSegmentIndex: -1,
    } as any,
    setState: mockSetState,
    toast: mockToast,
    playAudioSegment: mockPlayAudioSegment,
    initializeAudioContext: mockInitializeAudioContext,
    stopPlayback: mockStopPlayback,
    baseResumePlayback: mockBaseResumePlayback,
    currentAudio: { current: null } as any,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    // jsdom has none, and a run releases the addresses of its clips (#1941).
    URL.revokeObjectURL = vi.fn();
    clearVoiceSegmentAudioCache();
    resetVoiceCastForTests();
    // Ensure default state for each test
    defaultProps.state = {
      isProcessing: false,
      isPlaying: false,
      isPaused: false,
      isStalled: false,
      segments: [],
      currentSegmentIndex: -1,
    };
  });

  it('should process segments progressively', async () => {
    const aiSegments = [{ type: 'dm', text: 'Hello', character: 'DM' }];
    const voiceSegments = [{ character: 'DM', text: 'Hello', voice_category: 'dm' }];

    (VoiceDirector.validateAISegments as any).mockReturnValue(aiSegments);
    (VoiceDirector.processAISegments as any).mockReturnValue(voiceSegments);
    (VoiceDirector.generateAudio as any).mockResolvedValue({
      ...voiceSegments[0],
      audioUrl: 'http://test.com/audio.mp3',
    });

    const { result } = renderHook(() => useVoiceProcessing(defaultProps));

    await act(async () => {
      await result.current.speakAISegments(aiSegments as any);
    });

    expect(VoiceDirector.processAISegments).toHaveBeenCalled();
    expect(VoiceDirector.generateAudio).toHaveBeenCalled();
    expect(mockPlayAudioSegment).toHaveBeenCalled();
    expect(mockSetState).toHaveBeenCalledWith(expect.any(Function));
  });

  it('passes the game session to each voice generation (#2269)', async () => {
    const aiSegments = [{ type: 'dm', text: 'Hello', character: 'DM' }];
    const voiceSegments = [{ character: 'DM', text: 'Hello', voice_category: 'dm' }];

    (VoiceDirector.validateAISegments as any).mockReturnValue(aiSegments);
    (VoiceDirector.processAISegments as any).mockReturnValue(voiceSegments);
    (VoiceDirector.generateAudio as any).mockResolvedValue({
      ...voiceSegments[0],
      audioUrl: 'http://test.com/audio.mp3',
    });

    const { result } = renderHook(() =>
      useVoiceProcessing({ ...defaultProps, sessionId: 'session-2269' }),
    );

    await act(async () => {
      await result.current.speakAISegments(aiSegments as any);
    });

    expect(VoiceDirector.generateAudio).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Hello' }),
      expect.any(AbortSignal),
      'session-2269',
    );
  });

  it('keeps the NPCs the voice cast returned for the cast list', async () => {
    const cast = [
      {
        type: 'character' as const,
        text: 'The gate is shut.',
        character: 'Mara',
        npc_id: 'npc-1',
        voice_id: 'fena',
      },
    ];
    vi.mocked(VoiceDirector.castAISegments).mockResolvedValueOnce(cast as any);
    vi.mocked(VoiceDirector.validateAISegments).mockReturnValue(cast as any);
    vi.mocked(VoiceDirector.processAISegments).mockReturnValue([
      { type: 'character', text: 'The gate is shut.', character: 'Mara' } as any,
    ]);
    vi.mocked(VoiceDirector.generateAudio).mockResolvedValue({
      audioUrl: 'mock:mara',
      text: 'The gate is shut.',
    } as any);

    window.history.pushState({}, '', '/game/campaign-1');
    const { result } = renderHook(() =>
      useVoiceProcessing({ ...defaultProps, sessionId: 'session-cast' }),
    );
    await act(async () => {
      await result.current.speakAISegments(cast as any);
    });

    expect(getVoiceCastNpcs('campaign-1')).toEqual([
      { npcId: 'npc-1', name: 'Mara', voiceId: 'fena' },
    ]);
    expect(getVoiceCastNpcs('campaign-2')).toEqual([]);
  });

  it('does not play a stale cast after Stop and a newer request', async () => {
    const segments = [{ type: 'dm' as const, text: 'First' }];
    let finishFirst!: (value: typeof segments) => void;
    vi.mocked(VoiceDirector.castAISegments).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFirst = resolve;
        }),
    );
    vi.mocked(VoiceDirector.validateAISegments).mockImplementation((segments) => segments as any);
    vi.mocked(VoiceDirector.processAISegments).mockReturnValue([
      { type: 'dm', text: 'Second', voiceId: 'narrator' } as any,
    ]);
    vi.mocked(VoiceDirector.generateAudio).mockImplementation(async (segment) => ({
      ...segment,
      audioUrl: 'mock:second',
    }));
    const { result } = renderHook(() =>
      useVoiceProcessing({ ...defaultProps, sessionId: 'session' }),
    );
    let first!: Promise<void>;
    await act(async () => {
      first = result.current.speakAISegments(segments);
    });
    result.current.abortController.current?.abort();
    await act(async () => {
      await result.current.speakAISegments([{ type: 'dm', text: 'Second' }]);
    });
    await act(async () => {
      finishFirst(segments);
      await first;
    });
    expect(VoiceDirector.processAISegments).toHaveBeenCalledTimes(1);
    expect(VoiceDirector.generateAudio).toHaveBeenCalledTimes(1);
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('should pass each segment voice ID through generation and playback', async () => {
    const aiSegments = [
      { type: 'dm', text: 'The road is clear.' },
      { type: 'character', text: 'Halt.', character: 'Sergeant Vance' },
    ];
    const voiceSegments = [
      { type: 'dm', character: 'DM', text: 'The road is clear.', voiceId: 'narrator-id' },
      {
        type: 'character',
        character: 'Sergeant Vance',
        text: 'Halt.',
        voiceId: 'guard-id',
      },
    ];

    (VoiceDirector.validateAISegments as any).mockReturnValue(aiSegments);
    (VoiceDirector.processAISegments as any).mockReturnValue(voiceSegments);
    (VoiceDirector.generateAudio as any).mockImplementation(async (segment: any) => ({
      ...segment,
      audioUrl: `http://test.com/${segment.voiceId}.mp3`,
    }));

    const { result } = renderHook(() => useVoiceProcessing(defaultProps));

    await act(async () => {
      await result.current.speakAISegments(aiSegments as any);
    });

    expect(VoiceDirector.generateAudio).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ voiceId: 'narrator-id' }),
      expect.any(AbortSignal),
      undefined, // no session outside a game session
    );
    expect(VoiceDirector.generateAudio).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ voiceId: 'guard-id' }),
      expect.any(AbortSignal),
      undefined, // no session outside a game session
    );
    expect(mockPlayAudioSegment).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ voiceId: 'narrator-id' }),
      0,
    );
    expect(mockPlayAudioSegment).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ voiceId: 'guard-id' }),
      1,
    );
  });

  it('should fallback to plain text if segments are not available', async () => {
    const text = 'Fallback text';
    const voiceSegments = [{ character: 'DM', text, voice_category: 'dm' }];

    (VoiceDirector.validateAISegments as any).mockReturnValue([{ type: 'dm', text }]);
    (VoiceDirector.processAISegments as any).mockReturnValue(voiceSegments);
    (VoiceDirector.generateAudio as any).mockResolvedValue({
      ...voiceSegments[0],
      audioUrl: 'http://test.com/audio.mp3',
    });

    const { result } = renderHook(() => useVoiceProcessing(defaultProps));

    await act(async () => {
      await result.current.speakPlainText(text);
    });

    expect(VoiceDirector.processPlainText).not.toHaveBeenCalled();
    expect(VoiceDirector.processAISegments).toHaveBeenCalled();
    expect(mockPlayAudioSegment).toHaveBeenCalled();
  });

  it('should not invent speakers when falling back to plain text', async () => {
    const text = 'You press the latch. "Wait," says an unknown npc.';
    const voiceSegments = [{ character: 'DM', text, voiceId: 'narrator-id' }];

    (VoiceDirector.validateAISegments as any).mockReturnValue([
      { type: 'dm', text, character: undefined, voice_category: undefined },
    ]);
    (VoiceDirector.processAISegments as any).mockReturnValue(voiceSegments);
    (VoiceDirector.generateAudio as any).mockResolvedValue({
      ...voiceSegments[0],
      audioUrl: 'http://test.com/audio.mp3',
    });

    const { result } = renderHook(() => useVoiceProcessing(defaultProps));

    await act(async () => {
      await result.current.speakPlainText(text);
    });

    expect(VoiceDirector.processPlainText).not.toHaveBeenCalled();
    expect(VoiceDirector.validateAISegments).toHaveBeenCalledWith([
      {
        type: 'dm',
        text,
        character: undefined,
        voice_category: undefined,
      },
    ]);
  });

  it('should handle errors during processing and continue with next segment', async () => {
    const aiSegments = [
      { type: 'dm', text: 'Fail' },
      { type: 'dm', text: 'Success' },
    ];
    const voiceSegments = [
      { character: 'DM', text: 'Fail' },
      { character: 'DM', text: 'Success' },
    ];

    (VoiceDirector.validateAISegments as any).mockReturnValue(aiSegments);
    (VoiceDirector.processAISegments as any).mockReturnValue(voiceSegments);

    (VoiceDirector.generateAudio as any)
      .mockRejectedValueOnce(new Error('Generation Error'))
      .mockResolvedValueOnce({ ...voiceSegments[1], audioUrl: 'http://test.com/2.mp3' });

    const { result } = renderHook(() => useVoiceProcessing(defaultProps));

    await act(async () => {
      await result.current.speakAISegments(aiSegments as any);
    });

    expect(mockPlayAudioSegment).toHaveBeenCalledTimes(1);
    expect(mockPlayAudioSegment).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Success' }),
      1,
    );
  });

  it('should handle no valid voice segments', async () => {
    (VoiceDirector.validateAISegments as any).mockReturnValue([{ type: 'dm', text: 'test' }]);
    (VoiceDirector.processAISegments as any).mockReturnValue([]);

    const { result } = renderHook(() => useVoiceProcessing(defaultProps));

    await act(async () => {
      await result.current.speakAISegments([{ type: 'dm', text: 'test' }] as any);
    });

    // #1941: the line under the message says it, in words for the player.
    const updates = mockSetState.mock.calls.map(([update]) =>
      typeof update === 'function' ? update({ segments: [] }) : update,
    );
    expect(updates.at(-1)).toMatchObject({
      isProcessing: false,
      error: 'There is nothing to read aloud in this message.',
    });
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('should resume playback from current position', async () => {
    const segments = [
      { character: 'DM', text: '1', audioUrl: 'http://test.com/1.mp3' },
      { character: 'DM', text: '2' },
    ];
    const propsWithSegments = {
      ...defaultProps,
      state: {
        ...defaultProps.state,
        segments,
        currentSegmentIndex: 1,
      } as any,
    };

    mockBaseResumePlayback.mockResolvedValue(false);
    (VoiceDirector.generateAudio as any).mockResolvedValue({
      ...segments[1],
      audioUrl: 'http://test.com/2.mp3',
    });

    const { result } = renderHook(() => useVoiceProcessing(propsWithSegments));

    await act(async () => {
      await result.current.resumePlayback();
    });

    expect(mockPlayAudioSegment).toHaveBeenCalledWith(expect.objectContaining({ text: '2' }), 1);
  });

  it('should not resume if already handled by baseResumePlayback', async () => {
    mockBaseResumePlayback.mockResolvedValue(true);
    const { result } = renderHook(() => useVoiceProcessing(defaultProps));

    await act(async () => {
      await result.current.resumePlayback();
    });

    expect(mockSetState).not.toHaveBeenCalled();
  });

  it('should not resume if no segments or invalid index', async () => {
    const propsNoSegments = {
      ...defaultProps,
      state: { ...defaultProps.state, segments: [], currentSegmentIndex: -1 } as any,
    };
    mockBaseResumePlayback.mockResolvedValue(false);
    const { result } = renderHook(() => useVoiceProcessing(propsNoSegments));

    await act(async () => {
      await result.current.resumePlayback();
    });

    expect(mockSetState).not.toHaveBeenCalled();
  });

  it('does not generate audio for an empty segment list', async () => {
    const { result } = renderHook(() => useVoiceProcessing(defaultProps));
    await act(async () => result.current.speakAISegments([]));
    expect(VoiceDirector.generateAudio).not.toHaveBeenCalled();
  });

  it('should handle audio generation returning error in segment', async () => {
    const aiSegments = [{ type: 'dm', text: 'Error' }];
    const voiceSegments = [{ character: 'DM', text: 'Error' }];

    (VoiceDirector.validateAISegments as any).mockReturnValue(aiSegments);
    (VoiceDirector.processAISegments as any).mockReturnValue(voiceSegments);
    (VoiceDirector.generateAudio as any).mockResolvedValue({
      ...voiceSegments[0],
      error: 'Generation failed',
    });

    const { result } = renderHook(() => useVoiceProcessing(defaultProps));

    await act(async () => {
      await result.current.speakAISegments(aiSegments as any);
    });

    expect(mockPlayAudioSegment).not.toHaveBeenCalled();
  });

  it('sets an error when every segment fails to generate, so the message can offer Retry', async () => {
    const aiSegments = [{ type: 'dm', text: 'Broken' }];
    (VoiceDirector.validateAISegments as any).mockReturnValue(aiSegments);
    (VoiceDirector.processAISegments as any).mockReturnValue([{ character: 'DM', text: 'Broken' }]);
    (VoiceDirector.generateAudio as any).mockResolvedValue({
      character: 'DM',
      text: 'Broken',
      error: 'Generation failed',
    });

    const { result } = renderHook(() => useVoiceProcessing(defaultProps));

    await act(async () => {
      await result.current.speakAISegments(aiSegments as any);
    });

    const updates = mockSetState.mock.calls.map(([update]) =>
      typeof update === 'function' ? update({ segments: [] }) : update,
    );
    expect(updates.some((u) => u.error === 'Voice unavailable for this message')).toBe(true);
  });

  it('starts a new request even when the closure still reports a run in progress (Listen on another message)', async () => {
    const aiSegments = [{ type: 'dm', text: 'Second Request' }];
    (VoiceDirector.validateAISegments as any).mockImplementation((segs: any) => segs);
    (VoiceDirector.processAISegments as any).mockImplementation((segs: any) =>
      segs.map((s: any) => ({ character: 'DM', text: s.text })),
    );
    (VoiceDirector.generateAudio as any).mockImplementation(async (segment: any) => ({
      ...segment,
      audioUrl: `http://test.com/${segment.text}.mp3`,
    }));

    const { result } = renderHook(() =>
      useVoiceProcessing({ ...defaultProps, state: { ...defaultProps.state, isProcessing: true } }),
    );

    await act(async () => {
      await result.current.speakAISegments(aiSegments as any);
    });

    expect(VoiceDirector.generateAudio).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Second Request' }),
      expect.any(AbortSignal),
      undefined,
    );
  });

  it('a replaced run writes nothing: the newer message keeps its own state', async () => {
    let releaseA!: () => void;
    const aGate = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    (VoiceDirector.validateAISegments as any).mockImplementation((segs: any) => segs);
    (VoiceDirector.processAISegments as any).mockImplementation((segs: any) =>
      segs.map((s: any) => ({ character: 'DM', text: s.text })),
    );
    (VoiceDirector.generateAudio as any).mockImplementation(async (segment: any) => {
      if (segment.text === 'A') {
        await aGate;
        return { ...segment, error: 'Generation failed' };
      }
      return { ...segment, audioUrl: `http://test.com/${segment.text}.mp3` };
    });
    // Apply each state update to one local state, as React would.
    let local: any = {
      segments: [],
      currentSegmentIndex: -1,
      isPlaying: false,
      isPaused: false,
      isProcessing: false,
      isStalled: false,
    };
    mockSetState.mockImplementation((update: any) => {
      local = typeof update === 'function' ? update(local) : update;
    });

    const { result } = renderHook(() => useVoiceProcessing(defaultProps));

    let runA!: Promise<void>;
    act(() => {
      runA = result.current.speakAISegments([{ type: 'dm', text: 'A' }] as any);
    });
    await act(async () => {
      await result.current.speakAISegments([{ type: 'dm', text: 'B' }] as any);
    });
    const afterB = { ...local };

    releaseA();
    await act(async () => {
      await runA;
    });

    expect(local).toEqual(afterB);
    expect(local.error).toBeUndefined();
  });

  it('a plain-text click starts even when the closure still reports a run in progress', async () => {
    (VoiceDirector.validateAISegments as any).mockImplementation((segs: any) => segs);
    (VoiceDirector.processAISegments as any).mockImplementation((segs: any) =>
      segs.map((s: any) => ({ character: 'DM', text: s.text })),
    );
    (VoiceDirector.generateAudio as any).mockImplementation(async (segment: any) => ({
      ...segment,
      audioUrl: `http://test.com/${segment.text}.mp3`,
    }));

    const { result } = renderHook(() =>
      useVoiceProcessing({ ...defaultProps, state: { ...defaultProps.state, isProcessing: true } }),
    );

    await act(async () => {
      await result.current.speakPlainText('The door creaks open.');
    });

    expect(VoiceDirector.generateAudio).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'The door creaks open.' }),
      expect.any(AbortSignal),
      undefined,
    );
  });

  it('one Listen click makes exactly one TTS request per segment', async () => {
    (VoiceDirector.validateAISegments as any).mockImplementation((segs: any) => segs);
    (VoiceDirector.processAISegments as any).mockImplementation((segs: any) =>
      segs.map((s: any) => ({ character: 'DM', text: s.text })),
    );
    (VoiceDirector.generateAudio as any).mockImplementation(async (segment: any) => ({
      ...segment,
      audioUrl: `http://test.com/${segment.text}.mp3`,
    }));

    const { result } = renderHook(() => useVoiceProcessing(defaultProps));

    await act(async () => {
      await result.current.speakAISegments([
        { type: 'dm', text: 'One request for the first segment.' },
        { type: 'dm', text: 'One request for the second segment.' },
      ] as any);
    });

    expect(VoiceDirector.generateAudio).toHaveBeenCalledTimes(2);
  });

  it('a plain-text click aborts the run in progress, and that run writes no state', async () => {
    let releaseA!: () => void;
    const aGate = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const signals: Record<string, AbortSignal> = {};
    (VoiceDirector.validateAISegments as any).mockImplementation((segs: any) => segs);
    (VoiceDirector.processAISegments as any).mockImplementation((segs: any) =>
      segs.map((s: any) => ({ character: 'DM', text: s.text })),
    );
    (VoiceDirector.generateAudio as any).mockImplementation(
      async (segment: any, signal: AbortSignal) => {
        signals[segment.text] = signal;
        if (segment.text === 'A') {
          await aGate;
          return { ...segment, error: 'Generation failed' };
        }
        return { ...segment, audioUrl: `http://test.com/${segment.text}.mp3` };
      },
    );
    let local: any = {
      segments: [],
      currentSegmentIndex: -1,
      isPlaying: false,
      isPaused: false,
      isProcessing: false,
      isStalled: false,
    };
    mockSetState.mockImplementation((update: any) => {
      local = typeof update === 'function' ? update(local) : update;
    });

    const { result } = renderHook(() => useVoiceProcessing(defaultProps));

    let runA!: Promise<void>;
    act(() => {
      runA = result.current.speakAISegments([{ type: 'dm', text: 'A' }] as any);
    });
    await act(async () => {
      await result.current.speakPlainText('B');
    });
    expect(signals['A'].aborted).toBe(true);
    const afterB = { ...local };

    releaseA();
    await act(async () => {
      await runA;
    });

    expect(local).toEqual(afterB);
    expect(local.error).toBeUndefined();
  });

  it('a stopped clip that finishes alone marks nothing as failed', async () => {
    let releaseA!: () => void;
    const aGate = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    (VoiceDirector.validateAISegments as any).mockImplementation((segs: any) => segs);
    (VoiceDirector.processAISegments as any).mockImplementation((segs: any) =>
      segs.map((s: any) => ({ character: 'DM', text: s.text })),
    );
    (VoiceDirector.generateAudio as any).mockImplementation(async (segment: any) => {
      await aGate;
      return { ...segment, error: 'Generation failed' };
    });
    let local: any = {
      segments: [],
      currentSegmentIndex: -1,
      isPlaying: false,
      isPaused: false,
      isProcessing: false,
      isStalled: false,
    };
    mockSetState.mockImplementation((update: any) => {
      local = typeof update === 'function' ? update(local) : update;
    });

    const { result } = renderHook(() => useVoiceProcessing(defaultProps));

    let runA!: Promise<void>;
    act(() => {
      runA = result.current.speakAISegments([{ type: 'dm', text: 'A' }] as any);
    });
    act(() => {
      result.current.abortController.current?.abort();
    });

    releaseA();
    await act(async () => {
      await runA;
    });

    expect(local.error).toBeUndefined();
  });

  it('a stopped clip does not mark the next clip failed', async () => {
    let releaseA!: () => void;
    const aGate = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    (VoiceDirector.validateAISegments as any).mockImplementation((segs: any) => segs);
    (VoiceDirector.processAISegments as any).mockImplementation((segs: any) =>
      segs.map((s: any) => ({ character: 'DM', text: s.text })),
    );
    (VoiceDirector.generateAudio as any).mockImplementation(async (segment: any) => {
      if (segment.text === 'A') {
        await aGate;
        return { ...segment, error: 'Generation failed' };
      }
      return { ...segment, audioUrl: `http://test.com/${segment.text}.mp3` };
    });
    let local: any = {
      segments: [],
      currentSegmentIndex: -1,
      isPlaying: false,
      isPaused: false,
      isProcessing: false,
      isStalled: false,
    };
    mockSetState.mockImplementation((update: any) => {
      local = typeof update === 'function' ? update(local) : update;
    });

    const { result } = renderHook(() => useVoiceProcessing(defaultProps));

    let runA!: Promise<void>;
    act(() => {
      runA = result.current.speakAISegments([{ type: 'dm', text: 'A' }] as any);
    });
    act(() => {
      result.current.abortController.current?.abort();
    });
    await act(async () => {
      await result.current.speakAISegments([{ type: 'dm', text: 'B' }] as any);
    });

    releaseA();
    await act(async () => {
      await runA;
    });

    expect(local.error).toBeUndefined();
  });

  it('should abort previous processing when a new request comes in', async () => {
    const aiSegments1 = [{ type: 'dm', text: 'First Request' }];
    const aiSegments2 = [{ type: 'dm', text: 'Second Request' }];
    (VoiceDirector.validateAISegments as any).mockImplementation((segs: any) => segs);
    (VoiceDirector.processAISegments as any).mockImplementation((segs: any) =>
      segs.map((s: any) => ({ character: 'DM', text: s.text })),
    );

    // Slow generation for first request
    (VoiceDirector.generateAudio as any).mockImplementation(async (segment: any) => {
      if (segment.text === 'First Request') {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return { ...segment, audioUrl: `http://test.com/${segment.text}.mp3` };
    });

    const { result } = renderHook(() => useVoiceProcessing(defaultProps));

    let firstCall!: Promise<void>;
    act(() => {
      firstCall = result.current.speakAISegments(aiSegments1 as any);
    });

    // Short delay to ensure it starts
    await new Promise((resolve) => setTimeout(resolve, 20));

    await act(async () => {
      await result.current.speakAISegments(aiSegments2 as any);
    });

    await firstCall;

    // This checks that VoiceDirector.generateAudio was called for the second request
    expect(VoiceDirector.generateAudio).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Second Request' }),
      expect.any(AbortSignal),
      undefined, // no session outside a game session
    );
  });

  it('should not continue loop if aborted', async () => {
    const aiSegments1 = [
      { type: 'dm', text: '1.1' },
      { type: 'dm', text: '1.2' },
    ];
    const voiceSegments1 = [
      { character: 'DM', text: '1.1' },
      { character: 'DM', text: '1.2' },
    ];

    (VoiceDirector.validateAISegments as any).mockReturnValue(aiSegments1);
    (VoiceDirector.processAISegments as any).mockReturnValue(voiceSegments1);

    (VoiceDirector.generateAudio as any).mockImplementation(
      async (segment: any, signal?: AbortSignal) => {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => resolve({ ...segment, audioUrl: `http://test.com/${segment.text}.mp3` }),
            50,
          );
          signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      },
    );

    const { result } = renderHook(() => useVoiceProcessing(defaultProps));

    let firstCall!: Promise<void>;
    act(() => {
      firstCall = result.current.speakAISegments(aiSegments1 as any);
    });

    await new Promise((resolve) => setTimeout(resolve, 20));

    // Abort manually via the controller
    act(() => {
      result.current.abortController.current?.abort();
    });

    await firstCall;

    expect(VoiceDirector.generateAudio).toHaveBeenCalledWith(
      expect.objectContaining({ text: '1.1' }),
      expect.any(AbortSignal),
      undefined, // no session outside a game session
    );
    expect(result.current.abortController.current?.signal.aborted).toBe(true);
    expect(mockPlayAudioSegment).not.toHaveBeenCalledWith(
      expect.objectContaining({ text: '1.2' }),
      expect.anything(),
    );
  });

  it('preserves playback order and logs VOICE_SEGMENT_STALL when the next segment is late', async () => {
    const aiSegments = [
      { type: 'dm', text: 'one' },
      { type: 'character', text: 'two', character: 'Professor' },
      { type: 'dm', text: 'three' },
    ];
    const voiceSegments = [
      { character: 'DM', text: 'one', voiceId: 'narrator' },
      { character: 'Professor', text: 'two', voiceId: 'villain_male' },
      { character: 'DM', text: 'three', voiceId: 'narrator' },
    ];

    let resolveTwo: (value: unknown) => void = () => undefined;
    const twoReady = new Promise((resolve) => {
      resolveTwo = resolve;
    });

    (VoiceDirector.validateAISegments as any).mockReturnValue(aiSegments);
    (VoiceDirector.processAISegments as any).mockReturnValue(voiceSegments);
    (VoiceDirector.generateAudio as any).mockImplementation(async (segment: { text: string }) => {
      if (segment.text === 'two') {
        return twoReady;
      }
      return { ...segment, audioUrl: `http://test.com/${segment.text}.mp3` };
    });

    const playOrder: string[] = [];
    mockPlayAudioSegment.mockImplementation(async (segment: { text: string }) => {
      playOrder.push(segment.text);
    });

    const { result } = renderHook(() => useVoiceProcessing(defaultProps));

    let finished: Promise<void> = Promise.resolve();
    await act(async () => {
      finished = result.current.speakAISegments(aiSegments as any);
    });

    await vi.waitFor(() => {
      expect(playOrder).toEqual(['one']);
    });

    await act(async () => {
      resolveTwo({ ...voiceSegments[1], audioUrl: 'http://test.com/two.mp3' });
      await finished;
    });

    expect(playOrder).toEqual(['one', 'two', 'three']);
    expect(logger.info).toHaveBeenCalledWith(
      'VOICE_SEGMENT_STALL',
      expect.objectContaining({ index: 1, waitMs: expect.any(Number) }),
    );
    expect(logger.info).toHaveBeenCalledWith(
      'VOICE_SEGMENT_TIMING',
      expect.objectContaining({
        index: 0,
        voice: expect.anything(),
        requestMs: expect.any(Number),
        readyMs: expect.any(Number),
        gapMs: expect.any(Number),
      }),
    );
  });

  it('replays cached segments without fetching again', async () => {
    const aiSegments = [
      { type: 'dm', text: 'alpha' },
      { type: 'character', text: 'beta', character: 'Professor' },
      { type: 'dm', text: 'gamma' },
    ];
    const voiceSegments = [
      { character: 'DM', text: 'alpha', voiceId: 'narrator' },
      { character: 'Professor', text: 'beta', voiceId: 'villain_male' },
      { character: 'DM', text: 'gamma', voiceId: 'narrator' },
    ];

    (VoiceDirector.validateAISegments as any).mockReturnValue(aiSegments);
    (VoiceDirector.processAISegments as any).mockReturnValue(voiceSegments);
    (VoiceDirector.generateAudio as any).mockImplementation(async (segment: { text: string }) => ({
      ...segment,
      audioUrl: `http://test.com/${segment.text}.mp3`,
    }));
    mockPlayAudioSegment.mockResolvedValue(undefined);

    const { result } = renderHook(() => useVoiceProcessing(defaultProps));

    await act(async () => {
      await result.current.speakAISegments(aiSegments as any);
    });
    expect(VoiceDirector.generateAudio).toHaveBeenCalledTimes(3);

    defaultProps.state.isProcessing = false;
    await act(async () => {
      await result.current.speakAISegments(aiSegments as any);
    });
    expect(VoiceDirector.generateAudio).toHaveBeenCalledTimes(3);
  });

  it('evicts the oldest cached segment once the cache exceeds the LRU bound', async () => {
    (VoiceDirector.validateAISegments as any).mockImplementation((segs: any) => segs);
    (VoiceDirector.processAISegments as any).mockImplementation((segs: any) =>
      segs.map((s: any) => ({ character: 'DM', text: s.text, voiceId: 'narrator' })),
    );
    (VoiceDirector.generateAudio as any).mockImplementation(async (segment: { text: string }) => ({
      ...segment,
      audioUrl: `http://test.com/${segment.text}.mp3`,
    }));
    mockPlayAudioSegment.mockResolvedValue(undefined);

    const { result } = renderHook(() => useVoiceProcessing(defaultProps));

    for (let i = 0; i < SEGMENT_AUDIO_CACHE_MAX + 1; i++) {
      defaultProps.state.isProcessing = false;
      await act(async () => {
        await result.current.speakAISegments([{ type: 'dm', text: `cap-${i}` }] as any);
      });
    }

    expect(getVoiceSegmentAudioCacheSize()).toBe(SEGMENT_AUDIO_CACHE_MAX);

    const generateCallsAfterFill = (VoiceDirector.generateAudio as any).mock.calls.length;
    defaultProps.state.isProcessing = false;
    await act(async () => {
      await result.current.speakAISegments([{ type: 'dm', text: 'cap-0' }] as any);
    });
    expect(VoiceDirector.generateAudio).toHaveBeenCalledTimes(generateCallsAfterFill + 1);
  });

  it('passes the abort signal into generateAudio so unmount can cancel in-flight fetches', async () => {
    const aiSegments = [{ type: 'dm', text: 'hold' }];
    const voiceSegments = [{ character: 'DM', text: 'hold', voiceId: 'narrator' }];
    let seenSignal: AbortSignal | undefined;

    (VoiceDirector.validateAISegments as any).mockReturnValue(aiSegments);
    (VoiceDirector.processAISegments as any).mockReturnValue(voiceSegments);
    (VoiceDirector.generateAudio as any).mockImplementation(
      async (segment: { text: string }, signal?: AbortSignal) => {
        seenSignal = signal;
        await new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => resolve({ ...segment, audioUrl: 'http://test.com/hold.mp3' }),
            80,
          );
          signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      },
    );

    const { result, unmount } = renderHook(() => useVoiceProcessing(defaultProps));

    act(() => {
      void result.current.speakAISegments(aiSegments as any);
    });

    await vi.waitFor(() => {
      expect(seenSignal).toBeInstanceOf(AbortSignal);
    });

    unmount();
    expect(seenSignal?.aborted).toBe(true);
  });

  it('does not return cached audio when a different text collides on the hash', async () => {
    // Java String.hashCode / (h<<5)-h collisions: "Aa" and "BB".
    const first = 'Aa';
    const colliding = 'BB';
    expect(first).not.toBe(colliding);
    expect(hashSegmentText(first)).toBe(hashSegmentText(colliding));

    (VoiceDirector.validateAISegments as any).mockImplementation((segs: any) => segs);
    (VoiceDirector.processAISegments as any).mockImplementation((segs: any) =>
      segs.map((s: any) => ({ character: 'DM', text: s.text, voiceId: 'narrator' })),
    );
    (VoiceDirector.generateAudio as any).mockImplementation(async (segment: { text: string }) => ({
      ...segment,
      audioUrl: `http://test.com/${segment.text}.mp3`,
    }));
    mockPlayAudioSegment.mockResolvedValue(undefined);

    const { result } = renderHook(() => useVoiceProcessing(defaultProps));

    await act(async () => {
      await result.current.speakAISegments([{ type: 'dm', text: first }] as any);
    });
    expect(mockPlayAudioSegment).toHaveBeenCalledWith(
      expect.objectContaining({ text: first, audioUrl: 'http://test.com/Aa.mp3' }),
      0,
    );

    defaultProps.state.isProcessing = false;
    mockPlayAudioSegment.mockClear();
    await act(async () => {
      await result.current.speakAISegments([{ type: 'dm', text: colliding }] as any);
    });

    expect(VoiceDirector.generateAudio).toHaveBeenCalledTimes(2);
    expect(mockPlayAudioSegment).toHaveBeenCalledWith(
      expect.objectContaining({ text: colliding, audioUrl: 'http://test.com/BB.mp3' }),
      0,
    );
    expect(mockPlayAudioSegment).not.toHaveBeenCalledWith(
      expect.objectContaining({ audioUrl: 'http://test.com/Aa.mp3' }),
      expect.anything(),
    );
  });
});
