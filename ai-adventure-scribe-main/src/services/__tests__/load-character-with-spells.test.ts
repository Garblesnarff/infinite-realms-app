import { beforeEach, describe, expect, it, vi } from 'vitest';

import { loadCharacterWithSpells } from '../load-character-with-spells';

import { getCharacterSheetHitPoints } from '@/utils/character/character-sheet-hit-points';

const { getCharacter, getCharacterEquipment, getCharacterSpells, convertSpellIdsToFrontend } =
  vi.hoisted(() => ({
    getCharacter: vi.fn(),
    getCharacterEquipment: vi.fn(),
    getCharacterSpells: vi.fn(),
    convertSpellIdsToFrontend: vi.fn((ids: string[]) => ids.map((id) => `frontend-${id}`)),
  }));

vi.mock('@/services/user-data-api', () => ({ userDataApi: { getCharacter } }));
vi.mock('@/services/issue-1784-api', () => ({ issue1784Api: { getCharacterEquipment } }));
vi.mock('../characterSpellApi', () => ({ characterSpellService: { getCharacterSpells } }));
vi.mock('@/utils/spell-id-mapping', () => ({ convertSpellIdsToFrontend }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

describe('loadCharacterWithSpells API spell shape', () => {
  beforeEach(() => {
    getCharacterEquipment.mockResolvedValue([]);
  });

  it('reads the canonical spell identifier from the API record id field', async () => {
    getCharacter.mockResolvedValue({
      id: 'character-id',
      name: 'Seeded Bard',
      race: 'Human',
      class: 'Bard',
      level: 1,
      cantrips: '',
      known_spells: '',
      prepared_spells: '',
      ritual_spells: '',
      spell_slots: JSON.stringify({
        1: { max: 4, current: 3 },
        2: { max: 2, current: 1 },
      }),
      character_stats: [{ charisma: 16 }],
    });
    getCharacterSpells.mockResolvedValue({
      cantrips: [{ id: 'vicious-mockery', name: 'Vicious Mockery', level: 0 }],
      spells: [{ id: 'healing-word', name: 'Healing Word', level: 1 }],
    });

    const result = await loadCharacterWithSpells('character-id');

    expect(convertSpellIdsToFrontend).toHaveBeenNthCalledWith(1, ['vicious-mockery']);
    expect(convertSpellIdsToFrontend).toHaveBeenNthCalledWith(2, ['healing-word']);
    expect(result?.cantrips).toEqual(['frontend-vicious-mockery']);
    expect(result?.knownSpells).toEqual(['frontend-healing-word']);
  });

  it.each([
    // For a cleric the server says what is prepared today, so an empty list is empty (#2327).
    ['Cleric', []],
    ['Wizard', ['frontend-bane']],
  ])('a %s with rows only and nothing listed as prepared', async (className, prepared) => {
    getCharacter.mockResolvedValue({
      id: 'character-id',
      name: 'Rows Only',
      race: 'Human',
      class: className,
      level: 1,
      cantrips: '',
      known_spells: '',
      prepared_spells: '',
      ritual_spells: '',
      character_stats: [{ wisdom: 16, intelligence: 16 }],
    });
    getCharacterSpells.mockResolvedValue({
      cantrips: [],
      spells: [{ id: 'bane', name: 'Bane', level: 1 }],
    });

    const result = await loadCharacterWithSpells('character-id');

    expect(result?.knownSpells).toEqual(['frontend-bane']);
    expect(result?.preparedSpells).toEqual(prepared);
  });

  it('reads the Metamagic options that the hero knows, for a typed cast in a fight (#2261)', async () => {
    getCharacter.mockResolvedValue({
      id: 'character-id',
      name: 'Quick Sorcerer',
      race: 'Human',
      class: 'Sorcerer',
      level: 3,
      personality_notes: JSON.stringify({ traits: [], metamagicOptions: ['quickened'] }),
      character_stats: [{ charisma: 16 }],
    });
    getCharacterSpells.mockResolvedValue({ cantrips: [], spells: [] });

    const result = await loadCharacterWithSpells('character-id');

    expect(result?.metamagicOptions).toEqual(['quickened']);
  });

  it('hydrates stored spell slots without recomputing them', async () => {
    getCharacter.mockResolvedValue({
      id: 'character-id',
      name: 'Stored Wizard',
      race: 'Human',
      class: 'Wizard',
      level: 3,
      cantrips: '',
      known_spells: '',
      prepared_spells: '',
      ritual_spells: '',
      spell_slots: {
        1: { max: 4, current: 3 },
        2: { max: 2, current: 1 },
      },
      character_stats: [{ intelligence: 18 }],
    });
    getCharacterSpells.mockResolvedValue({ cantrips: [], spells: [] });

    const result = await loadCharacterWithSpells('character-id');

    expect(result?.spellSlots).toEqual({
      1: { max: 4, current: 3 },
      2: { max: 2, current: 1 },
    });
  });

  it("keeps a premade's stored hit points on the character the stat bar reads", async () => {
    getCharacter.mockResolvedValue({
      id: 'veteran',
      name: 'The Veteran',
      race: 'Human',
      class: 'Fighter',
      level: 1,
      cantrips: '',
      known_spells: '',
      prepared_spells: '',
      ritual_spells: '',
      character_stats: [
        {
          strength: 16,
          dexterity: 12,
          constitution: 14,
          intelligence: 10,
          wisdom: 13,
          charisma: 10,
          armor_class: 18,
          max_hit_points: 12,
          current_hit_points: 12,
        },
      ],
    });
    getCharacterSpells.mockResolvedValue({ cantrips: [], spells: [] });

    const result = await loadCharacterWithSpells('veteran');

    expect(getCharacterSheetHitPoints(result!)).toEqual({ current: 12, maximum: 12 });
  });
});

describe('loadCharacterWithSpells hit dice (#751 follow-up)', () => {
  beforeEach(() => {
    getCharacterEquipment.mockResolvedValue([]);
    getCharacterSpells.mockResolvedValue({ cantrips: [], spells: [] });
  });

  it('carries the hitDice aggregate from the GET payload onto the loaded character', async () => {
    // The fixture is the shape userDataApi.getCharacter returns in production:
    // normalizeCharacter folds the server's hit_dice rows (total 3, used 1)
    // into this aggregate via aggregateHitDice.
    getCharacter.mockResolvedValue({
      id: 'character-id',
      name: 'Dice Fighter',
      race: 'Human',
      class: 'Fighter',
      level: 3,
      cantrips: '',
      known_spells: '',
      prepared_spells: '',
      ritual_spells: '',
      character_stats: [{ constitution: 14 }],
      hitDice: { total: 3, remaining: 2, type: 'd10' },
    });

    const result = await loadCharacterWithSpells('character-id');

    expect(result?.hitDice).toEqual({ total: 3, remaining: 2, type: 'd10' });
  });

  it('leaves hitDice unset when the GET payload carries none', async () => {
    getCharacter.mockResolvedValue({
      id: 'character-id',
      name: 'Diceless Fighter',
      race: 'Human',
      class: 'Fighter',
      level: 3,
      cantrips: '',
      known_spells: '',
      prepared_spells: '',
      ritual_spells: '',
      character_stats: [{ constitution: 14 }],
    });

    const result = await loadCharacterWithSpells('character-id');

    expect(result?.hitDice).toBeUndefined();
  });

  it('carries class_features so the session sheet can read the GET overlay (#1061)', async () => {
    getCharacter.mockResolvedValue({
      id: 'character-id',
      name: 'Clarice',
      race: 'Human',
      class: 'Paladin',
      level: 3,
      cantrips: '',
      known_spells: '',
      prepared_spells: '',
      ritual_spells: '',
      character_stats: [{ constitution: 14 }],
      class_features: {
        divine_sense: { maxUses: 4, currentUses: 1 },
        lay_on_hands: { maxUses: 15, currentUses: 3 },
      },
    });

    const result = await loadCharacterWithSpells('character-id');

    expect(result?.classFeatures).toEqual({
      divine_sense: { maxUses: 4, currentUses: 1 },
      lay_on_hands: { maxUses: 15, currentUses: 3 },
    });
  });
});

describe('loadCharacterWithSpells inspiration (#1593)', () => {
  const heroRecord = {
    id: 'hero',
    name: 'The Hero',
    race: 'Human',
    class: 'Paladin',
    level: 3,
    cantrips: '',
    known_spells: '',
    prepared_spells: '',
    ritual_spells: '',
    character_stats: [
      {
        strength: 16,
        dexterity: 10,
        constitution: 14,
        intelligence: 8,
        wisdom: 12,
        charisma: 14,
        armor_class: 18,
        max_hit_points: 26,
        current_hit_points: 26,
      },
    ],
  };

  beforeEach(() => {
    getCharacter.mockReset();
    getCharacterEquipment.mockReset().mockResolvedValue([]);
    getCharacterSpells.mockReset().mockResolvedValue({ cantrips: [], spells: [] });
  });

  it('carries inspiration true when the server says true', async () => {
    getCharacter.mockResolvedValue({ ...heroRecord, inspiration: true });

    const result = await loadCharacterWithSpells('hero');

    expect(result?.inspiration).toBe(true);
  });

  it('carries inspiration false when the server says false', async () => {
    getCharacter.mockResolvedValue({ ...heroRecord, inspiration: false });

    const result = await loadCharacterWithSpells('hero');

    expect(result?.inspiration).toBe(false);
  });

  it('treats an absent server value as not held, so the coin is grey and not hidden', async () => {
    getCharacter.mockResolvedValue({ ...heroRecord });

    const result = await loadCharacterWithSpells('hero');

    expect(result?.inspiration).toBe(false);
  });
});
