import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { VoiceSegment } from '@/services/voice-routing';

import { readTableSettings, writeTableSettings } from '@/features/settings/table-settings';
import { setNarrationSpeedUser } from '@/services/voice/narration-speed';
import { speakSegment } from '@/services/voice/speech-synthesis-voice';

const line: VoiceSegment = {
  id: 'line',
  type: 'dm',
  text: 'The door opens.',
  character: 'Narrator',
  voiceId: 'narrator',
  voiceName: 'Narrator',
  voiceSettings: { stability: 0.5, similarity_boost: 0.75 },
};

class FakeUtterance {
  rate = 1;
  voice: SpeechSynthesisVoice | undefined;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(public text: string) {}
}

describe('speakSegment narration speed', () => {
  const spoken: FakeUtterance[] = [];

  beforeEach(() => {
    spoken.length = 0;
    window.localStorage.clear();
    setNarrationSpeedUser('user-a');
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    vi.stubGlobal('speechSynthesis', {
      getVoices: () => [],
      cancel: vi.fn(),
      speak: (utterance: FakeUtterance) => {
        spoken.push(utterance);
        utterance.onend?.();
      },
    });
  });

  it('uses rate 1 when no speed is stored', async () => {
    await speakSegment(line);
    expect(spoken[0]?.rate).toBe(1);
  });

  it('uses the stored narration speed as utterance.rate', async () => {
    writeTableSettings('user-a', { ...readTableSettings('user-a'), narrationSpeed: 0.75 });
    await speakSegment(line);
    expect(spoken[0]?.rate).toBe(0.75);
  });
});
