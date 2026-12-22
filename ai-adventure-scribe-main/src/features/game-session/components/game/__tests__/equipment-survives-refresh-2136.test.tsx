/**
 * #2136: the sheet said "Equipment unavailable" three times while the hero carried an axe.
 *
 * Every engine event refetches the character, and the loader leaves `inventory` unset when the
 * equipment request alone fails. The refresh then replaced the hero and lost gear that was
 * already on the sheet.
 *
 * Real here: the template mapper, the premade seeder, the loader, the refresh hook, the reducer,
 * the view model and the right sheet. Stubbed: the HTTP edge. The hero follows The Gardener's
 * Heir's Dulce Penedo (Barbarian 3 with a greataxe).
 */
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { useReducer } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useCharacterRefreshOnCombatUpdate } from '../use-character-refresh';

import type { CharacterState } from '@/contexts/character/types';
import type { Issue1784EquipmentRow } from '@/services/issue-1784-api';
import type { Character } from '@/types/character';
import type { RenderHookResult } from '@testing-library/react';

import { characterReducer, initialState } from '@/contexts/character/character-reducer';
import { RightSheet } from '@/features/game-session/components/game/overhaul/RightSheet';
import { buildCharacterSheet } from '@/features/game-session/components/game/overhaul/useOverhaulViewModel';
import { mapTemplateRow } from '@/hooks/use-starter-character-templates';
import { buildStarterCharacterSeed } from '@/services/character/starter-character-seeding';
import { loadCharacterWithSpells } from '@/services/load-character-with-spells';

const { getCharacter, getCharacterEquipment } = vi.hoisted(() => ({
  getCharacter: vi.fn(),
  getCharacterEquipment: vi.fn(),
}));

vi.mock('@/services/user-data-api', () => ({ userDataApi: { getCharacter } }));
vi.mock('@/services/issue-1784-api', () => ({ issue1784Api: { getCharacterEquipment } }));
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

const HERO_ID = '21362136-0000-4000-8000-000000000001';

const dulceRow: Record<string, unknown> = {
  id: '2136-dulce-penedo',
  starter_campaign_id: 'the-gardeners-heir',
  template_key: 'dulce-penedo',
  name: 'Dulce Penedo',
  tagline: 'Quit the Bloomhouse blades the night they caged the saplings',
  race: 'Stone Giant',
  subrace: null,
  class: 'Barbarian',
  subclass: 'Path of the Berserker',
  background: 'Soldier',
  level: 3,
  ability_scores: {
    strength: 17,
    dexterity: 13,
    constitution: 15,
    intelligence: 8,
    wisdom: 12,
    charisma: 10,
  },
  personality: { traits: [], ideals: [], bonds: [], flaws: [] },
  skills: ['athletics', 'intimidation', 'animal_handling', 'perception'],
  languages: ['Common', 'Giant'],
  equipment: ['greataxe', 'handaxe', 'handaxe', "explorer's pack", 'Bloomhouse armband'],
  adapted_backstory: null,
  campaign_hook: null,
  portrait_url: null,
  card_image_url: null,
  portrait_prompt: null,
  display_order: 1,
};

const seed = buildStarterCharacterSeed(
  mapTemplateRow(dulceRow),
  '21362136-0000-4000-8000-00000000000c',
);

const equipmentRows = (
  seed.equipment as Array<{
    item_name: string;
    item_type: string;
    quantity: number;
    equipped: boolean;
  }>
).map(
  (record, index): Issue1784EquipmentRow => ({
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    character_id: HERO_ID,
    item_name: record.item_name,
    item_type: record.item_type,
    quantity: record.quantity,
    equipped: record.equipped,
    is_magic: false,
    magic_bonus: 0,
    magic_properties: null,
    requires_attunement: false,
    is_attuned: false,
    attunement_requirements: null,
    magic_item_type: null,
    magic_item_rarity: 'common',
    magic_effects: null,
  }),
);

/** The `GET /v1/characters/:id` record, with the HP the engine holds at that moment. */
function characterRecord(hitPoints: number, id = HERO_ID): Record<string, unknown> {
  return {
    id,
    user_id: 'user-2136',
    name: seed.name,
    race: seed.race,
    subrace: seed.subrace,
    class: seed.class,
    level: seed.level,
    background: seed.background,
    skill_proficiencies: seed.skill_proficiencies,
    languages: seed.languages,
    cantrips: '',
    known_spells: '',
    prepared_spells: '',
    ritual_spells: '',
    experience_points: 0,
    character_stats: [
      {
        ...(seed.stats as Record<string, number>),
        current_hit_points: hitPoints,
        max_hit_points: 32,
        armor_class: 13,
      },
    ],
  };
}

async function load(id = HERO_ID): Promise<Character> {
  const character = await loadCharacterWithSpells(id);
  if (!character) throw new Error('the hero did not load');
  return character;
}

function mountRefresh(opened: Character): RenderHookResult<CharacterState, unknown> {
  return renderHook(() => {
    const [state, dispatch] = useReducer(characterReducer, {
      ...initialState,
      character: opened,
    });
    useCharacterRefreshOnCombatUpdate(HERO_ID, 'user-2136', dispatch);
    return state;
  });
}

const engineEvent = (): Promise<void> =>
  act(async () => {
    window.dispatchEvent(new CustomEvent('combat-state-updated'));
  });

beforeEach(() => {
  vi.clearAllMocks();
  getCharacter.mockResolvedValue(characterRecord(32));
  getCharacterEquipment.mockResolvedValue(equipmentRows);
});

describe('#2136 the axe stays on the sheet when a refresh cannot read the equipment', () => {
  it('keeps the gear and still takes the new hit points', async () => {
    const { result } = mountRefresh(await load());
    const before = buildCharacterSheet(result.current.character as Character);
    expect(before.attacks.map((attack) => attack.name)).toContain('Greataxe');

    getCharacter.mockResolvedValue(characterRecord(27));
    getCharacterEquipment.mockRejectedValue(new Error('Too many requests'));
    await engineEvent();
    await waitFor(() =>
      expect(buildCharacterSheet(result.current.character as Character).hpCurrent).toBe(27),
    );

    const sheet = buildCharacterSheet(result.current.character as Character);
    expect(sheet.attacks).toEqual(before.attacks);
    render(<RightSheet c={sheet} />);
    expect(screen.queryByText('Equipment unavailable')).not.toBeInTheDocument();
  });

  it('takes the server list again when the next refresh can read it', async () => {
    const { result } = mountRefresh(await load());
    getCharacterEquipment.mockRejectedValueOnce(new Error('Too many requests'));
    await engineEvent();

    getCharacterEquipment.mockResolvedValue([]);
    await engineEvent();

    await waitFor(() => expect(result.current.character?.inventory).toEqual([]));
  });

  it("does not give one hero's gear to another hero", async () => {
    const dulce = await load();
    getCharacter.mockResolvedValue(characterRecord(20, 'another-hero'));
    getCharacterEquipment.mockRejectedValue(new Error('Too many requests'));
    const other = await load('another-hero');

    const next = characterReducer(
      { ...initialState, character: dulce },
      { type: 'SET_CHARACTER', payload: other },
    );

    expect(next.character?.inventory).toBeUndefined();
  });
});
