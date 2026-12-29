import { irVoice } from '../../../shared/npc-voices';
import { buildVoiceRequestBodies } from '../../../shared/voice-request';
import { ELEVENLABS_MODEL } from '../voice-routing';
import { joinSignals } from './join-signals';
import { PREMIUM_FIRST_BYTE_TIMEOUT_MS } from './voice-prepare';
import { type VoiceProvider, VoiceProviderError, voiceErrorForStatus } from './voice-provider';

import { fetchWithAuth } from '@/infrastructure/api/rest-client';

/**
 * Premium voice: ElevenLabs through the server proxy. Request shape is
 * unchanged from the pre-provider VoiceAudioService; only the error is typed.
 */
export const ElevenLabsProvider: VoiceProvider = {
  id: 'elevenlabs',

  resolveVoiceId(voice) {
    return irVoice(voice.voiceId)?.premium ?? voice.voiceId;
  },

  async generateAudio(text, voice, settings, signal, sessionId) {
    const path = `/v1/ai-proxy/voice/${encodeURIComponent(ElevenLabsProvider.resolveVoiceId(voice))}`;
    // The proxy takes at most VOICE_REQUEST_TEXT_MAX characters per request (#1348),
    // so a longer message goes as several requests, played back as one clip.
    const parts: BlobPart[] = [];
    for (const body of buildVoiceRequestBodies(text, {
      model_id: ELEVENLABS_MODEL,
      voice_settings: settings,
      sessionId,
    })) {
      const deadline = new AbortController();
      const requestSignal = joinSignals(signal, deadline.signal);
      const responsePromise = fetchWithAuth(path, {
        method: 'POST',
        headers: {
          Accept: 'audio/mpeg',
          'Content-Type': 'application/json',
        },
        signal: requestSignal,
        timeoutMs: null,
        retryUnauthorized: false,
        body: JSON.stringify(body),
      });

      const firstByte = responsePromise.then(async (response) => {
        if (!response.ok) {
          const code = await voiceFailureCode(response);
          throw voiceErrorForStatus(response.status, response.statusText, code);
        }

        // Some responses send headers before the first audio bytes.
        if (!response.body) return { bytes: await response.arrayBuffer() };
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) throw new VoiceProviderError('Premium voice returned no audio');
          if (value.byteLength > 0) return { bytes: new Uint8Array(value), reader };
        }
      });

      const { bytes, reader } = await readWithDeadline(firstByte, deadline);
      parts.push(bytes);
      if (reader) {
        try {
          for (;;) {
            const { done, value } = await readWithDeadline(reader.read(), deadline);
            if (done) break;
            parts.push(new Uint8Array(value));
          }
        } finally {
          reader.releaseLock();
        }
      }
    }

    const audioBlob = new Blob(parts, { type: 'audio/mpeg' });
    return { audioBlob, audioUrl: URL.createObjectURL(audioBlob) };
  },
};

function readWithDeadline<T>(read: Promise<T>, controller: AbortController): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new VoiceProviderError('Premium voice stopped sending audio'));
      controller.abort();
    }, PREMIUM_FIRST_BYTE_TIMEOUT_MS);
  });
  return Promise.race([read, timeout]).finally(() => clearTimeout(timer));
}

async function voiceFailureCode(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as { code?: unknown; error?: { code?: unknown } };
    // The rate limiter puts its code inside `error`.
    const code = body.code ?? body.error?.code;
    return typeof code === 'string' ? code : undefined;
  } catch {
    return undefined;
  }
}
