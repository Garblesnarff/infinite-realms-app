/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KokoroProvider, resolveStandardEngine } from '../kokoro-provider';
import { VoiceAudioService } from '../voice-audio-service';
import {
  PREMIUM_RETRY_AFTER_FAILURE_MS,
  dismissAiVoiceNotice,
  getVoiceModeStatus,
  reloadVoiceModeStatus,
  setNarrationAccountPlan,
} from '../voice-mode-store';

import type { VoiceSegment } from '@/services/voice-routing';

vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/services/auth/TokenService', () => ({
  getAuthHeaders: vi.fn(() => ({ Authorization: 'Bearer <redacted>' })),
}));

// No worker, no model download: the Kokoro side is a stub.
vi.mock('../kokoro-provider', () => ({
  resolveStandardEngine: vi.fn(async () => 'kokoro'),
  prepareStandardVoice: vi.fn(),
  KokoroProvider: {
    id: 'kokoro',
    resolveVoiceId: vi.fn((voice: { category: string }) => `kokoro-${voice.category}`),
    generateAudio: vi.fn(async () => {
      const audioBlob = new Blob(['wav'], { type: 'audio/wav' });
      return { audioBlob, audioUrl: 'blob:kokoro' };
    }),
  },
}));

global.URL.createObjectURL = vi.fn(() => 'blob:premium');

const segment: VoiceSegment = {
  id: 's1',
  type: 'character',
  text: 'Give me the gold!',
  character: 'Snik',
  voiceId: 'dfZGXKiIzjizWtJ0NgPy',
  voiceName: 'Michael Mouse',
  voiceCategory: 'goblin',
  voiceSettings: { stability: 0.3, similarity_boost: 0.6 },
};

function premiumResponds(status: number, statusText = ''): void {
  (global.fetch as any).mockResolvedValue(
    status === 200
      ? { ok: true, status, arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)) }
      : { ok: false, status, statusText },
  );
}

