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

let plan: 'pro' | 'free';
vi.mock('@/contexts/AuthContext', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useOptionalAuth: () => ({ userPlan: plan, user: { id: 'fixture-player' } }),
}));

import { IR_VOICES } from '../../../../../shared/npc-voices';
import { npcVoiceCastSegments } from '../../../../../shared/test-fixtures/npc-voice-cast';

import { DMMessageVoiceControls } from '@/components/game/voice/DMMessageVoiceControls';
import { VoiceProvider } from '@/contexts/VoiceContext';
import { AiVoiceNotice } from '@/features/game-session/components/chat/message-list/AiVoiceNotice';
import {
  requestDmAutoplay,
  useRegisterDmAutoplay,
} from '@/features/game-session/components/chat/message-list/dm-line-autoplay';
import { DmLineAutoplay } from '@/features/game-session/components/chat/message-list/DmLineAutoplay';
import { PlayerSettings } from '@/features/settings/PlayerSettings';
import {
  clearVoiceSegmentAudioCache,
  resetStandardFallbackAnnouncementForTests,
} from '@/hooks/voice/use-voice-processing';
import { resetKokoroForTesting } from '@/services/voice/kokoro-provider';
import { VoiceAudioService } from '@/services/voice/voice-audio-service';
import {
  dismissAiVoiceNotice,
  getVoiceModeStatus,
  reloadVoiceModeStatus,
  removeLegacyNarrationSetting,
  setNarrationAccountPlan,
  setVoiceMode,
} from '@/services/voice/voice-mode-store';
import {
  PREMIUM_FIRST_BYTE_TIMEOUT_MS,
  PREMIUM_MINUTES_USED_INLINE,
  STANDARD_FALLBACK_INLINE,
  STANDARD_VOICE_CONSENT_NOTICE_DESCRIPTION,
} from '@/services/voice/voice-prepare';

const audioElements: FakeAudio[] = [];
const workerMessages: Array<{ type: string; text?: string }> = [];
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
let premiumCalls = 0;
let premiumSucceeds = false;
let failNextLoad = false;
let startAudio: (() => void) | undefined;
let delayPlayback = false;

