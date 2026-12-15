/**
 * The player shell reads the account plan. Free uses Kokoro and does not post to
 * the metered route. Legend stays on that route. Kokoro is stubbed.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const authPlan = vi.hoisted(() => ({ plan: 'free' as string | null }));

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

vi.mock('@/contexts/AuthContext', () => ({
  useOptionalAuth: () => ({ userPlan: authPlan.plan, userPlanLoading: false }),
}));

vi.mock('@/services/auth/TokenService', async (importOriginal) =>
  (await import('@/test/token-service-mock')).createTokenServiceMock(importOriginal, {
    getAuthHeaders: vi.fn(() => ({ Authorization: 'Bearer jwt' })),
  }),
);

import { KokoroProvider } from '../../services/voice/kokoro-provider';

import { VoiceProvider, useVoiceContext } from '@/contexts/VoiceContext';
import { AiVoiceNotice } from '@/features/game-session/components/chat/message-list/AiVoiceNotice';
import { markAuthReady } from '@/lib/auth-gate';
import { VoiceAudioService } from '@/services/voice/voice-audio-service';
import { reloadVoiceModeStatus, setNarrationAccountPlan } from '@/services/voice/voice-mode-store';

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
  beforeEach(async () => {
    // The previous Listen can finish caching after its assertion returns.
    await new Promise((resolve) => setTimeout(resolve, 0));
    markAuthReady();
    authPlan.plan = 'free';
    window.localStorage.clear();
    window.sessionStorage.clear();
    setNarrationAccountPlan(undefined);
    reloadVoiceModeStatus();
    VoiceAudioService.clearAudioCache();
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
        <AiVoiceNotice />
        <Speaker />
      </VoiceProvider>,
    );

    expect(window.localStorage.getItem('progressive-voice-mode')).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'speak' }));
    });

    expect(KokoroProvider.generateAudio).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));

    await waitFor(() => expect(KokoroProvider.generateAudio).toHaveBeenCalled());
    const urls = vi.mocked(fetch).mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes('/voice-cast'))).toBe(false);
    expect(urls.some((url) => url.includes('/v1/ai-proxy/voice/'))).toBe(false);
  });

  it('keeps Legend on the metered route when no mode is saved', async () => {
    authPlan.plan = 'pro';

    render(
      <VoiceProvider sessionId="session-legend">
        <Speaker />
      </VoiceProvider>,
    );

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
