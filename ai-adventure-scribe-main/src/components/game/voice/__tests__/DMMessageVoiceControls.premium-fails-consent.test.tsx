/**
 * #1923 review: when premium fails for a Legend account that never accepted the AI-voice notice,
 * the notice shows and the Standard voice does not download until the player presses OK.
 *
 * The real Kokoro gate runs here: only the Web Worker is replaced by a fake that counts the
 * model-load requests. Real component, VoiceProvider, voice hooks, AiVoiceNotice and
 * kokoro-provider; fetch, the audio element, logging, auth and the toast sink are stubbed.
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
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: toastSpy }) }));

vi.mock('@/contexts/AuthContext', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useOptionalAuth: () => ({ userPlan: 'pro' }),
}));

import { DMMessageVoiceControls } from '@/components/game/voice/DMMessageVoiceControls';
import { VoiceProvider } from '@/contexts/VoiceContext';
import { AiVoiceNotice } from '@/features/game-session/components/chat/message-list/AiVoiceNotice';
import {
  clearVoiceSegmentAudioCache,
  resetStandardFallbackAnnouncementForTests,
} from '@/hooks/voice/use-voice-processing';
import { resetKokoroForTesting } from '@/services/voice/kokoro-provider';
import { VoiceAudioService } from '@/services/voice/voice-audio-service';
import {
  reloadVoiceModeStatus,
  setNarrationAccountPlan,
  setVoiceMode,
} from '@/services/voice/voice-mode-store';
import { STANDARD_VOICE_CONSENT_NOTICE_DESCRIPTION } from '@/services/voice/voice-prepare';

const audioElements: FakeAudio[] = [];
const workerMessages: Array<{ type: string }> = [];
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
let premiumCalls = 0;

const fetchStub = vi.fn(async () => {
  premiumCalls += 1;
  return new Response('boom', { status: 500 });
});

/** A Kokoro worker that answers like the real one, with no model and no download. */
function createFakeWorker() {
  const worker = {
    onmessage: null as ((event: MessageEvent) => void) | null,
    terminate: vi.fn(),
    postMessage: vi.fn((message: { type: string; requestId?: string }) => {
      workerMessages.push(message);
      const reply = (data: unknown): void => {
        queueMicrotask(() => worker.onmessage?.({ data } as MessageEvent));
      };
      if (message.type === 'LOAD') reply({ type: 'READY', device: 'wasm' });
      if (message.type === 'GENERATE') {
        reply({
          type: 'AUDIO',
          requestId: message.requestId,
          wav: new ArrayBuffer(8),
          durationSec: 10,
        });
      }
    }),
  };
  return worker;
}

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

function renderLine(text: string) {
  return render(
    <VoiceProvider>
      <AiVoiceNotice />
      <DMMessageVoiceControls messageId="line-1" messageText={text} />
    </VoiceProvider>,
  );
}

beforeEach(() => {
  audioElements.length = 0;
  workerMessages.length = 0;
  premiumCalls = 0;
  toastSpy.mockClear();
  window.localStorage.clear();
  window.sessionStorage.clear();
  setNarrationAccountPlan('pro');
  setVoiceMode('premium');
  reloadVoiceModeStatus();
  resetStandardFallbackAnnouncementForTests();
  clearVoiceSegmentAudioCache();
  VoiceAudioService.clearAudioCache();
  resetKokoroForTesting(createFakeWorker);
  if (!('speechSynthesis' in window)) {
    Object.defineProperty(window, 'speechSynthesis', {
      value: {},
      configurable: true,
      writable: true,
    });
  }
  vi.stubGlobal('fetch', fetchStub);
  vi.stubGlobal('Audio', FakeAudio);
  URL.createObjectURL = vi.fn(() => 'blob:http://localhost/clip');
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
});

describe('premium fails for an account that never accepted the AI-voice notice (#1923)', () => {
  it('shows the notice, downloads nothing until OK, then plays on the standard voice', async () => {
    renderLine('The door creaks open.');
    // A Legend account on premium sees no notice at first.
    expect(screen.queryByText(/These voices are AI/)).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /listen to this message/i }));
    });

    // Premium failed, so the notice shows, and the model has not been asked to load.
    expect(await screen.findByText(/These voices are AI/)).toBeInTheDocument();
    expect(premiumCalls).toBe(1);
    expect(workerMessages).toEqual([]);
    expect(audioElements.some((a) => a.play.mock.calls.length > 0)).toBe(false);
    expect(
      toastSpy.mock.calls.some(
        ([p]) => p?.description === STANDARD_VOICE_CONSENT_NOTICE_DESCRIPTION,
      ),
    ).toBe(true);

    // OK accepts the download and plays the line that opened the notice, with no second click.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    });
    expect(screen.queryByText(/These voices are AI/)).toBeNull();

    await waitFor(() => expect(workerMessages.some((m) => m.type === 'LOAD')).toBe(true));
    await waitFor(() => expect(audioElements.some((a) => a.play.mock.calls.length > 0)).toBe(true));
    // Premium is not asked again inside the retry window.
    expect(premiumCalls).toBe(1);
  });

  it('Listen, Not now, Listen, OK: the line plays with no third click (#1941)', async () => {
    renderLine('The door creaks open.');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /listen to this message/i }));
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }));

    expect(screen.queryByText(/These voices are AI/)).toBeNull();
    expect(workerMessages).toEqual([]);
    expect(audioElements.some((a) => a.play.mock.calls.length > 0)).toBe(false);
    // Session only: nothing is stored for good, and narration stays on.
    expect(window.localStorage.getItem('progressive-voice-ai-notice-dismissed')).toBeNull();
    expect(window.localStorage.getItem('progressive-voice-enabled')).toBeNull();

    // The next Listen shows the notice again and still downloads nothing.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /listen to this message|try again/i }));
    });
    expect(await screen.findByText(/These voices are AI/)).toBeInTheDocument();
    expect(workerMessages).toEqual([]);

    // OK plays the line that opened the notice. No third click (#1941 review).
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    });
    await waitFor(() => expect(workerMessages.some((m) => m.type === 'LOAD')).toBe(true));
    await waitFor(() => expect(audioElements.some((a) => a.play.mock.calls.length > 0)).toBe(true));
    expect(screen.queryByText(/These voices are AI/)).toBeNull();
  });
});