const fetchStub = vi.fn(async (_input?: unknown, _init?: RequestInit) => {
  premiumCalls += 1;
  return premiumSucceeds
    ? new Response(new Uint8Array([0, 1]), { headers: { 'content-type': 'audio/mpeg' } })
    : new Response('boom', { status: 500 });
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
      if (message.type === 'LOAD') {
        if (failNextLoad) {
          failNextLoad = false;
          reply({ type: 'LOAD_ERROR', error: 'offline' });
        } else {
          reply({ type: 'READY', device: 'wasm' });
        }
      }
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
  play = vi.fn(async () => {
    if (delayPlayback)
      await new Promise<void>((resolve) => {
        startAudio = resolve;
      });
  });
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

function renderLine(text: string, settings = false) {
  return render(
    <VoiceProvider>
      <AiVoiceNotice />
      {settings && <PlayerSettings />}
      <DMMessageVoiceControls messageId="line-1" messageText={text} />
    </VoiceProvider>,
  );
}

beforeEach(() => {
  audioElements.length = 0;
  workerMessages.length = 0;
  premiumCalls = 0;
  premiumSucceeds = false;
  failNextLoad = false;
  startAudio = undefined;
  delayPlayback = false;
  plan = 'pro';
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
  vi.useRealTimers();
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
    expect(screen.queryByText('Playing message with text-to-speech')).toBeNull();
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
    expect(screen.queryByText('Playing message with text-to-speech')).toBeNull();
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

describe('Listen with narration turned off (#1954)', () => {
  const playingAnnouncement = 'Playing message with text-to-speech';
  const listen = () =>
    fireEvent.click(screen.getByRole('button', { name: 'Listen to this message' }));

  it.each(['pro', 'free'] as const)(
    'waits for playback on %s with the retired flag set',
    async (accountPlan) => {
      plan = accountPlan;
      premiumSucceeds = true;
      delayPlayback = true;
      localStorage.setItem('progressive-voice-enabled', '0');
      renderLine('The door creaks open.', true);

      listen();
      expect(screen.getByRole('switch', { name: 'Read new DM messages aloud' })).not.toBeChecked();
      expect(screen.queryByText(playingAnnouncement)).toBeNull();
      if (accountPlan === 'free') {
        const notice = await screen.findByRole('button', { name: 'OK' });
        expect(workerMessages).toEqual([]);
        fireEvent.click(notice);
      }
      await waitFor(() => expect(startAudio).toBeDefined());
      expect(screen.getByRole('button', { name: 'Preparing the voice' })).toBeInTheDocument();
      expect(screen.queryByText(playingAnnouncement)).toBeNull();
      await act(async () => startAudio?.());
      expect(screen.getByRole('button', { name: 'Pause the voice' })).toBeInTheDocument();
      expect(screen.getByText(playingAnnouncement)).toBeInTheDocument();
      expect(premiumCalls).toBe(accountPlan === 'pro' ? 1 : 0);
    },
  );

  it.each(['pro', 'free'] as const)(
    'plays after startup removes a stale flag on %s',
    async (accountPlan) => {
      plan = accountPlan;
      premiumSucceeds = true;
      localStorage.setItem('progressive-voice-enabled', '0');
      removeLegacyNarrationSetting();
      dismissAiVoiceNotice();
      renderLine('The door creaks open.');
      listen();
      expect(localStorage.getItem('progressive-voice-enabled')).toBeNull();
      expect(await screen.findByRole('button', { name: 'Pause the voice' })).toBeInTheDocument();
      expect(premiumCalls).toBe(accountPlan === 'pro' ? 1 : 0);
    },
  );

  it('auto-reads through the real voice provider without calling premium on Free', async () => {
    plan = 'free';
    dismissAiVoiceNotice();
    function RegisteredLine() {
      useRegisterDmAutoplay();
      return <DMMessageVoiceControls messageId="new" messageText="A new line." />;
    }
    const old = { id: 'old', sender: 'dm' as const, text: 'Already on screen.' };
    const next = { id: 'new', sender: 'dm' as const, text: 'A new line.' };
    const table = (messages: (typeof old)[]) => (
      <VoiceProvider>
        <PlayerSettings />
        <RegisteredLine />
        <DmLineAutoplay messages={messages} />
      </VoiceProvider>
    );
    const view = render(table([old]));
    fireEvent.click(screen.getByRole('switch', { name: 'Read new DM messages aloud' }));
    view.rerender(table([old, next]));
    expect(await screen.findByRole('button', { name: 'Pause the voice' })).toBeInTheDocument();
    expect(premiumCalls).toBe(0);
  });

  it.each(['pro', 'free'] as const)(
    'retries a failed Standard model load on %s',
    async (accountPlan) => {
      plan = accountPlan;
      dismissAiVoiceNotice();
      failNextLoad = true;
      renderLine('The door creaks open.');

      listen();
      expect(await screen.findByText('The voice could not load.')).toBeInTheDocument();
      expect(localStorage.getItem('progressive-voice-enabled')).toBeNull();
      expect(screen.queryByText(playingAnnouncement)).toBeNull();
      expect(workerMessages.filter((m) => m.type === 'LOAD')).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: 'The voice failed. Try again' }));
      expect(await screen.findByRole('button', { name: 'Pause the voice' })).toBeInTheDocument();
      expect(workerMessages.filter((m) => m.type === 'LOAD')).toHaveLength(2);
    },
  );

  it('plays only the latest message after accepting the notice', async () => {
    plan = 'free';
    render(
      <VoiceProvider>
        <AiVoiceNotice />
        <DMMessageVoiceControls messageId="old" messageText="An old message." />
        <DMMessageVoiceControls messageId="latest" messageText="The latest message." />
      </VoiceProvider>,
    );
    const buttons = screen.getAllByRole('button', { name: 'Listen to this message' });
    const latestRow = buttons[1].parentElement;
    fireEvent.click(buttons[0]);
    fireEvent.click(buttons[1]);
    expect(workerMessages).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    const playing = await screen.findByRole('button', { name: 'Pause the voice' });
    expect(playing.parentElement).toBe(latestRow);
    expect(buttons[0]).toHaveAccessibleName('Listen to this message');
  });

  it('drops the consent request when VoiceProvider unmounts', async () => {
    plan = 'free';
    localStorage.setItem('progressive-voice-enabled', '0');
    const first = renderLine('The door creaks open.');
    listen();
    expect(getVoiceModeStatus().standardConsentPending).toBe(true);
    first.unmount();
    expect(getVoiceModeStatus().standardConsentPending).toBe(false);
    renderLine('Another line.');
    await act(async () => undefined);
    // The note went with the request that asked for it, so no OK can play the old line (#2402).
    expect(screen.queryByRole('button', { name: 'OK' })).toBeNull();
    expect(workerMessages).toEqual([]);
  });
});

describe('Legend premium fallback (#1923)', () => {
  function listen(): void {
    fireEvent.click(screen.getByRole('button', { name: 'Listen to this message' }));
  }

  it.each([502, 404, 401])(
    'plays Standard on HTTP %i and shows the line-local notice',
    async (status) => {
      dismissAiVoiceNotice();
      fetchStub.mockImplementationOnce(async () => {
        premiumCalls += 1;
        return Response.json({ code: 'voice_not_found' }, { status });
      });
      renderLine('The doors close.');
      listen();
      // VoiceProvider sets the line notice in an effect after playback starts.
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Pause the voice' })).toBeInTheDocument();
        expect(screen.getByText(STANDARD_FALLBACK_INLINE)).toBeInTheDocument();
      });
      expect(workerMessages.some(({ type }) => type === 'GENERATE')).toBe(true);
      expect(premiumCalls).toBe(1);
    },
  );

  it.each(['before headers', 'after headers', 'after one byte'])(
    'abandons a premium hang %s at ten seconds and plays Standard once',
    async (where) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      dismissAiVoiceNotice();
      let requestSignal: AbortSignal | null | undefined;
      fetchStub.mockImplementationOnce(async (_input?: unknown, init?: RequestInit) => {
        premiumCalls += 1;
        requestSignal = init?.signal;
        return where === 'before headers'
          ? new Promise<Response>(() => {})
          : new Response(
              new ReadableStream({
                start(controller) {
                  if (where === 'after one byte') controller.enqueue(new Uint8Array([1]));
                },
              }),
            );
      });
      renderLine('The doors close.');
      listen();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(PREMIUM_FIRST_BYTE_TIMEOUT_MS - 1);
      });
      expect(screen.getByRole('button', { name: 'Preparing the voice' })).toBeInTheDocument();
      expect(workerMessages).toEqual([]);
      expect(screen.queryByText(STANDARD_FALLBACK_INLINE)).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(requestSignal?.aborted).toBe(true);
      expect(screen.getByRole('button', { name: 'Pause the voice' })).toBeInTheDocument();
      expect(screen.getByText(STANDARD_FALLBACK_INLINE)).toBeInTheDocument();
      expect(premiumCalls).toBe(1);
    },
  );

  it('stops preparing when the local browser voice never starts', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const cancel = vi.fn();
    vi.stubGlobal('SpeechSynthesisUtterance', class {});
    vi.stubGlobal('speechSynthesis', {
      speak: vi.fn(),
      cancel,
      getVoices: () => [{ lang: 'en-US', localService: true }],
    });
    renderLine('The doors close.');
    listen();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByRole('button', { name: 'Preparing the voice' })).toBeInTheDocument();
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(screen.getByRole('button', { name: 'The voice failed. Try again' })).toBeInTheDocument();
    expect(screen.queryByText(STANDARD_FALLBACK_INLINE)).toBeNull();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(premiumCalls).toBe(1);
  });

  it('uses a local browser voice while the Standard model is cold', async () => {
    class Utterance {
      onstart?: () => void;
    }
    const speak = vi.fn((utterance: Utterance) => queueMicrotask(() => utterance.onstart?.()));
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
    vi.stubGlobal('speechSynthesis', {
      speak,
      cancel: vi.fn(),
      getVoices: () => [{ lang: 'en-US', localService: true }],
    });
    renderLine('The doors close.');
    listen();
    expect(await screen.findByRole('button', { name: 'Pause the voice' })).toBeInTheDocument();
    // The line comes in a later render than the button.
    expect(await screen.findByText(STANDARD_FALLBACK_INLINE)).toBeInTheDocument();
    expect(screen.queryByText(/These voices are AI/)).toBeNull();
    expect(speak).toHaveBeenCalledTimes(1);
    expect(workerMessages).toEqual([]);
    expect(premiumCalls).toBe(1);
  });
});

