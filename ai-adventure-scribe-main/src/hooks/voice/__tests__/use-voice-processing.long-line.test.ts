import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { buildVoiceRequestBodies, splitVoiceText } from '../../../../shared/voice-request';
import {
  clearVoiceSegmentAudioCache,
  resetStandardFallbackAnnouncementForTests,
  useVoiceProcessing,
} from '../use-voice-processing';

import type { VoiceSegment } from '@/services/voice-routing';

import { fetchWithAuth } from '@/infrastructure/api/rest-client';
import { VoiceAudioService } from '@/services/voice/voice-audio-service';
import {
  dismissAiVoiceNotice,
  getVoiceModeStatus,
  reloadVoiceModeStatus,
  setNarrationAccountPlan,
} from '@/services/voice/voice-mode-store';
import { ELEVENLABS_MODEL } from '@/services/voice-routing';

// Real here: the hook, VoiceDirector, VoiceAudioService and the premium provider. Only the
// network and the in-browser model are stand-ins.
vi.mock('@/infrastructure/api/rest-client', () => ({
  fetchWithAuth: vi.fn(),
  isNetworkError: vi.fn(() => false),
}));
vi.mock('@/services/voice/kokoro-provider', () => ({
  resolveStandardEngine: vi.fn(async () => 'kokoro'),
  KokoroProvider: {
    id: 'kokoro',
    resolveVoiceId: () => 'standard-narrator',
    generateAudio: vi.fn(async () => ({ audioBlob: new Blob(['wav']), audioUrl: 'blob:standard' })),
  },
}));

// Three requests long.
const RECAP = Array.from(
  { length: 200 },
  (_, i) => `Sentence ${i} of the recap tells of the old road and the lantern.`,
).join(' ');
const PARTS = splitVoiceText(RECAP);

const sentTexts = (): string[] =>
  vi
    .mocked(fetchWithAuth)
    .mock.calls.map(([, init]) => (JSON.parse(String(init?.body)) as { text: string }).text);

type State = Parameters<typeof useVoiceProcessing>[0]['state'];

async function listen(
  text: string,
  during?: (stop: () => void) => Promise<void>,
): Promise<{ played: VoiceSegment[]; toast: ReturnType<typeof vi.fn>; states: State[] }> {
  const played: VoiceSegment[] = [];
  const states: State[] = [{ segments: [] } as unknown as State];
  const toast = vi.fn();
  const { result } = renderHook(() =>
    useVoiceProcessing({
      state: {
        isProcessing: false,
        isPlaying: false,
        isPaused: false,
        isStalled: false,
        segments: [],
        currentSegmentIndex: -1,
      } as never,
      setState: (update) => {
        const last = states[states.length - 1]!;
        states.push(typeof update === 'function' ? update(last) : update);
      },
      toast,
      playAudioSegment: async (segment) => {
        played.push(segment);
      },
      initializeAudioContext: () => null,
      stopPlayback: vi.fn(),
      baseResumePlayback: async () => false,
      currentAudio: { current: null },
    }),
  );
  await act(async () => {
    const spoken = result.current.speakPlainText(text);
    await during?.(() => result.current.abortController.current?.abort());
    await spoken;
  });
  return { played, toast, states };
}

