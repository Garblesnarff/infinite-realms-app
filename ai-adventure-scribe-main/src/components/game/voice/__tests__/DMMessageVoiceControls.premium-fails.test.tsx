/**
 * #1923: when the premium voice fails, the line plays on the free in-browser voice.
 *
 * DMMessageVoiceControls, inside the real VoiceProvider and the real voice hooks, with a Legend
 * ('pro') account on premium. Only `fetch`, the audio element, logging, auth, the toast sink and
 * the Kokoro model (no worker or download in a test) are stubbed. No live provider is called.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('@/services/auth/TokenService', async (importOriginal) =>
  (await import('@/test/token-service-mock')).createTokenServiceMock(importOriginal, {
    getAuthHeaders: vi.fn(() => ({ Authorization: 'Bearer jwt' })),
  }),
);

const toastSpy = vi.fn();
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: toastSpy }),
}));

// No worker, no model download: the Standard voice returns a fixed clip.
vi.mock('@/services/voice/kokoro-provider', () => ({
  resolveStandardEngine: vi.fn(async () => 'kokoro'),
  prepareStandardVoice: vi.fn(),
  KokoroProvider: {
    id: 'kokoro',
    resolveVoiceId: vi.fn(() => 'kokoro-voice'),
    generateAudio: vi.fn(async () => ({
      audioBlob: new Blob(['wav'], { type: 'audio/wav' }),
      audioUrl: 'blob:standard-voice',
    })),
  },
}));

import { DMMessageVoiceControls } from '@/components/game/voice/DMMessageVoiceControls';
import { VoiceProvider } from '@/contexts/VoiceContext';
import {
  clearVoiceSegmentAudioCache,
  resetStandardFallbackAnnouncementForTests,
} from '@/hooks/voice/use-voice-processing';
import { VoiceAudioService } from '@/services/voice/voice-audio-service';
import {
  dismissAiVoiceNotice,
  reloadVoiceModeStatus,
  setNarrationAccountPlan,
  setVoiceMode,
} from '@/services/voice/voice-mode-store';
import {
  STANDARD_FALLBACK_NOTICE_DESCRIPTION,
  STANDARD_FALLBACK_NOTICE_TITLE,
} from '@/services/voice/voice-prepare';

const audioElements: FakeAudio[] = [];
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
let voiceCalls = 0;

type Premium = 'ok' | 500 | 404 | 'timeout';
let premium: Premium = 500;

const fetchStub = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
  voiceCalls += 1;
  if (premium === 'timeout') {
    // A blackholed connection: it settles only when the transport's own ceiling aborts it.
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () =>
        reject(new DOMException('The request was aborted.', 'AbortError')),
      );
    });
  }
  if (premium === 'ok') {
    return Promise.resolve(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
  }
  return Promise.resolve(new Response('nope', { status: premium }));
});

class FakeAudio {
  src = '';
  volume = 1;
  muted = false;
  paused = false;
  currentTime = 0;
  onended: (() => void) | null = null;
  play = vi.fn(async () => undefined);
  pause = vi.fn();
  private listeners: Record<string, Array<() => void>> = {};
  addEventListener = vi.fn((type: string, listener: () => void) => {
    (this.listeners[type] ??= []).push(listener);
  });
  removeEventListener = vi.fn();
  load = vi.fn(() => {
    queueMicrotask(() => this.listeners.loadeddata?.forEach((listener) => listener()));
  });

  constructor() {
    audioElements.push(this);
  }
}

function renderLine(messageId: string, text: string) {
  return render(
    <VoiceProvider>
      <DMMessageVoiceControls messageId={messageId} messageText={text} />
    </VoiceProvider>,
  );
}

function listen(): void {
  fireEvent.click(screen.getByRole('button', { name: /listen to this message/i }));
}

function fallbackNotices() {
  return toastSpy.mock.calls.filter(([props]) => props?.title === STANDARD_FALLBACK_NOTICE_TITLE);
}

beforeEach(() => {
  audioElements.length = 0;
  voiceCalls = 0;
  fetchStub.mockClear();
  toastSpy.mockClear();
  window.localStorage.clear();
  window.sessionStorage.clear();
  setNarrationAccountPlan('pro');
  setVoiceMode('premium');
  reloadVoiceModeStatus();
  dismissAiVoiceNotice(); // the player accepted the AI-voice notice earlier
  resetStandardFallbackAnnouncementForTests();
  clearVoiceSegmentAudioCache();
  VoiceAudioService.clearAudioCache();
  if (!('speechSynthesis' in window)) {
    Object.defineProperty(window, 'speechSynthesis', {
      value: {},
      configurable: true,
      writable: true,
    });
  }
  vi.stubGlobal('fetch', fetchStub);
  vi.stubGlobal('Audio', FakeAudio);
  URL.createObjectURL = vi.fn(() => 'blob:http://localhost/premium');
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
});

describe('DMMessageVoiceControls when the premium voice fails (#1923)', () => {
  it.each([[500 as const], [404 as const]])(
    'a premium %s plays the line on the standard voice, with one note',
    async (status) => {
      premium = status;
      const view = renderLine('line-1', 'The door creaks open.');

      await act(async () => listen());

      await waitFor(() => expect(audioElements[0]?.play).toHaveBeenCalled());
      expect(audioElements[0]?.src).toBe('blob:standard-voice');
      expect(screen.queryByText('The voice could not load.')).toBeNull();
      expect(fallbackNotices()).toHaveLength(1);
      expect(fallbackNotices()[0][0].description).toBe(STANDARD_FALLBACK_NOTICE_DESCRIPTION);
      expect(voiceCalls).toBe(1);

      // A later line plays on Standard at once: no new premium call, no second note.
      view.unmount();
      renderLine('line-2', 'A cold wind follows.');
      await act(async () => listen());
      await waitFor(() => expect(audioElements.length).toBeGreaterThan(1));
      await waitFor(() =>
        expect(audioElements.some((a, i) => i > 0 && a.play.mock.calls.length > 0)).toBe(true),
      );
      expect(voiceCalls).toBe(1);
      expect(fallbackNotices()).toHaveLength(1);
    },
  );

  it('a premium timeout plays the line on the standard voice, with one note', async () => {
    premium = 'timeout';
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderLine('line-1', 'The door creaks open.');

    await act(async () => listen());
    // The transport's own ceiling (30 s) aborts the blackholed premium call.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });

    await waitFor(() => expect(audioElements[0]?.play).toHaveBeenCalled());
    expect(audioElements[0]?.src).toBe('blob:standard-voice');
    expect(screen.queryByText('The voice could not load.')).toBeNull();
    expect(screen.queryByText('The voice took too long to prepare.')).toBeNull();
    expect(fallbackNotices()).toHaveLength(1);
  });

  it('a healthy premium voice still plays premium and shows no note', async () => {
    premium = 'ok';
    renderLine('line-1', 'The door creaks open.');

    await act(async () => listen());

    await waitFor(() => expect(audioElements[0]?.play).toHaveBeenCalled());
    expect(audioElements[0]?.src).toBe('blob:http://localhost/premium');
    expect(fallbackNotices()).toHaveLength(0);
  });
});
