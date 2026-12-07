import { beforeEach, describe, expect, it, vi } from 'vitest';

const generateAudio = vi.fn();

vi.mock('@/services/voice/kokoro-provider', () => ({
  KokoroProvider: {
    generateAudio: (...args: unknown[]) => generateAudio(...args),
  },
}));

import { previewNpcVoice } from '../npc-voice-preview';
import { dismissAiVoiceNotice, reloadVoiceModeStatus } from '../voice-mode-store';

describe('previewNpcVoice', () => {
  beforeEach(() => {
    generateAudio.mockReset();
    window.localStorage.clear();
    window.sessionStorage.clear();
    reloadVoiceModeStatus();
    dismissAiVoiceNotice(); // the player accepted the AI-voice notice earlier
  });

  it('creates the audio element before Kokoro resolves', async () => {
    const order: string[] = [];
    generateAudio.mockImplementation(async () => {
      order.push('generate');
      return { audioUrl: 'blob:hello' };
    });
    class FakeAudio {
      src = '';
      constructor() {
        order.push('audio');
      }
      play(): Promise<void> {
        order.push(this.src ? `play:${this.src}` : 'play');
        return Promise.resolve();
      }
    }
    vi.stubGlobal('Audio', FakeAudio);

    await previewNpcVoice('fena');

    expect(order).toEqual(['audio', 'play', 'generate', 'play:blob:hello']);
    expect(generateAudio).toHaveBeenCalledWith(
      'Hello.',
      { category: 'npc', voiceId: 'fena' },
      expect.objectContaining({ stability: 0.5 }),
    );
  });
});
