/**
 * #2136 item 2: the session sheet showed no gold, so a payment could not be seen.
 *
 * Real here: the loader, the refresh hook, the reducer, the view model and the right sheet.
 * Stubbed: the HTTP edge. `gold_pieces` on `GET /v1/characters/:id` after a story payment is
 * proven by story-gold-2136.real-db.test.ts.
 */
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { useReducer } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useCharacterRefreshOnCombatUpdate } from '../use-character-refresh';

import type { Character } from '@/types/character';

import { characterReducer, initialState } from '@/contexts/character/character-reducer';
import { RightSheet } from '@/features/game-session/components/game/overhaul/RightSheet';
import { buildCharacterSheet } from '@/features/game-session/components/game/overhaul/useOverhaulViewModel';
import { loadCharacterWithSpells } from '@/services/load-character-with-spells';

const { getCharacter } = vi.hoisted(() => ({ getCharacter: vi.fn() }));

vi.mock('@/services/user-data-api', () => ({ userDataApi: { getCharacter } }));
vi.mock('@/services/issue-1784-api', () => ({
  issue1784Api: { getCharacterEquipment: vi.fn().mockResolvedValue([]) },
}));
vi.mock('@/services/characterSpellApi', () => ({
  characterSpellService: {
    getCharacterSpells: vi.fn().mockResolvedValue({ cantrips: [], spells: [] }),
  },
}));
vi.mock('@/services/class-features-api', () => ({
  getCharacterClassFeatures: vi.fn().mockResolvedValue({ features: [] }),
  getCharacterSubclass: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/contexts/CampaignContext', () => ({
  useCampaign: () => ({ state: { campaign: null } }),
}));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const HERO_ID = '21362136-0000-4000-8000-000000000002';

const record = (gold?: number): Record<string, unknown> => ({
  id: HERO_ID,
  user_id: 'user-2136',
  name: 'Dulce Penedo',
  race: 'Stone Giant',
  class: 'Barbarian',
  level: 3,
  cantrips: '',
  known_spells: '',
  prepared_spells: '',
  ritual_spells: '',
  character_stats: [{ current_hit_points: 32, max_hit_points: 32, armor_class: 13 }],
  ...(gold === undefined ? {} : { gold_pieces: gold }),
});

async function load(gold?: number): Promise<Character> {
  getCharacter.mockResolvedValue(record(gold));
  const character = await loadCharacterWithSpells(HERO_ID);
  if (!character) throw new Error('the hero did not load');
  return character;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('#2136 the session sheet shows the purse', () => {
  it('shows the gold, and the new gold after the story moves it', async () => {
    const opened = await load(50);
    const { result } = renderHook(() => {
      const [state, dispatch] = useReducer(characterReducer, {
        ...initialState,
        character: opened,
      });
      useCharacterRefreshOnCombatUpdate(HERO_ID, 'user-2136', dispatch);
      return state;
    });
    const sheet = () => (
      <RightSheet c={buildCharacterSheet(result.current.character as Character)} />
    );
    const { rerender } = render(sheet());
    expect(screen.getByText('Gold 50 gp')).toBeInTheDocument();

    getCharacter.mockResolvedValue(record(40));
    await act(async () => {
      window.dispatchEvent(new CustomEvent('character-state-updated'));
    });
    await waitFor(() => expect(result.current.character?.currency?.gp).toBe(40));
    rerender(sheet());

    expect(screen.getByText('Gold 40 gp')).toBeInTheDocument();
  });

  it('shows an empty purse as 0 gp', async () => {
    render(<RightSheet c={buildCharacterSheet(await load(0))} />);
    expect(screen.getByText('Gold 0 gp')).toBeInTheDocument();
  });

  it('writes the purse as one piece of text, spaces included', async () => {
    render(<RightSheet c={buildCharacterSheet(await load(0))} />);
    const gold = screen.getByText('Gold 0 gp');
    expect([...gold.childNodes].map((node) => node.textContent)).toEqual(['Gold 0 gp']);
  });

  it('says what Inspiration is in text on the sheet', async () => {
    render(<RightSheet c={buildCharacterSheet(await load(0))} />);
    expect(screen.getByText(/^Inspiration: the DM gives it for good roleplay/)).toBeVisible();
  });

  it('shows no gold line when the record does not carry the purse', async () => {
    render(<RightSheet c={buildCharacterSheet(await load())} />);
    expect(screen.queryByText(/^Gold \d/)).not.toBeInTheDocument();
  });
});
