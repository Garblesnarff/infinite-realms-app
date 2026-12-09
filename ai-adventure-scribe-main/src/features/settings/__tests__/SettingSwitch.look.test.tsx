import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PlayerSettings } from '@/features/settings/PlayerSettings';
import { SETTING_SWITCH_LOOK } from '@/features/settings/SettingSwitch';

const mockUser = { id: 'user-a' as string | null };
const campaign = vi.hoisted(() => ({
  id: 'camp-1' as string | undefined,
  difficulty: 'hard' as string | undefined,
  rules: { levelingMode: 'xp' } as Record<string, unknown>,
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: mockUser.id ? { id: mockUser.id } : null }),
  useOptionalAuth: () => ({ user: mockUser.id ? { id: mockUser.id } : null }),
}));

vi.mock('@/contexts/CampaignContext', () => ({
  useOptionalCampaign: () => ({
    state: {
      campaign: {
        id: campaign.id,
        difficulty_level: campaign.difficulty,
        rules_config: campaign.rules,
      },
    },
    dispatch: vi.fn(),
  }),
}));

vi.mock('@/services/user-data-api', () => ({
  userDataApi: { updateCampaign: vi.fn(async () => ({})) },
}));

const GOLD_ON = ['#f3deb0', '#f59e0b', '#8a6a30'];

describe('SettingSwitch look on PlayerSettings (#1974)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete document.documentElement.dataset.reduceMotion;
    mockUser.id = 'user-a';
    campaign.id = 'camp-1';
    campaign.difficulty = 'hard';
    campaign.rules = { levelingMode: 'xp' };
    document.body.classList.add('ir-table-look');
  });

  it('paints Reduce motion and Show target numbers off when aria-checked is off', () => {
    render(<PlayerSettings />);
    for (const name of ['Reduce motion', 'Show target numbers']) {
      const toggle = screen.getByRole('switch', { name });
      expect(toggle).toHaveAttribute('aria-checked', 'false');
      expect(toggle).toHaveStyle({ backgroundColor: SETTING_SWITCH_LOOK.trackOff });
      const knob = toggle.querySelector('span');
      expect(knob).toHaveStyle({ backgroundColor: SETTING_SWITCH_LOOK.knobOff });
      expect(SETTING_SWITCH_LOOK.knobOff.toLowerCase()).not.toBe('#f3deb0');
      expect(GOLD_ON).not.toContain(SETTING_SWITCH_LOOK.trackOff.toLowerCase());
      expect(GOLD_ON).not.toContain(SETTING_SWITCH_LOOK.knobOff.toLowerCase());
    }
  });

  it('gives Show target numbers one line of help as its description', () => {
    render(<PlayerSettings />);
    const toggle = screen.getByRole('switch', { name: 'Show target numbers' });
    const helpId = toggle.getAttribute('aria-describedby');
    expect(helpId).toBe('setting-target-numbers-help');
    const help = document.getElementById(helpId ?? '');
    expect(help).not.toBeNull();
    expect(help?.textContent).toBe(
      'Shows the DC and AC on checks and attacks. Default for this campaign: off (Hard).',
    );
    expect(help?.textContent?.split('\n').filter((line) => line.trim().length > 0)).toHaveLength(1);
    expect(help).toHaveStyle({ color: SETTING_SWITCH_LOOK.help });
  });

  it('paints Show target numbers brass only after it is turned on', () => {
    render(<PlayerSettings />);
    const toggle = screen.getByRole('switch', { name: 'Show target numbers' });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(toggle).toHaveStyle({ backgroundColor: SETTING_SWITCH_LOOK.trackOn });
    expect(toggle.querySelector('span')).toHaveStyle({
      backgroundColor: SETTING_SWITCH_LOOK.knobOn,
    });
  });
});
