/**
 * #2327: a cleric, druid or paladin prepares from the whole class list, on the sheet in the game and
 * on the character page. Real: both sheets, the view model, the spell API client, the class lists.
 * Replaced: the sign-in and the network, which records the request that the server test sends too.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { prepareSpellRequest } from '../../../../../../../shared/test-fixtures/prepared-spell-2327';
import { RightSheetLive } from '../RightSheetLive';

import type * as ViewModel from '../useOverhaulViewModel';
import type { Character } from '@/types/character';

import { CharacterProvider, useCharacter } from '@/contexts/CharacterContext';
import SpellsTab from '@/features/character/components/sheet/tabs/SpellsTab';

const net = vi.hoisted(() => ({
  patches: [] as Array<{ method: string; path: string; body: unknown }>,
  refusal: undefined as string | undefined,
}));
vi.mock('@/contexts/CampaignContext', () => ({
  useCampaign: () => ({ state: { campaign: null } }),
}));
vi.mock('../useOverhaulViewModel', async (original) => {
  const { buildCharacterSheet } = await original<typeof ViewModel>();
  const context = await import('@/contexts/CharacterContext');
  return {
    useOverhaulViewModel: () => ({
      character: buildCharacterSheet(context.useCharacter().state.character as Character),
    }),
  };
});
vi.mock('@/lib/auth-gate', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  waitForAuth: async () => undefined,
}));
vi.mock('@/services/auth/TokenService', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getAccessToken: () => 'token',
}));
vi.mock('@/infrastructure/api/rest-client', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  fetchWithAuth: async (path: string, options: { method?: string; body?: string } = {}) => {
    if (options.method !== 'PATCH') return new Response(JSON.stringify({ owed: [] }));
    net.patches.push({ method: 'PATCH', path, body: JSON.parse(options.body ?? '{}') });
    return net.refusal
      ? new Response(JSON.stringify({ error: net.refusal }), { status: 422 })
      : new Response(JSON.stringify({ prepared: true }));
  },
}));

const ability = (score: number) => ({
  score,
  modifier: Math.floor((score - 10) / 2),
  savingThrow: false,
});
const hero = (className: string, level: number, more: Partial<Character> = {}): Character =>
  ({
    id: 'hero-1',
    name: 'Mira',
    class: { name: className },
    level,
    abilityScores: {
      strength: ability(10),
      dexterity: ability(10),
      constitution: ability(10),
      intelligence: ability(14),
      wisdom: ability(14),
      charisma: ability(14),
    },
    cantrips: [],
    knownSpells: [],
    preparedSpells: [],
    ritualSpells: [],
    skillProficiencies: [],
    toolProficiencies: [],
    savingThrowProficiencies: [],
    languages: [],
    equipment: [],
    ...more,
  }) as unknown as Character;

const Load: React.FC<{ character: Character }> = ({ character }) => {
  const { dispatch } = useCharacter();
  React.useEffect(() => {
    dispatch({ type: 'SET_CHARACTER', payload: character });
  }, [character, dispatch]);
  return null;
};
const openSheet = async (character: Character): Promise<void> => {
  render(
    <CharacterProvider>
      <Load character={character} />
      <RightSheetLive />
    </CharacterProvider>,
  );
  await screen.findByText('Spells');
};
const list = (): HTMLElement => screen.getByRole('region', { name: 'Available Spells' });
const levelsOffered = (): string[] =>
  Array.from(list().querySelectorAll('summary')).map((line) => line.textContent ?? '');

beforeEach(() => {
  net.patches.length = 0;
  net.refusal = undefined;
});

describe('#2327 the class spell list on the sheets', () => {
  it.each([
    { className: 'Cleric', level: 1, levels: [1] },
    { className: 'Cleric', level: 5, levels: [1, 2, 3] },
    { className: 'Druid', level: 3, levels: [1, 2] },
    { className: 'Paladin', level: 2, levels: [1] },
    { className: 'Paladin', level: 5, levels: [1, 2] },
  ])('a $className of level $level sees the levels $levels', async (row) => {
    await openSheet(hero(row.className, row.level));
    expect(levelsOffered().map((line) => Number(/\d/.exec(line)?.[0]))).toEqual(row.levels);
  });

  it.each(['Wizard', 'Bard', 'Sorcerer', 'Warlock', 'Ranger'])(
    'a %s sees only the spells he has',
    async (className) => {
      await openSheet(hero(className, 5, { knownSpells: ['Cure Wounds'], spellSlots: {} }));
      expect(screen.queryByRole('region', { name: 'Prepared spells' })).not.toBeInTheDocument();
      expect(screen.getAllByText('Cure Wounds').length).toBeGreaterThan(0);
      expect(screen.queryByText('Healing Word')).not.toBeInTheDocument();
    },
  );

  it('Prepare sends the request, and the spell can then be cast', async () => {
    await openSheet(hero('Druid', 3, { preparedSpells: ['Animal Friendship'] }));
    expect(screen.getByText('You prepared 1 of 5.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cast Moonbeam' })).not.toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Prepare Moonbeam', hidden: true }));
    });
    expect(net.patches).toEqual([prepareSpellRequest('hero-1', 'moonbeam', true)]);
    const prepared = screen.getByRole('region', { name: 'Prepared spells' });
    expect(within(prepared).getByRole('button', { name: 'Cast Moonbeam' })).toBeInTheDocument();
    expect(screen.getByText('You prepared 2 of 5.')).toBeInTheDocument();
    expect(within(list()).queryByText('Moonbeam')).not.toBeInTheDocument();
  });

  it.each([
    [3, 'To prepare another spell, take a prepared one off first.'],
    [5, 'To prepare another spell, take 3 prepared ones off first.'],
  ])('%i prepared with a limit of 3: the sheet says what must come off', async (count, line) => {
    const spells = ['Bane', 'Command', 'Sanctuary', 'Guiding Bolt', 'Healing Word'].slice(0, count);
    await openSheet(hero('Cleric', 1, { knownSpells: spells, preparedSpells: spells }));
    expect(screen.getByText(`You prepared ${count} of 3.`)).toBeInTheDocument();
    expect(screen.getByText(line)).toBeInTheDocument();
    // None of them went, and each can still be cast.
    for (const name of spells) {
      expect(screen.getByRole('button', { name: `Cast ${name}` })).toBeInTheDocument();
    }
  });

  it('a refusal of the server is on the sheet, and nothing changes', async () => {
    net.refusal = 'Your hero can prepare 5 spells. Take one off the list first.';
    await openSheet(hero('Druid', 3));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Prepare Moonbeam', hidden: true }));
    });
    expect(screen.getByRole('alert')).toHaveTextContent(net.refusal);
    expect(screen.getByText('You prepared 0 of 5.')).toBeInTheDocument();
  });

  it('the action bar list does not hold the spells that are not prepared', async () => {
    const { buildSpellsViewModel } = await import('../spell-view-model');
    const { spells } = buildSpellsViewModel(hero('Cleric', 5, { preparedSpells: ['Bless'] }), {
      spellcastingAbility: 'wisdom',
      spellSlots: {},
    });
    expect(spells.known.map((spell) => spell.name)).toEqual(['Bless']);
    expect(spells.classList?.spells.some((spell) => spell.name === 'Bless')).toBe(false);
  });

  it('the character page has the same list', async () => {
    const changed = vi.fn();
    window.addEventListener('character-state-updated', changed);
    render(<SpellsTab character={hero('Paladin', 5)} onUpdate={vi.fn()} />);
    fireEvent.mouseDown(screen.getByRole('tab', { name: /^Spells/ }), { button: 0 });
    expect(await screen.findByText('You prepared 0 of 4.')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Prepare Bless', hidden: true }));
    });
    expect(net.patches).toEqual([prepareSpellRequest('hero-1', 'bless', true)]);
    await waitFor(() => expect(changed).toHaveBeenCalled());
    window.removeEventListener('character-state-updated', changed);
  });
});
