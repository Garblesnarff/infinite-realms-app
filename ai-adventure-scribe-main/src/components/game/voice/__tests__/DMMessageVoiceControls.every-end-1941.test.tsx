/**
 * #1941: every way that a Listen can end gives sound or one plain sentence, inside a known time.
 *
 * Real: the control, VoiceProvider, the voice hooks, the store, both providers, and the notice.
 * Stood in for at the edge: fetch, the Web Worker, the browser voice, and the audio element, which
 * refuses an address that was released, as a browser does.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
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

import type { NarrationSegment } from '@/hooks/use-ai-response';

import { DMMessageVoiceControls } from '@/components/game/voice/DMMessageVoiceControls';
import { VoiceProvider } from '@/contexts/VoiceContext';
import { AiVoiceNotice } from '@/features/game-session/components/chat/message-list/AiVoiceNotice';
import {
  clearVoiceSegmentAudioCache,
  resetStandardFallbackAnnouncementForTests,
} from '@/hooks/voice/use-voice-processing';
import { resetKokoroForTesting } from '@/services/voice/kokoro-provider';
import { setNpcNarrationMuted } from '@/services/voice/npc-voice-mute';
import { VoiceAudioService } from '@/services/voice/voice-audio-service';
import {
  dismissAiVoiceNotice,
  reloadVoiceModeStatus,
  setNarrationAccountPlan,
  setVoiceMode,
} from '@/services/voice/voice-mode-store';

const CAN_LOAD = 'The voice could not load.';
const TOO_LONG = 'The voice took too long to prepare.';
const DOWNLOADING = 'The voice is still downloading. Try again in a minute.';
const MUTED = 'All voices in this message are muted.';
const OWN_WORDS = 'This message holds only your own words.';
const SOUND_OFF = 'Playing. The sound is off.';
const NOTHING = 'There is nothing to read aloud in this message.';
const PART = 'Part of this message could not be read aloud.';
const USED_UP =
  'Your premium voice minutes for this month are used up. Playing the standard voice.';
const NOT_AVAILABLE = 'Premium voice is not available right now. Playing the standard voice.';

type Premium = (text: string, init: RequestInit) => Promise<Response> | Response;
type Cast = (segments: Array<Record<string, unknown>>) => Promise<Response> | Response;
const clip = (): Response => new Response(new Uint8Array([1, 2, 3]));
const silentAfter = (bytes: number): Response =>
  new Response(
    new ReadableStream({
      start(controller) {
        if (bytes > 0) controller.enqueue(new Uint8Array(bytes));
      },
    }),
  );
const never = (): Promise<Response> => new Promise(() => {});

let premium: Premium;
let cast: Cast;
let kokoro: 'answers' | 'silent' | 'downloading';
let audioStarts: boolean;
/** The premium requests, by text, and the ones that were ended. */
let asked: string[];
let ended: string[];
let live: Set<string>;
let playing: FakeAudio[];
let addressCount: number;
const originalCreate = URL.createObjectURL;
const originalRevoke = URL.revokeObjectURL;

class FakeAudio {
  src = '';
  volume = 1;
  muted = false;
  playbackRate = 1;
  currentTime = 0;
  heard = false;
  private listeners = new Map<string, Set<() => void>>();
  addEventListener = (type: string, listener: () => void): void => {
    this.listeners.set(type, (this.listeners.get(type) ?? new Set()).add(listener));
  };
  removeEventListener = (type: string, listener: () => void): void => {
    this.listeners.get(type)?.delete(listener);
  };
  fire(type: string): void {
    [...(this.listeners.get(type) ?? [])].forEach((listener) => listener());
  }
  load = (): void => {
    const { src } = this;
    if (audioStarts) queueMicrotask(() => this.fire(live.has(src) ? 'loadeddata' : 'error'));
  };
  play = async (): Promise<void> => {
    this.heard = true;
    playing.push(this);
  };
  pause = (): void => {};
}

