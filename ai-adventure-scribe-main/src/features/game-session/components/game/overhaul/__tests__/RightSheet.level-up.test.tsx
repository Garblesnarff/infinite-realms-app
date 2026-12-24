import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LEVEL_UP_BODY } from '../../../../../../../shared/test-fixtures/level-up';
import { RightSheet } from '../RightSheet';
import { buildCharacterSheet } from '../useOverhaulViewModel';

import type { Character } from '@/types/character';

const fetchSpy = vi.hoisted(() => vi.fn());
const campaign = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/infrastructure/api/rest-client', () => ({
  fetchWithAuth: fetchSpy,
  SessionExpiredError: class extends Error {},
}));
vi.mock('@/infrastructure/api/request-id-log', () => ({ logServerRequestId: vi.fn() }));
vi.mock('@/lib/auth-gate', () => ({ waitForAuth: vi.fn(async () => undefined) }));
vi.mock('@/contexts/CampaignContext', () => ({
  useCampaign: () => ({ state: { campaign: campaign.current } }),
}));

const hero = (level: number, experience: number, extra: Partial<Character> = {}) =>
  buildCharacterSheet({
    id: 'char-1',
    name: 'Aldric',
    level,
    experience,
    class: { name: 'Fighter' },
    abilityScores: {},
    ...extra,
  } as unknown as Character);

const button = () => screen.queryByRole('button', { name: /level up/i });

describe('Level Up button on the table sheet (#2213)', () => {
  beforeEach(() => {
    campaign.current = null;
    fetchSpy.mockReset();
  });

  it('shows the next threshold above the XP and offers one level', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({ newLevel: 5, hpGained: 10 }),
    });
    const refreshed = vi.fn();
    window.addEventListener('character-state-updated', refreshed);
    render(<RightSheet c={hero(4, 11100)} />);
    expect(screen.getByText('11,100 / 14,000 XP')).toBeInTheDocument();
    expect(screen.getByText('You have the XP for level 5.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Level Up to 5' }));
    await waitFor(() => expect(refreshed).toHaveBeenCalled());
    const [url, init] = fetchSpy.mock.calls.at(-1) as [string, RequestInit];
    expect(url).toContain('/v1/characters/char-1/level-up');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual(LEVEL_UP_BODY);
    window.removeEventListener('character-state-updated', refreshed);
  });

  it.each([
    ['the XP is below the next level', hero(4, 6499), false],
    ['the hero is level 20', hero(20, 400000), false],
    [
      'the hero is multiclass',
      hero(4, 11100, {
        classLevels: [{ className: 'Fighter' }, { className: 'Wizard' }],
      } as unknown as Partial<Character>),
      false,
    ],
    ['a fight is on', hero(4, 11100), true],
  ])('has no button when %s', (_why, c, isInCombat) => {
    render(<RightSheet c={c} isInCombat={isInCombat} />);
    expect(button()).not.toBeInTheDocument();
  });

  it('has no button in a milestone campaign', () => {
    campaign.current = { rules_config: { levelingMode: 'milestone' } };
    render(<RightSheet c={hero(4, 11100)} />);
    expect(button()).not.toBeInTheDocument();
  });

  it('says the choices come later only at a level that owes one', () => {
    const line = 'Ability score, feat, subclass and new spells are chosen later.';
    render(<RightSheet c={hero(4, 11100)} />);
    expect(screen.queryByText(line)).not.toBeInTheDocument();
    render(<RightSheet c={hero(3, 2700)} />);
    expect(screen.getByText(line)).toBeInTheDocument();
  });
});
