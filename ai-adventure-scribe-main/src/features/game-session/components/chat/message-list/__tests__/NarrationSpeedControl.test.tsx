import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NarrationSpeedControl } from '../NarrationSpeedControl';

import { PlayerSettings } from '@/features/settings/PlayerSettings';
import { readTableSettings, tableSettingsKey } from '@/features/settings/table-settings';
import { readNarrationSpeed } from '@/services/voice/narration-speed';

const mockUser = { id: 'user-a' as string | null };

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: mockUser.id ? { id: mockUser.id } : null }),
  useOptionalAuth: () => ({ user: mockUser.id ? { id: mockUser.id } : null }),
}));

vi.mock('@/contexts/CampaignContext', () => ({
  useOptionalCampaign: () => ({
    state: { campaign: { id: 'camp-1', difficulty_level: 'hard', rules_config: {} } },
    dispatch: vi.fn(),
  }),
}));

vi.mock('@/services/user-data-api', () => ({
  userDataApi: { updateCampaign: vi.fn(async () => ({})) },
}));

describe('NarrationSpeedControl', () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockUser.id = 'user-a';
  });

  it('writes the Table setting the audio reads', () => {
    render(<NarrationSpeedControl />);

    expect(screen.getByRole('radio', { name: '1×' })).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(screen.getByRole('radio', { name: '1.25×' }));

    expect(readTableSettings('user-a').narrationSpeed).toBe(1.25);
    expect(readNarrationSpeed()).toBe(1.25);
    expect(screen.getByRole('radio', { name: '1.25×' })).toHaveAttribute('aria-checked', 'true');
  });

  it('shows a speed chosen in Table settings, and Table settings show a speed chosen on the row', () => {
    const settings = render(<PlayerSettings />);
    fireEvent.click(screen.getByRole('radio', { name: '0.75×' }));
    expect(readNarrationSpeed()).toBe(0.75);
    settings.unmount();

    const row = render(<NarrationSpeedControl />);
    expect(screen.getByRole('radio', { name: '0.75×' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('radio', { name: '1.25×' }));
    row.unmount();

    render(<PlayerSettings />);
    expect(screen.getByRole('radio', { name: '1.25×' })).toHaveAttribute('aria-checked', 'true');
    expect(
      JSON.parse(window.localStorage.getItem(tableSettingsKey('user-a')) ?? '{}'),
    ).toMatchObject({ narrationSpeed: 1.25 });
  });
});
