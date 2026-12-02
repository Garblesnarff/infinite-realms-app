import { beforeEach, describe, expect, it } from 'vitest';

import { setNpcNarrationMuted } from '../voice/npc-voice-mute';
import { VoiceDirector } from '../voice-director';

describe('muted NPC lines are not generated', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('drops a muted NPC after the cast and still speaks the DM line', () => {
    setNpcNarrationMuted('campaign-1', 'npc-mara', true);
    const segments = VoiceDirector.processAISegments([
      { type: 'character', text: 'Halt.', character: 'Mara', npc_id: 'npc-mara', voice_id: 'fena' },
      { type: 'dm', text: 'The gate opens.', voice_id: 'narrator' },
    ]);
    expect(segments.map((segment) => segment.text)).toEqual(['The gate opens.']);
  });
});
