import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LEVEL_UP_BODY } from '../../../../../../../shared/test-fixtures/level-up';
import { TableCharacterCard } from '../LeftRail';
import { RightSheet } from '../RightSheet';
import { buildCharacterSheet } from '../useOverhaulViewModel';

import type { Character } from '@/types/character';

const fetchSpy = vi.hoisted(() => vi.fn());
const campaign = vi.hoisted(() => ({ current: null as unknown }));
const toasts = vi.hoisted(() => [] as unknown[]);
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: (shown: unknown) => void toasts.push(shown) }),
}));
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
    // The sheet also reads the owed level choices (#2232), so find the one POST.
    const posts = (fetchSpy.mock.calls as [string, RequestInit][]).filter(
      ([, options]) => options?.method === 'POST',
    );
    expect(posts).toHaveLength(1);
    const [url, init] = posts[0];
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

  it.each([
    ['offers the level choices out of a fight', {}, false, 1],
    ['does not in a fight', {}, true, 0],
    [
      'does not to a hero with two classes',
      { classLevels: [{ className: 'Fighter' }, { className: 'Wizard' }] },
      false,
      0,
    ],
  ])('%s (#2232)', async (_name, extra, isInCombat, reads) => {
    render(
      <RightSheet
        c={hero(4, 2700, extra as unknown as Partial<Character>)}
        isInCombat={isInCombat}
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    const urls = fetchSpy.mock.calls.map(([url]) => String(url));
    expect(urls.filter((url) => url.endsWith('/char-1/level-choices'))).toHaveLength(reads);
  });

  it('says the choices come later only at a level that owes one', () => {
    const line = 'This level gives you a choice. You make it here after you level up.';
    render(<RightSheet c={hero(4, 11100)} />);
    expect(screen.queryByText(line)).not.toBeInTheDocument();
    render(<RightSheet c={hero(3, 2700)} />);
    expect(screen.getByText(line)).toBeInTheDocument();
  });
});

describe('Level Up on the hero card (#2373)', () => {
  beforeEach(() => {
    toasts.length = 0;
    fetchSpy.mockReset();
  });

  it('is on the card when a level is ready, also while the phone card is closed', () => {
    render(<TableCharacterCard character={hero(4, 11100)} canLevelUp />);
    expect(screen.getByText('You have the XP for level 5.')).toBeInTheDocument();
    const levelUp = screen.getByRole('button', { name: 'Level Up to 5' });
    // The rest of the card folds away on a phone; this does not.
    expect(levelUp.closest('.hidden')).toBeNull();
  });

  it.each([
    ['a fight is on or levels come at milestones', hero(4, 11100), false],
    ['the XP is below the next level', hero(4, 6499), true],
  ])('is not there when %s', (_why, character, canLevelUp) => {
    render(<TableCharacterCard character={character} canLevelUp={canLevelUp} />);
    expect(button()).not.toBeInTheDocument();
  });

  it.each([
    ['opens the sheet for the choice of the level', hero(3, 2700), 1],
    ['stays on the card when the level has no choice', hero(4, 11100), 0],
  ])('%s', async (_name, character, opens) => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({ newLevel: character.level + 1, hpGained: 10 }),
    });
    const refreshed = vi.fn();
    window.addEventListener('character-state-updated', refreshed);
    const onOpenSheet = vi.fn();
    render(<TableCharacterCard character={character} canLevelUp onOpenSheet={onOpenSheet} />);
    expect(screen.queryAllByText(/The sheet opens for it/)).toHaveLength(opens);
    fireEvent.click(screen.getByRole('button', { name: /Level Up to/ }));
    await waitFor(() => expect(refreshed).toHaveBeenCalled());
    window.removeEventListener('character-state-updated', refreshed);
    expect(onOpenSheet).toHaveBeenCalledTimes(opens);
  });

  const refuse = (error: string): void => {
    fetchSpy.mockResolvedValue({
      ok: false,
      status: 422,
      headers: new Headers(),
      json: async () => ({ error }),
      text: async () => JSON.stringify({ error }),
    });
  };

  it('reads the hero again when he already took the level on another device', async () => {
    refuse('Not enough XP for the next level');
    const refreshed = vi.fn();
    window.addEventListener('character-state-updated', refreshed);
    render(<TableCharacterCard character={hero(4, 11100)} canLevelUp />);
    fireEvent.click(screen.getByRole('button', { name: 'Level Up to 5' }));
    await waitFor(() => expect(refreshed).toHaveBeenCalledTimes(1));
    window.removeEventListener('character-state-updated', refreshed);
    expect(toasts).toEqual([expect.objectContaining({ title: 'This page showed old numbers' })]);
    expect(screen.queryByText(/422/)).not.toBeInTheDocument();
  });

  it('keeps the words of any other refusal, and reads nothing again', async () => {
    refuse('Finish the fight first');
    const refreshed = vi.fn();
    window.addEventListener('character-state-updated', refreshed);
    render(<TableCharacterCard character={hero(4, 11100)} canLevelUp />);
    fireEvent.click(screen.getByRole('button', { name: 'Level Up to 5' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Finish the fight first');
    window.removeEventListener('character-state-updated', refreshed);
    expect(refreshed).not.toHaveBeenCalled();
    expect(toasts).toEqual([]);
  });
});