describe('a long line on the premium voice (#1941)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    reloadVoiceModeStatus();
    setNarrationAccountPlan('pro');
    dismissAiVoiceNotice();
    clearVoiceSegmentAudioCache();
    VoiceAudioService.clearAudioCache();
    resetStandardFallbackAnnouncementForTests();
    URL.createObjectURL = vi.fn(() => 'blob:premium');
    // jsdom has none, and a run releases the addresses of its clips (#1941).
    URL.revokeObjectURL = vi.fn();
    vi.mocked(fetchWithAuth).mockImplementation(async () => new Response(new Uint8Array([1, 2])));
  });

  it('plays the paid first part, then the standard voice, when a later part fails', async () => {
    expect(PARTS).toHaveLength(3);
    vi.mocked(fetchWithAuth).mockImplementation(async (_path, init) => {
      const { text } = JSON.parse(String(init?.body)) as { text: string };
      return text === PARTS[0]
        ? new Response(new Uint8Array([1, 2]))
        : new Response('{}', { status: 502 });
    });

    const { played, toast } = await listen(RECAP);

    expect(played.map((clip) => clip.audioUrl)).toEqual([
      'blob:premium',
      'blob:standard',
      'blob:standard',
    ]);
    // Every word once, in order.
    expect(played.map((clip) => clip.text).join('')).toBe(RECAP);
    // The notice rule of today: one toast, and the fallback mark on the standard clips only.
    expect(toast).toHaveBeenCalledTimes(1);
    expect(played.map((clip) => Boolean(clip.premiumFallback))).toEqual([false, true, true]);
  });

  it('asks for no more premium parts when the first part fails', async () => {
    vi.mocked(fetchWithAuth).mockImplementation(async () => new Response('{}', { status: 502 }));

    const { played } = await listen(RECAP);

    expect(played.map((clip) => clip.audioUrl)).toEqual(Array(3).fill('blob:standard'));
    expect(played.map((clip) => clip.text).join('')).toBe(RECAP);
    expect(sentTexts()).toEqual([PARTS[0]]);
  });

  it.each([
    { lost: 0, heard: [] },
    { lost: 1, heard: ['blob:premium'] },
  ])(
    'ends the line at part $lost when it is lost and there is no standard voice',
    async ({ lost, heard }) => {
      // The AI-voice notice is not accepted and this browser has no voice of its own.
      window.localStorage.clear();
      reloadVoiceModeStatus();
      vi.mocked(fetchWithAuth).mockImplementation(async (_path, init) => {
        const { text } = JSON.parse(String(init?.body)) as { text: string };
        return text === PARTS[lost]
          ? new Response('{}', { status: 502 })
          : new Response(new Uint8Array([1, 2]));
      });

      const { played, states } = await listen(RECAP);

      expect(played.map((clip) => clip.audioUrl)).toEqual(heard);
      expect(sentTexts()).toEqual(PARTS.slice(0, lost + 1));
      expect(getVoiceModeStatus().standardConsentPending).toBe(true);
      // The notice is the message; the line does not also show an error.
      expect(states.some((state) => state.error)).toBe(false);
    },
  );

  it('asks for the first part alone, and for nothing more when the player stops', async () => {
    let answer: (response: Response) => void = () => {};
    vi.mocked(fetchWithAuth).mockImplementation(() => new Promise((resolve) => (answer = resolve)));

    const { played } = await listen(RECAP, async (stop) => {
      await vi.waitFor(() => expect(sentTexts()).toHaveLength(1));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(sentTexts()).toEqual([PARTS[0]]);
      stop();
      answer(new Response(new Uint8Array([1, 2])));
    });

    expect(sentTexts()).toEqual([PARTS[0]]);
    expect(played).toEqual([]);
  });

  it('sends the same request bodies as before', async () => {
    const { played } = await listen(RECAP);

    expect(played.every((clip) => clip.provider === 'elevenlabs')).toBe(true);
    const sent = vi
      .mocked(fetchWithAuth)
      .mock.calls.map(([, init]) => JSON.parse(String(init?.body)) as unknown);
    expect(sent).toEqual(
      JSON.parse(
        JSON.stringify(
          buildVoiceRequestBodies(RECAP, {
            model_id: ELEVENLABS_MODEL,
            voice_settings: played[0]!.voiceSettings,
          }),
        ),
      ),
    );
  });

  it('leaves a short line, and a standard-voice line, whole', async () => {
    expect((await listen('The lantern flickers.')).played).toHaveLength(1);

    setNarrationAccountPlan('free');
    const { played } = await listen(RECAP);
    expect(played).toHaveLength(1);
    expect(played[0]!.audioUrl).toBe('blob:standard');
  });
});
