import { irVoice } from '../../../shared/npc-voices';

import type { VoiceSegment } from '@/services/voice-routing';

const previewSettings: VoiceSegment['voiceSettings'] = {
  stability: 0.5,
  similarity_boost: 0.75,
};

/** One Kokoro line for this NPC's voice. The click is the gesture that may play it. */
export async function previewNpcVoice(voiceId: string): Promise<void> {
  const voice = irVoice(voiceId);
  if (!voice || voiceId === 'narrator') return;
  if (typeof Audio === 'undefined') return;
  // Created and started in this turn, before the await, so the click still owns playback.
  const audio = new Audio();
  void audio.play().catch(() => undefined);
  const { KokoroProvider } = await import('@/services/voice/kokoro-provider');
  const generated = await KokoroProvider.generateAudio(
    'Hello.',
    { category: 'npc', voiceId },
    previewSettings,
  );
  if (!generated.audioUrl) return;
  audio.src = generated.audioUrl;
  await audio.play();
}
