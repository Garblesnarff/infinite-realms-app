/**
 * The player shell selects in-browser Kokoro when no voice mode is saved, so the
 * first Listen does not post to the metered premium route. Kokoro is stubbed.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../../services/voice/kokoro-provider', () => ({
  resolveStandardEngine: vi.fn(async () => 'kokoro'),
  prepareStandardVoice: vi.fn(),
  KokoroProvider: {
    id: 'kokoro',
    resolveVoiceId: vi.fn(() => 'kokoro-narrator'),
    generateAudio: vi.fn(async () => ({
      audioBlob: new Blob(['wav'], { type: 'audio/wav' }),
      audioUrl: 'blob:kokoro',
    })),
  },
}));

vi.mock('@/services/auth/TokenService', async (importOriginal) =>
  (await import('@/test/token-service-mock')).createTokenServiceMock(importOriginal, {
    getAuthHeaders: vi.fn(() => ({ Authorization: 'Bearer jwt' })),
  }),
);

import { KokoroProvider } from '../../services/voice/kokoro-provider';

import { VoiceProvider, useVoiceContext } from '@/contexts/VoiceContext';
import { markAuthReady } from '@/lib/auth-gate';
import { reloadVoiceModeStatus, setVoiceMode } from '@/services/voice/voice-mode-store';

class FakeAudio {
  src = '';
  volume = 1;
  muted = false;
  paused = false;
  currentTime = 0;
  onended: (() => void) | null = null;
  play = vi.fn(async () => undefined);
  pause = vi.fn();
  load = vi.fn();
  addEventListener = vi.fn();
  removeEventListener = vi.fn();
}

function fetchStub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input);
  const body = JSON.parse(String(init?.body ?? '{}')) as { segments?: Record<string, unknown>[] };
  if (url.includes('/voice-cast')) {
    const cast = (body.segments ?? []).map((segment) => ({
      ...segment,
      npc_id: segment.npc_id ?? null,
      voice_id: null,
      voice_muted: false,
    }));
    return Promise.resolve(
      new Response(JSON.stringify(cast), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  }
  return Promise.resolve(
    new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { 'content-type': 'audio/mpeg' },
    }),
  );
}

const Speaker: React.FC = () => {
  const { playMessage } = useVoiceContext();
  return (
    <button type="button" onClick={() => playMessage('message-1', 'The torch flickers.')}>
      speak
    </button>
  );
};

describe('VoiceProvider free narration default', () => {
  beforeEach(() => {
    markAuthReady();
    window.localStorage.clear();
    window.sessionStorage.clear();
    reloadVoiceModeStatus();
    vi.stubGlobal('fetch', vi.fn(fetchStub));
    vi.stubGlobal('Audio', FakeAudio);
    URL.createObjectURL = vi.fn(() => 'blob:http://localhost/audio');
    URL.revokeObjectURL = vi.fn();
    vi.mocked(KokoroProvider.generateAudio).mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('speaks with Kokoro and does not call the premium route when no mode is saved', async () => {
    render(
      <VoiceProvider sessionId="session-free">
        <Speaker />
      </VoiceProvider>,
    );

    expect(window.localStorage.getItem('progressive-voice-mode')).toBe('"standard"');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'speak' }));
    });

    await waitFor(() => expect(KokoroProvider.generateAudio).toHaveBeenCalled());
    const urls = vi.mocked(fetch).mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes('/voice-cast'))).toBe(true);
    expect(urls.some((url) => url.includes('/v1/ai-proxy/voice/'))).toBe(false);
  });

  it('leaves an explicit premium choice on the metered route', async () => {
    setVoiceMode('premium');

    render(
      <VoiceProvider sessionId="session-premium">
        <Speaker />
      </VoiceProvider>,
    );

    expect(window.localStorage.getItem('progressive-voice-mode')).toBe('"premium"');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'speak' }));
    });

    await waitFor(() =>
      expect(
        vi.mocked(fetch).mock.calls.some((call) => String(call[0]).includes('/v1/ai-proxy/voice/')),
      ).toBe(true),
    );
    expect(KokoroProvider.generateAudio).not.toHaveBeenCalled();
  });
});