function fakeWorker() {
  const worker = {
    onmessage: null as ((event: MessageEvent) => void) | null,
    terminate: vi.fn(),
    postMessage: (message: { type: string; requestId?: string }) => {
      const reply = (data: unknown): void =>
        queueMicrotask(() => worker.onmessage?.({ data } as MessageEvent));
      if (message.type === 'LOAD') {
        if (kokoro === 'downloading') reply({ type: 'PROGRESS', loaded: 10, total: 90 });
        else reply({ type: 'READY', device: 'wasm' });
      }
      if (message.type === 'GENERATE' && kokoro === 'answers')
        reply({
          type: 'AUDIO',
          requestId: message.requestId,
          wav: new ArrayBuffer(8),
          durationSec: 10,
        });
    },
  };
  return worker;
}

type Utterance = {
  text: string;
  volume?: number;
  onstart?: (() => void) | null;
  onend?: (() => void) | null;
};

/** A browser voice. `starts` false: it takes the line and never speaks. */
function browserVoice(starts: boolean) {
  const synth = {
    paused: false,
    spoken: [] as string[],
    volumes: [] as Array<number | undefined>,
    current: undefined as Utterance | undefined,
    speak(utterance: Utterance) {
      synth.current = utterance;
      if (!starts || synth.paused) return;
      synth.volumes.push(utterance.volume);
      synth.spoken.push(utterance.text);
      queueMicrotask(() => utterance.onstart?.());
    },
    cancel: vi.fn(),
    pause: () => (synth.paused = true),
    resume: () => (synth.paused = false),
    getVoices: () => [{ lang: 'en-US', localService: true }],
  };
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      constructor(readonly text: string) {}
    },
  );
  vi.stubGlobal('speechSynthesis', synth);
  return synth;
}

const dm = (text: string): NarrationSegment => ({ type: 'dm', text }) as NarrationSegment;
const says = (text: string, npc = 'npc-1'): NarrationSegment =>
  ({ type: 'character', character: 'Mara', npc_id: npc, text }) as NarrationSegment;

function table(messages: Array<{ id: string; text: string; segments?: NarrationSegment[] }>) {
  return render(
    <VoiceProvider sessionId="session-a">
      <AiVoiceNotice />
      {messages.map(({ id, text, segments }) => (
        <div key={id} data-testid={id}>
          <DMMessageVoiceControls messageId={id} messageText={text} narrationSegments={segments} />
        </div>
      ))}
    </VoiceProvider>,
  );
}
const row = (id = 'a') => within(screen.getByTestId(id));
const wait = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const press = async (name: string | RegExp, id = 'a') => {
  fireEvent.click(row(id).getByRole('button', { name }));
  await wait();
};
const listen = (id = 'a') => press('Listen to this message', id);
const isPlaying = (id = 'a') => row(id).queryByRole('button', { name: 'Pause the voice' }) !== null;
const endClip = async () => {
  await act(async () => playing.at(-1)!.fire('ended'));
  await wait();
};
/** How long the player waits, in seconds, until the "Preparing" state is over. */
const secondsUntilOver = async (limit = 200): Promise<number> => {
  for (let s = 0; s <= limit; s += 1) {
    if (!row().queryByRole('button', { name: 'Preparing the voice' })) return s;
    await wait(1000);
  }
  return Infinity;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
  plan = 'pro';
  premium = clip;
  cast = (segments) =>
    Response.json(segments.map((s) => ({ ...s, voice_id: 'jessica', voice_muted: false })));
  kokoro = 'answers';
  audioStarts = true;
  asked = [];
  ended = [];
  live = new Set();
  playing = [];
  addressCount = 0;
  toastSpy.mockClear();
  localStorage.clear();
  sessionStorage.clear();
  setNarrationAccountPlan('pro');
  setVoiceMode('premium');
  reloadVoiceModeStatus();
  resetStandardFallbackAnnouncementForTests();
  clearVoiceSegmentAudioCache();
  VoiceAudioService.clearAudioCache();
  resetKokoroForTesting(fakeWorker);
  dismissAiVoiceNotice();
  vi.stubGlobal('Audio', FakeAudio);
  // The slider of the volume measures itself.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = () => {};
      unobserve = () => {};
      disconnect = () => {};
    },
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (String(input).endsWith('/voice-cast')) return cast(body.segments);
      asked.push(body.text);
      init.signal?.addEventListener('abort', () => ended.push(body.text));
      return premium(body.text, init);
    }),
  );
  URL.createObjectURL = vi.fn(() => {
    const address = `blob:http://localhost/${(addressCount += 1)}`;
    live.add(address);
    return address;
  });
  URL.revokeObjectURL = vi.fn((address: string) => void live.delete(address));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
});

