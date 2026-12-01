import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NpcVoiceCard } from '../NpcVoiceCard';

import { issue1784Api } from '@/services/issue-1784-api';
import { npcVoiceMuteKey } from '@/services/voice/npc-voice-mute';
import { previewNpcVoice } from '@/services/voice/npc-voice-preview';

vi.mock('@/services/issue-1784-api', () => ({
  issue1784Api: {
    setNpcVoice: vi.fn(async () => ({ id: 'npc-1', voice_id: 'sam' })),
  },
}));

vi.mock('@/services/voice/npc-voice-preview', () => ({
  previewNpcVoice: vi.fn(async () => undefined),
}));

describe('NpcVoiceCard', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.mocked(previewNpcVoice).mockClear();
    vi.mocked(issue1784Api.setNpcVoice).mockClear();
  });

  it('previews with Kokoro, saves an IR voice, and mutes in this browser', async () => {
    render(<NpcVoiceCard campaignId="campaign-1" npcId="npc-1" name="Mara" voiceId="fena" />);

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(previewNpcVoice).toHaveBeenCalledWith('fena');

    fireEvent.change(screen.getByRole('combobox', { name: 'Mara voice choice' }), {
      target: { value: 'sam' },
    });
    expect(issue1784Api.setNpcVoice).toHaveBeenCalledWith('npc-1', 'sam');

    fireEvent.click(screen.getByRole('checkbox', { name: 'Mute' }));
    expect(window.localStorage.getItem(npcVoiceMuteKey('campaign-1', 'npc-1'))).toBe('1');
  });

  it('opens muted when this browser already muted the NPC', () => {
    window.localStorage.setItem(npcVoiceMuteKey('campaign-1', 'npc-1'), '1');
    render(<NpcVoiceCard campaignId="campaign-1" npcId="npc-1" name="Mara" voiceId="fena" />);
    expect(screen.getByRole('checkbox', { name: 'Mute' })).toBeChecked();
  });

  it('opens unmuted when this browser blocks localStorage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    render(<NpcVoiceCard campaignId="campaign-1" npcId="npc-1" name="Mara" voiceId="fena" />);
    expect(screen.getByRole('checkbox', { name: 'Mute' })).not.toBeChecked();
  });
});