describe('NPC Listen (#2017)', () => {
  const npc = {
    type: 'character' as const,
    character: 'Mara',
    text: npcVoiceCastSegments[1].text,
    voice_category: 'merchant',
  };
  function setup(
    status: number,
    segments = [npc],
    castStatus = 200,
    accepted = true,
    pending?: Promise<Response>,
  ) {
    if (accepted) dismissAiVoiceNotice();
    const requests: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init: RequestInit) => {
        const path = String(input);
        requests.push(path);
        if (path.endsWith('/voice-cast')) {
          if (castStatus !== 200)
            return Response.json({ message: 'Too many requests' }, { status: castStatus });
          const body = JSON.parse(String(init.body));
          return Response.json(
            body.segments.map((line: typeof npc) => ({
              ...line,
              npc_id: 'npc-1',
              voice_id: 'jessica',
              voice_muted: false,
            })),
          );
        }
        if (pending) return pending;
        return status === 200
          ? new Response(new Uint8Array([1]))
          : Response.json({ code: 'provider_rejected' }, { status });
      }),
    );
    function Register() {
      useRegisterDmAutoplay();
      return null;
    }
    render(
      <VoiceProvider sessionId="session-a">
        <Register />
        <AiVoiceNotice />
        <DMMessageVoiceControls
          messageId="new"
          messageText={npc.text}
          narrationSegments={segments}
        />
      </VoiceProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Listen to this message' }));
    return requests;
  }
  it.each([429, 502])(
    'plays Standard after NPC HTTP %i without a destructive toast',
    async (status) => {
      const requests = setup(status);
      // #1941: a 429 says that the minutes are used up.
      const words = status === 429 ? PREMIUM_MINUTES_USED_INLINE : STANDARD_FALLBACK_INLINE;
      expect(await screen.findByText(words)).toBeInTheDocument();
      expect(
        workerMessages.filter((m) => m.type === 'GENERATE' && m.text === npc.text),
      ).toHaveLength(1);
      expect(requests).toEqual([
        expect.stringContaining('/voice-cast'),
        expect.stringContaining('/ai-proxy/voice/' + IR_VOICES.jessica.premium),
      ]);
      expect(toastSpy).not.toHaveBeenCalledWith(
        expect.objectContaining({ variant: 'destructive' }),
      );
    },
  );
  it('continues the same cast on Standard even after the premium cooldown expires', async () => {
    const requests = setup(502, [npc], 200, false);
    const ok = await screen.findByRole('button', { name: 'OK' });
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 600_000);
    try {
      fireEvent.click(ok);
      expect(await screen.findByText(STANDARD_FALLBACK_INLINE)).toBeInTheDocument();
      expect(requests.filter((path) => path.endsWith('/voice-cast'))).toHaveLength(1);
      expect(requests.filter((path) => path.includes('/ai-proxy/voice/'))).toHaveLength(1);
    } finally {
      clock.mockRestore();
    }
  });
  it.each([429, 502])(
    'keeps cast HTTP %i local without speaking unchecked player lines',
    async (status) => {
      const requests = setup(200, [npc], status);
      expect(await screen.findByText('Try again')).toBeInTheDocument();
      expect(requests).toHaveLength(1);
      expect(workerMessages).toHaveLength(0);
      expect(toastSpy).not.toHaveBeenCalledWith(
        expect.objectContaining({ variant: 'destructive' }),
      );
    },
  );
  it('synthesizes identical concurrent NPC clips once but keeps different dialogue', async () => {
    const requests = setup(200, [npc, npc, { ...npc, text: 'Come in.' }]);
    await screen.findByRole('button', { name: 'Pause the voice' });
    expect(requests.filter((path) => path.includes('/ai-proxy/voice/'))).toHaveLength(2);
  });

  it('coalesces autoplay while the NPC premium call is outstanding', async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const requests = setup(200, [npc], 200, true, pending);
    await waitFor(() => expect(requests).toHaveLength(2));
    await act(async () => requestDmAutoplay('new', npc.text, [npc]));
    finish(new Response(new Uint8Array([1])));
    await screen.findByRole('button', { name: 'Pause the voice' });
    expect(requests.filter((path) => path.endsWith('/voice-cast'))).toHaveLength(1);
    expect(requests.filter((path) => path.includes('/ai-proxy/voice/'))).toHaveLength(1);
  });
  it('does not restart a Listen when autoplay catches up to the same message', async () => {
    const requests = setup(200);
    await screen.findByRole('button', { name: 'Pause the voice' });
    await act(async () => requestDmAutoplay('new', npc.text, [npc]));
    expect(requests.filter((path) => path.endsWith('/voice-cast'))).toHaveLength(1);
    expect(requests.filter((path) => path.includes('/ai-proxy/voice/'))).toHaveLength(1);
  });
});
