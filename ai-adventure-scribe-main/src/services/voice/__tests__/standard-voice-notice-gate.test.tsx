/**
 * #1941: "Not now" lasts for the session only, and the NPC voice preview waits for the same
 * AI-voice notice before the ~90 MB download.
 *
 * The real Kokoro provider and the real notice gate run here. Only the Web Worker is replaced by
 * a fake that records its LOAD requests. Real AiVoiceNotice, real previewNpcVoice, real store.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const authPlan = vi.hoisted(() => ({ plan: 'free' as string | null }));
vi.mock('@/contexts/AuthContext', () => ({
  useOptionalAuth: () => ({ userPlan: authPlan.plan, userPlanLoading: false }),
}));

import { AiVoiceNotice } from '@/features/game-session/components/chat/message-list/AiVoiceNotice';
import { resetKokoroForTesting } from '@/services/voice/kokoro-provider';
import { previewNpcVoice } from '@/services/voice/npc-voice-preview';
import { VoiceAudioService } from '@/services/voice/voice-audio-service';
import {
  AI_VOICE_NOTICE_KEY,
  NARRATION_ENABLED_KEY,
  declineAiVoiceNotice,
  dismissAiVoiceNotice,
  isAiVoiceNoticeDeclined,
  needsStandardVoiceConsent,
  reloadVoiceModeStatus,
  setNarrationAccountPlan,
} from '@/services/voice/voice-mode-store';

const workerMessages: Array<{ type: string }> = [];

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

const played: string[] = [];
class FakeAudio {
  src = '';
  play = vi.fn(async () => {
    played.push(this.src);
  });
}

const loads = (): number => workerMessages.filter((m) => m.type === 'LOAD').length;

beforeEach(() => {
  workerMessages.length = 0;
  played.length = 0;
  authPlan.plan = 'free';
  window.localStorage.clear();
  window.sessionStorage.clear();
  setNarrationAccountPlan('free');
  reloadVoiceModeStatus();
  VoiceAudioService.clearAudioCache();
  resetKokoroForTesting(createFakeWorker);
  vi.stubGlobal('Audio', FakeAudio);
  URL.createObjectURL = vi.fn(() => 'blob:preview');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('NPC voice preview and the AI-voice notice (#1941)', () => {
  it('shows the notice and downloads nothing on Preview until OK, then previews', async () => {
    render(<AiVoiceNotice />);
    // Accept nothing: the notice is on screen for a free account and Preview is not acceptance.
    await act(async () => previewNpcVoice('fena'));

    expect(loads()).toBe(0);
    expect(played).toEqual([]);
    expect(screen.getByText(/These voices are AI/)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    });
    // OK previews the voice that opened the notice, with no second click.
    await waitFor(() => expect(loads()).toBe(1));
    await waitFor(() => expect(played).toContain('blob:preview'));
  });

  it('does not download on Preview after "Not now", and shows the notice again', async () => {
    render(<AiVoiceNotice />);
    await act(async () => previewNpcVoice('fena'));
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.queryByText(/These voices are AI/)).toBeNull();

    await act(async () => previewNpcVoice('fena'));

    expect(loads()).toBe(0);
    expect(screen.getByText(/These voices are AI/)).toBeInTheDocument();
  });

  it('a Preview on a device that already has the voice needs no notice', async () => {
    window.localStorage.setItem('progressive-voice-standard-engine', JSON.stringify('kokoro'));
    reloadVoiceModeStatus();

    expect(needsStandardVoiceConsent({ previewClick: true })).toBe(false);
  });
});

describe('"Not now" is remembered for the session only (#1941)', () => {
  it('declining stores nothing for good and turns narration off for no one', () => {
    declineAiVoiceNotice();

    expect(isAiVoiceNoticeDeclined()).toBe(true);
    expect(window.localStorage.getItem(AI_VOICE_NOTICE_KEY)).toBeNull();
    expect(window.localStorage.getItem(NARRATION_ENABLED_KEY)).toBeNull();
    // A new session: sessionStorage is empty, the store reloads, the decline is gone.
    window.sessionStorage.clear();
    reloadVoiceModeStatus();
    expect(isAiVoiceNoticeDeclined()).toBe(false);
  });

  it('a Standard line after "Not now" starts no download and asks for the notice again', async () => {
    declineAiVoiceNotice();
    const segment = {
      id: 's1',
      type: 'dm' as const,
      text: 'The door creaks open.',
      character: 'DM',
      voiceId: 'narrator',
      voiceSettings: { stability: 0.5, similarity_boost: 0.75 },
    };

    const result = await VoiceAudioService.generateAudio(segment as never);

    expect(result.error).toBeDefined();
    expect(loads()).toBe(0);
    expect(needsStandardVoiceConsent()).toBe(true);

    dismissAiVoiceNotice(); // OK
    const accepted = await VoiceAudioService.generateAudio({
      ...segment,
      text: 'It opens wider.',
    } as never);
    expect(accepted.error).toBeUndefined();
    expect(loads()).toBe(1);
  });
});