describe('Listen a second time (#1941)', () => {
  it('plays the same message again, and pays for it once', async () => {
    table([{ id: 'a', text: 'The door creaks open.' }]);
    for (let time = 1; time <= 3; time += 1) {
      await listen();
      expect(isPlaying()).toBe(true);
      await endClip();
      expect(isPlaying()).toBe(false);
    }
    expect(playing).toHaveLength(3);
    expect(asked).toEqual(['The door creaks open.']);
  });

  it('plays the first message again after another one was played', async () => {
    table([
      { id: 'a', text: 'The door creaks open.' },
      { id: 'b', text: 'A cold wind blows.' },
    ]);
    for (const id of ['a', 'b', 'a', 'b']) {
      await listen(id);
      expect(isPlaying(id)).toBe(true);
      await endClip();
    }
    // Another message in the middle of a clip, then back.
    for (const id of ['a', 'b', 'a']) {
      await listen(id);
      expect(isPlaying(id)).toBe(true);
    }
    expect(asked).toHaveLength(2);
  });

  it('plays two equal lines in one message', async () => {
    table([{ id: 'a', text: 'x', segments: [dm('Drip.'), dm('Drip.'), dm('Silence.')] }]);
    await listen();
    await endClip();
    expect(isPlaying()).toBe(true);
    await endClip();
    await endClip();
    expect(playing).toHaveLength(3);
    expect(row().queryByRole('alert')).toBeNull();
    expect(asked).toEqual(['Drip.', 'Silence.']);
  });

  it('Listen, Cancel, Listen quickly: ends the first call and plays the line', async () => {
    premium = never;
    table([{ id: 'a', text: 'The door creaks open.' }]);
    await listen();
    await press('Cancel preparing voice for this message');
    expect(ended).toHaveLength(1);
    premium = clip;
    await listen();
    expect(isPlaying()).toBe(true);
    expect(asked).toHaveLength(2);
  });

  it('closing the page ends each paid call that is open', async () => {
    premium = (text) => (text === 'One.' ? clip() : silentAfter(1));
    const view = table([{ id: 'a', text: 'x', segments: [dm('One.'), dm('Two.'), dm('Three.')] }]);
    await listen();
    expect(isPlaying()).toBe(true);
    view.unmount();
    await wait();
    expect(ended).toEqual(expect.arrayContaining(['Two.', 'Three.']));
  });
});

