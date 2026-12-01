import { useState, type JSX } from 'react';

import { IR_VOICES, type IrVoiceId } from '../../../../shared/npc-voices';

import { issue1784Api } from '@/services/issue-1784-api';
import { npcVoiceMuteKey, setNpcNarrationMuted } from '@/services/voice/npc-voice-mute';
import { previewNpcVoice } from '@/services/voice/npc-voice-preview';

const NPC_VOICE_IDS = (Object.keys(IR_VOICES) as IrVoiceId[]).filter((id) => id !== 'narrator');

const npcVoiceChoice = (value: string): IrVoiceId =>
  NPC_VOICE_IDS.find((id) => id === value) ?? 'fena';

/**
 * Preview, change, or mute one NPC's voice. Chat parents that could mount this
 * are in other open drafts, so a caller passes the NPC the voice cast returned.
 */
export function NpcVoiceCard({
  campaignId,
  npcId,
  name,
  voiceId,
}: {
  campaignId: string;
  npcId: string;
  name: string;
  voiceId: string;
}): JSX.Element {
  const [current, setCurrent] = useState(voiceId);
  const [muted, setMuted] = useState(() => {
    try {
      return window.localStorage.getItem(npcVoiceMuteKey(campaignId, npcId)) === '1';
    } catch {
      return false;
    }
  });
  const [error, setError] = useState<string | null>(null);

  return (
    <section aria-label={`${name} voice`}>
      <h3>{name}</h3>
      <button type="button" onClick={() => void previewNpcVoice(current)}>
        Preview
      </button>
      <label>
        Voice
        <select
          aria-label={`${name} voice choice`}
          value={npcVoiceChoice(current)}
          onChange={(event) => {
            const next = event.target.value;
            setError(null);
            void issue1784Api
              .setNpcVoice(npcId, next)
              .then((saved) => setCurrent(saved.voice_id))
              .catch(() => setError('Could not change this voice'));
          }}
        >
          {NPC_VOICE_IDS.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </select>
      </label>
      <label>
        <input
          type="checkbox"
          checked={muted}
          onChange={(event) => {
            const next = event.target.checked;
            setMuted(next);
            setNpcNarrationMuted(campaignId, npcId, next);
          }}
        />
        Mute
      </label>
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
