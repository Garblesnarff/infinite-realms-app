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
  const { KokoroProvider } = await import('@/services/voice/kokoro-provider');
  const generated = await KokoroProvider.generateAudio(
    'Hello.',
    { category: 'npc', voiceId },
    previewSettings,
  );
  if (!generated.audioUrl || typeof Audio === 'undefined') return;
  const audio = new Audio(generated.audioUrl);
  await audio.play();
}