describe('one time limit for the whole Listen (#1941)', () => {
  const eight = Array.from({ length: 8 }, (_, i) => dm(`Line ${i + 1}.`));

  it('premium, standard and browser voice are all dead: a sentence after 20 s at most', async () => {
    premium = never;
    kokoro = 'silent';
    localStorage.setItem('progressive-voice-standard-engine', '"kokoro"');
    reloadVoiceModeStatus();
    browserVoice(false);
    table([{ id: 'a', text: 'x', segments: eight }]);
    await listen();
    expect(await secondsUntilOver()).toBeLessThanOrEqual(20);
    expect(row().getByRole('alert')).toHaveTextContent(TOO_LONG);
    expect(row().getByRole('button', { name: /try again/i })).toBeInTheDocument();
  });

  it('the same, on a browser with no voice of its own', async () => {
    premium = () => silentAfter(0);
    kokoro = 'silent';
    table([{ id: 'a', text: 'x', segments: eight }]);
    await listen();
    expect(await secondsUntilOver()).toBeLessThanOrEqual(20);
    expect(row().getByRole('alert')).toHaveTextContent(TOO_LONG);
  });

  it('the standard voice hangs, the browser voice works: sound after 15 s at most', async () => {
    premium = () => silentAfter(4);
    kokoro = 'silent';
    localStorage.setItem('progressive-voice-standard-engine', '"kokoro"');
    reloadVoiceModeStatus();
    const synth = browserVoice(true);
    table([{ id: 'a', text: 'The door creaks open.' }]);
    await listen();
    expect(await secondsUntilOver()).toBeLessThanOrEqual(15);
    expect(isPlaying()).toBe(true);
    expect(synth.spoken).toEqual(['The door creaks open.']);
    expect(row().getByText(NOT_AVAILABLE)).toBeInTheDocument();
  });

  it('a free player with a dead standard voice waits one minute, not one for each line', async () => {
    plan = 'free';
    setNarrationAccountPlan('free');
    kokoro = 'silent';
    table([{ id: 'a', text: 'x', segments: eight }]);
    await listen();
    expect(await secondsUntilOver(600)).toBeLessThanOrEqual(60);
    expect(row().getByRole('alert')).toHaveTextContent(TOO_LONG);
    expect(asked).toEqual([]);
  });

  it('a free player whose first download is slow is told that it still downloads', async () => {
    plan = 'free';
    setNarrationAccountPlan('free');
    kokoro = 'downloading';
    table([{ id: 'a', text: 'The door creaks open.' }]);
    await listen();
    expect(await secondsUntilOver()).toBeLessThanOrEqual(60);
    expect(row().getByRole('alert')).toHaveTextContent(DOWNLOADING);
  });

  it('a device that uses the browser voice, which never starts', async () => {
    plan = 'free';
    setNarrationAccountPlan('free');
    localStorage.setItem('progressive-voice-standard-engine', '"speech-synthesis"');
    reloadVoiceModeStatus();
    browserVoice(false);
    table([{ id: 'a', text: 'The door creaks open.' }]);
    await listen();
    expect(await secondsUntilOver()).toBeLessThanOrEqual(20);
    expect(row().getByRole('alert')).toHaveTextContent(TOO_LONG);
  });

  it('the clip is there and the player never starts it', async () => {
    audioStarts = false;
    table([{ id: 'a', text: 'The door creaks open.' }]);
    await listen();
    expect(await secondsUntilOver()).toBeLessThanOrEqual(20);
    expect(row().getByRole('alert')).toHaveTextContent(TOO_LONG);
    // The clip is paid. Try again plays it and buys nothing.
    audioStarts = true;
    await press(/try again/i);
    expect(isPlaying()).toBe(true);
    expect(asked).toHaveLength(1);
  });

  it('eight clips are there and the player starts none: one wait, not eight', async () => {
    audioStarts = false;
    table([{ id: 'a', text: 'x', segments: eight }]);
    await listen();
    expect(await secondsUntilOver()).toBeLessThanOrEqual(20);
    expect(row().getByRole('alert')).toHaveTextContent(TOO_LONG);
  });

  it('the question who speaks never comes back', async () => {
    cast = never;
    table([{ id: 'a', text: 'x', segments: [says('Come in.')] }]);
    await listen();
    expect(await secondsUntilOver()).toBeLessThanOrEqual(20);
    expect(row().getByRole('alert')).toHaveTextContent(TOO_LONG);
    expect(asked).toEqual([]);
  });

  it('the question who speaks takes 12 s on a slow phone, and the message still plays', async () => {
    cast = (segments) =>
      new Promise((resolve) => {
        const answer = segments.map((s) => ({ ...s, voice_id: 'jessica', voice_muted: false }));
        setTimeout(() => resolve(Response.json(answer)), 12_000);
      });
    table([{ id: 'a', text: 'x', segments: [says('Come in.')] }]);
    await listen();
    expect(await secondsUntilOver()).toBe(12);
    expect(isPlaying()).toBe(true);
  });

  it('paid lines still play when the first one is lost', async () => {
    premium = (text) => (text === 'Line 1.' ? never() : clip());
    kokoro = 'silent';
    table([{ id: 'a', text: 'x', segments: eight.slice(0, 3) }]);
    await listen();
    expect(await secondsUntilOver()).toBeLessThanOrEqual(20);
    expect(isPlaying()).toBe(true);
    await endClip();
    await endClip();
    expect(playing).toHaveLength(2);
    expect(row().getByRole('alert')).toHaveTextContent(PART);
  });

  it('plays the browser voice after a pause on another message', async () => {
    premium = () => new Response('boom', { status: 500 });
    const synth = browserVoice(true);
    table([
      { id: 'a', text: 'The door creaks open.' },
      { id: 'b', text: 'A cold wind blows.' },
    ]);
    await listen('a');
    await press('Pause the voice', 'a');
    await listen('b');
    expect(isPlaying('b')).toBe(true);
    expect(synth.spoken).toEqual(['The door creaks open.', 'A cold wind blows.']);
  });
});