describe('VoiceAudioService premium failure fallback (#1348, #1923)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    setNarrationAccountPlan('pro');
    reloadVoiceModeStatus();
    VoiceAudioService.clearAudioCache();
    dismissAiVoiceNotice(); // the player accepted the AI-voice notice earlier
    global.fetch = vi.fn() as unknown as typeof fetch;
    vi.mocked(resolveStandardEngine).mockResolvedValue('kokoro');
  });

  afterEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('keeps a proxy code on the Standard clip', async () => {
    (global.fetch as any).mockResolvedValue({
      ok: false,
      status: 502,
      statusText: 'Bad Gateway',
      json: async () => ({ error: 'Voice request failed', code: 'voice_not_found' }),
    });

    const result = await VoiceAudioService.generateAudio(segment);

    expect(result.provider).toBe('kokoro');
    expect(result.premiumFailureCode).toBe('voice_not_found');
  });

  it.each([
    {
      label: 'provider_rejected',
      status: 502,
      statusText: 'Bad Gateway',
      body: { error: 'Voice request failed', code: 'provider_rejected' },
      premiumFailureCode: 'provider_rejected' as const,
      fallbackReason: null,
    },
    {
      label: 'provider_unavailable',
      status: 503,
      statusText: 'Service Unavailable',
      body: { error: 'Voice request failed', code: 'provider_unavailable' },
      premiumFailureCode: 'provider_unavailable' as const,
      fallbackReason: 'unavailable' as const,
    },
    {
      label: 'an unknown code',
      status: 502,
      statusText: 'Bad Gateway',
      body: { error: 'Voice request failed', code: 'nope' },
      premiumFailureCode: undefined,
      fallbackReason: null,
    },
    {
      label: 'no code',
      status: 502,
      statusText: 'Bad Gateway',
      body: { error: 'Voice request failed' },
      premiumFailureCode: undefined,
      fallbackReason: null,
    },
  ])(
    'copies $label onto the Standard clip only when #1927 names a known code',
    async ({ status, statusText, body, premiumFailureCode, fallbackReason }) => {
      window.sessionStorage.clear();
      reloadVoiceModeStatus();
      VoiceAudioService.clearAudioCache();
      dismissAiVoiceNotice();
      (global.fetch as any).mockResolvedValue({
        ok: false,
        status,
        statusText,
        json: async () => body,
      });

      const result = await VoiceAudioService.generateAudio({
        ...segment,
        text: `Proxy ${status} ${'code' in body ? body.code : 'none'}`,
      });

      expect(result.provider).toBe('kokoro');
      expect(result.premiumFailureCode).toBe(premiumFailureCode);
      expect(getVoiceModeStatus().fallbackReason).toBe(fallbackReason);
    },
  );

  it('falls back to Standard for this segment only on premium 502, without switching the session', async () => {
    premiumResponds(502, 'Bad Gateway');

    const first = await VoiceAudioService.generateAudio(segment);

    expect(first.provider).toBe('kokoro');
    expect(first.error).toBeUndefined();
    expect(first.audioUrl).toBe('blob:kokoro');
    // No session toggle: the setting and the fallback flag are untouched.
    expect(getVoiceModeStatus().fallbackReason).toBeNull();
    expect(window.sessionStorage.getItem('progressive-voice-premium-fallback')).toBeNull();

    // #1923: the next line does not ask premium again inside the retry window. It plays on
    // Standard with no premium call. (#1348 retried premium on every line.)
    premiumResponds(200);
    const second = await VoiceAudioService.generateAudio({ ...segment, text: 'And the silver.' });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(second.provider).toBe('kokoro');
  });

  it('tries premium again once the retry window has passed', async () => {
    vi.useFakeTimers();
    try {
      premiumResponds(500, 'Server Error');
      expect((await VoiceAudioService.generateAudio(segment)).provider).toBe('kokoro');

      premiumResponds(200);
      await vi.advanceTimersByTimeAsync(PREMIUM_RETRY_AFTER_FAILURE_MS - 1);
      const early = await VoiceAudioService.generateAudio({ ...segment, text: 'Still early.' });
      expect(early.provider).toBe('kokoro');
      expect(global.fetch).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      const later = await VoiceAudioService.generateAudio({ ...segment, text: 'Window over.' });
      expect(later.provider).toBe('elevenlabs');
      expect(global.fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('falls back to Standard on a premium 4xx other than 429', async () => {
    for (const [status, text] of [
      [404, 'Not found segment.'],
      [401, 'Unauthorized segment.'],
    ] as const) {
      reloadVoiceModeStatus();
      premiumResponds(status, 'Client Error');
      const result = await VoiceAudioService.generateAudio({ ...segment, text });
      expect(result.provider).toBe('kokoro');
      expect(result.error).toBeUndefined();
      expect(getVoiceModeStatus().fallbackReason).toBeNull();
    }
  });

  it('falls back to Standard when the premium call times out, but not when the caller stops it', async () => {
    const timeout = new DOMException('The request was aborted.', 'AbortError');
    (global.fetch as any).mockRejectedValue(timeout);
    const timedOut = await VoiceAudioService.generateAudio(segment);
    expect(timedOut.provider).toBe('kokoro');
    expect(timedOut.error).toBeUndefined();

    reloadVoiceModeStatus();
    const controller = new AbortController();
    controller.abort();
    const stopped = await VoiceAudioService.generateAudio(
      { ...segment, text: 'Stopped by the player.' },
      controller.signal,
    );
    expect(stopped.provider).toBeUndefined();
    expect(stopped.error).toBeDefined();
  });

  it('falls back to Standard for this segment only on other premium 5xx', async () => {
    for (const [status, text] of [
      [500, 'First 5xx segment.'],
      [504, 'Second 5xx segment.'],
    ] as const) {
      premiumResponds(status, 'Server Error');
      const result = await VoiceAudioService.generateAudio({ ...segment, text });
      expect(result.provider).toBe('kokoro');
      expect(result.error).toBeUndefined();
      expect(getVoiceModeStatus().fallbackReason).toBeNull();
    }
  });

  it('falls back to Standard for this segment only on a premium network failure', async () => {
    // #1787: a keyless POST is not retried by the transport, so the premium
    // attempt fails fast after one call and the fallback fires immediately —
    // the transport no longer retries a failed fetch for 20 s before
    // surfacing it. Fake timers are kept so the failure path settles the
    // same way (the 30 s route timeout does not fire first).
    vi.useFakeTimers();
    try {
      (global.fetch as any).mockRejectedValue(new TypeError('Failed to fetch'));
      const pending = VoiceAudioService.generateAudio(segment);
      await vi.advanceTimersByTimeAsync(25_000);
      const first = await pending;

      expect(first.provider).toBe('kokoro');
      expect(first.error).toBeUndefined();
      expect(getVoiceModeStatus().fallbackReason).toBeNull();
      // Exactly one premium attempt: the gate fails the keyless POST after
      // the first network error, so the fallback fires at once instead of
      // after the transport's retries.
      expect((global.fetch as any).mock.calls.length).toBe(1);
    } finally {
      vi.useRealTimers();
    }

    premiumResponds(200);
    const second = await VoiceAudioService.generateAudio({ ...segment, text: 'And the silver.' });
    expect(second.provider).toBe('kokoro');
  });

  it('does not loop back to premium when Standard also fails after a fallback', async () => {
    premiumResponds(502, 'Bad Gateway');
    vi.mocked(KokoroProvider.generateAudio).mockRejectedValueOnce(new Error('Kokoro boom'));

    const result = await VoiceAudioService.generateAudio(segment);

    expect(result.error).toBe('Kokoro boom');
    expect(result.audioUrl).toBeUndefined();
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(getVoiceModeStatus().fallbackReason).toBeNull();
  });
});