describe('no silence without words (#1941)', () => {
  it('all voices are muted', async () => {
    setNpcNarrationMuted('campaign-1', 'npc-1', true);
    table([{ id: 'a', text: 'x', segments: [says('Come in.')] }]);
    await listen();
    expect(row().getByText(MUTED)).toBeInTheDocument();
    expect(row().getByRole('button', { name: 'Listen to this message' })).toBeInTheDocument();
    expect(asked).toEqual([]);
    expect(toastSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['alone', [says('I go in.')]],
    ['with a line that has no words', [says('I go in.'), dm('…')]],
  ])('the words of the hero, %s: does not say that a voice is muted', async (_name, segments) => {
    // The server marks the lines of the player's own hero, and no others.
    cast = (lines) =>
      Response.json(lines.map((s) => ({ ...s, voice_muted: s.type === 'character' })));
    table([{ id: 'a', text: 'x', segments }]);
    await listen();
    expect(row().getByRole('status')).toHaveTextContent(OWN_WORDS);
    expect(row().getByRole('button', { name: 'Listen to this message' })).toBeInTheDocument();
    expect(asked).toEqual([]);
  });

  it.each([
    ['an empty text', '', undefined],
    ['only spaces', '   ', undefined],
    ['only quote marks', '“ ” "" \'\'', undefined],
    ['only dots and dashes', '... — …', undefined],
    ['empty lines', 'x', [dm(''), dm(' ')]],
    ['only the choices', '\nA. Open the door\nB. Leave', undefined],
  ])('%s: says so, and buys nothing', async (_name, text, segments) => {
    table([{ id: 'a', text, segments }]);
    await listen();
    expect(row().getByText(NOTHING)).toBeInTheDocument();
    expect(asked).toEqual([]);
    expect(toastSpy).not.toHaveBeenCalled();
  });

  it('a text of only spoken words in quotes is read', async () => {
    table([{ id: 'a', text: '“Come in.” "Sit down."' }]);
    await listen();
    expect(isPlaying()).toBe(true);
  });

  it('two messages with the same trouble: each one says it', async () => {
    table([
      { id: 'a', text: '...' },
      { id: 'b', text: '' },
      { id: 'c', text: '""' },
    ]);
    for (const id of ['a', 'b', 'c', 'a']) {
      await listen(id);
      expect(row(id).getByText(NOTHING)).toBeInTheDocument();
    }
  });

  it('a line in the middle is lost: says that a part is missing', async () => {
    plan = 'free';
    setNarrationAccountPlan('free');
    const { KokoroProvider } = await import('@/services/voice/kokoro-provider');
    const real = KokoroProvider.generateAudio.bind(KokoroProvider);
    const spy = vi
      .spyOn(KokoroProvider, 'generateAudio')
      .mockImplementation((text, ...rest) =>
        text === 'Two.' ? Promise.reject(new Error('boom')) : real(text, ...rest),
      );
    table([{ id: 'a', text: 'x', segments: [dm('One.'), dm('Two.'), dm('Three.')] }]);
    await listen();
    await endClip();
    await endClip();
    spy.mockRestore();
    expect(playing).toHaveLength(2);
    expect(row().getByRole('alert')).toHaveTextContent(PART);
  });

  it('the sound is off: says so while it plays', async () => {
    localStorage.setItem('progressive-voice-muted', '1');
    table([{ id: 'a', text: 'The door creaks open.' }]);
    await listen();
    expect(isPlaying()).toBe(true);
    expect(row().getByText('Playing. The sound is off.')).toBeInTheDocument();
  });

  it('the sound is off: the browser voice is silent too', async () => {
    localStorage.setItem('progressive-voice-muted', '1');
    premium = () => new Response('boom', { status: 500 });
    const synth = browserVoice(true);
    table([{ id: 'a', text: 'The door creaks open.' }]);
    await listen();
    expect(isPlaying()).toBe(true);
    expect(synth.volumes).toEqual([0]);
    expect(row().getByText('Playing. The sound is off.')).toBeInTheDocument();
  });
});

describe('the sound goes off or on in the middle of a Listen (#1941)', () => {
  const three = [dm('One.'), dm('Two.'), dm('Three.')];
  const switchSound = async () => {
    fireEvent.click(row().getByRole('button', { name: /mute/i }));
    await wait();
  };
  const slide = async (key: string) => {
    fireEvent.focus(row().getByRole('button', { name: /mute/i }));
    fireEvent.keyDown(row().getByRole('slider'), { key });
    await wait();
  };
  /** What is heard now, and what the control says. */
  const clipNow = () => {
    const { volume, muted } = playing.at(-1)!;
    return { heard: volume > 0 && !muted, saysOff: row().queryByText(SOUND_OFF) !== null };
  };
  const ON = { heard: true, saysOff: false };
  const OFF = { heard: false, saysOff: true };

  it('a clip: this line and each later line follow the player', async () => {
    table([{ id: 'a', text: 'x', segments: three }]);
    await listen();
    expect(clipNow()).toEqual(ON);
    await switchSound();
    expect(clipNow()).toEqual(OFF);
    await endClip();
    expect(clipNow()).toEqual(OFF);
    await switchSound();
    expect(clipNow()).toEqual(ON);
    await endClip();
    expect(clipNow()).toEqual(ON);
    expect(playing).toHaveLength(3);
  });

  it('the slider at 0 is the same as sound off', async () => {
    table([{ id: 'a', text: 'x', segments: three }]);
    await listen();
    await slide('Home');
    expect(clipNow()).toEqual(OFF);
    await endClip();
    expect(clipNow()).toEqual(OFF);
    await slide('End');
    await endClip();
    expect(clipNow()).toEqual(ON);
  });

  const withBrowserVoice = () => {
    plan = 'free';
    setNarrationAccountPlan('free');
    localStorage.setItem('progressive-voice-standard-engine', '"speech-synthesis"');
    reloadVoiceModeStatus();
    const synth = browserVoice(true);
    const endLine = async () => {
      await act(async () => synth.current!.onend?.());
      await wait();
    };
    return { synth, endLine };
  };

  it('the browser voice: the line that is spoken falls silent, and so does the next one', async () => {
    const { synth, endLine } = withBrowserVoice();
    table([{ id: 'a', text: 'x', segments: three }]);
    await listen();
    expect(synth.volumes).toEqual([1]);
    synth.cancel.mockClear();
    await switchSound();
    expect(synth.cancel).toHaveBeenCalledTimes(1);
    expect(synth.current).toMatchObject({ text: 'One.', volume: 0 });
    expect(row().getByText(SOUND_OFF)).toBeInTheDocument();
    await endLine();
    expect(synth.current).toMatchObject({ text: 'Two.', volume: 0 });
    // On again: the player hears the line that he missed, from its start.
    await switchSound();
    expect(synth.current).toMatchObject({ text: 'Two.', volume: 1 });
    expect(row().queryByText(SOUND_OFF)).toBeNull();
    await endLine();
    expect(synth.current).toMatchObject({ text: 'Three.', volume: 1 });
    await endLine();
    expect(isPlaying()).toBe(false);
    expect(row().queryByRole('alert')).toBeNull();
  });

  it('the browser voice: sound off in a pause keeps the pause', async () => {
    const { synth } = withBrowserVoice();
    table([{ id: 'a', text: 'x', segments: three }]);
    await listen();
    // The open slider keeps the controls of the sound on the page in a pause.
    fireEvent.focus(row().getByRole('button', { name: /mute/i }));
    await press('Pause the voice');
    await switchSound();
    await wait(30_000);
    expect(synth.paused).toBe(true);
    expect(synth.current).toMatchObject({ text: 'One.', volume: 0 });
    expect(row().queryByRole('alert')).toBeNull();
    await listen();
    expect(synth.paused).toBe(false);
    expect(isPlaying()).toBe(true);
  });
});

describe('the addresses of the clips (#1941)', () => {
  const messages = Array.from({ length: 10 }, (_, i) => ({
    id: `m${i}`,
    text: 'x',
    segments: [dm(`A${i}.`), dm(`B${i}.`), dm(`A${i}.`)],
  }));

  it('are all released after ten messages, played to the end or broken off', async () => {
    table(messages);
    for (const { id } of [...messages, ...messages]) {
      await listen(id);
      await endClip();
      await endClip();
      await endClip();
    }
    expect(live.size).toBe(0);
    for (const { id } of [...messages, ...messages]) await listen(id);
    // Only the last message, which plays now, holds some.
    expect(live.size).toBeLessThanOrEqual(3);
    await endClip();
    await endClip();
    await endClip();
    expect(live.size).toBe(0);
    expect(asked).toHaveLength(20);
  });

  it('are released when a clip arrives after Cancel', async () => {
    let secondsAway = 0;
    premium = () => {
      secondsAway += 1;
      return new Promise((resolve) => setTimeout(() => resolve(clip()), secondsAway * 1000));
    };
    table([{ id: 'a', text: 'x', segments: [dm('One.'), dm('Two.'), dm('Three.')] }]);
    await listen();
    await press('Cancel preparing voice for this message');
    await wait(10_000);
    expect(addressCount).toBeGreaterThan(0);
    expect(live.size).toBe(0);
    expect(playing).toEqual([]);
  });
});

describe('our own server refuses the premium voice (#1941)', () => {
  const quota = () => Response.json({ error: 'Voice quota exceeded' }, { status: 429 });
  const tooFast = () =>
    Response.json({ error: { code: 'RATE_LIMIT_EXCEEDED', message: 'x' } }, { status: 429 });

  it('the minutes are used up: says so on this line and the next one', async () => {
    premium = quota;
    table([
      { id: 'a', text: 'The door creaks open.' },
      { id: 'b', text: 'A cold wind blows.' },
    ]);
    for (const id of ['a', 'b']) {
      await listen(id);
      expect(isPlaying(id)).toBe(true);
      expect(row(id).getByText(USED_UP)).toBeInTheDocument();
    }
    expect(asked).toHaveLength(1);
    expect(toastSpy.mock.calls[0][0].description).toBe(
      'Your premium voice minutes for this month are used up. Using the standard voice.',
    );
  });

  it('too many calls in a minute is not "used up", and premium comes back', async () => {
    premium = tooFast;
    table([{ id: 'a', text: 'The door creaks open.' }]);
    await listen();
    expect(isPlaying()).toBe(true);
    expect(row().getByText(NOT_AVAILABLE)).toBeInTheDocument();
    await endClip();
    await wait(5 * 60_000);
    premium = clip;
    await listen();
    expect(row().queryByText(NOT_AVAILABLE)).toBeNull();
    expect(asked).toHaveLength(2);
  });

  it('a 402 plays the standard voice and says why', async () => {
    premium = () => Response.json({ error: 'x' }, { status: 402 });
    table([{ id: 'a', text: 'The door creaks open.' }]);
    await listen();
    expect(isPlaying()).toBe(true);
    expect(row().getByText(NOT_AVAILABLE)).toBeInTheDocument();
  });

  it.each([402, 404, 429, 500])('the question who speaks gets a %i', async (status) => {
    cast = () => Response.json({ error: 'raw words of the server' }, { status });
    table([{ id: 'a', text: 'x', segments: [says('Come in.')] }]);
    await listen();
    expect(row().getByRole('alert')).toHaveTextContent(CAN_LOAD);
    expect(toastSpy).not.toHaveBeenCalled();
  });
});
