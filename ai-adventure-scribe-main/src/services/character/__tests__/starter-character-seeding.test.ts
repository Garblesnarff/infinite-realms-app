/* eslint-disable max-lines */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  apprenticeLevel2SpellLists,
  apprenticeSpellLists,
} from '../../../../shared/test-fixtures/apprentice-spell-lists';
import { herbalistSpellLists } from '../../../../shared/test-fixtures/prepared-caster-spell-lists';
import {
  buildStarterCharacterSeed,
  buildStarterSpellSeed,
  getStarterSpellQuotas,
  getAbilityScores,
  transformStarterInventory,
  transformStarterEquipment,
} from '../starter-character-seeding';

import type { StarterCharacterTemplateLike, StarterSpellSeed } from '../starter-character-seeding';

import { getPactMagicProgression, getSpellSlotsByLevel } from '@/data/spellcastingFeatures';
import { getSpellById, getSrdClassSpells } from '@/data/spells/api';
import { mapTemplateRow } from '@/hooks/use-starter-character-templates';
import logger from '@/lib/logger';
import { userDataApi } from '@/services/user-data-api';
import { prepareCharacterPayload } from '@/services/user-data-payload-helpers';

vi.mock('@/lib/logger', () => ({
  default: {
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock('@/services/user-data-api', () => ({
  userDataApi: {
    reportClientFailure: vi.fn(),
  },
}));

const clericTemplate = {
  name: 'The Faithful',
  race: 'Human',
  class: 'Cleric',
  level: 1,
  ability_scores: {
    strength: 14,
    dexterity: 10,
    constitution: 14,
    intelligence: 10,
    wisdom: 18,
    charisma: 12,
  },
  equipment: ['mace', 'scale mail', 'shield', 'an item not in the SRD'],
  skills: ['insight'],
  languages: ['Common'],
  portrait_url: '/images/the-faithful.png',
  card_image_url: '/images/the-faithful-card.png',
};

const academyTemplates = [
  {
    name: 'The Apprentice',
    race: 'Human',
    class: 'Wizard',
    background: 'Sage',
    level: 1,
    ability_scores: { STR: 8, DEX: 12, CON: 12, INT: 16, WIS: 12, CHA: 10 },
    skills: ['Arcana', 'History', 'Investigation', 'Insight'],
    languages: [],
    equipment: [],
  },
  {
    name: 'The Kitchen Hand',
    race: 'Halfling',
    class: 'Rogue',
    background: 'Urchin',
    level: 1,
    ability_scores: { STR: 8, DEX: 16, CON: 12, INT: 12, WIS: 10, CHA: 14 },
    skills: ['Stealth', 'Sleight of Hand', 'Acrobatics', 'Perception'],
    languages: [],
    equipment: [],
  },
  {
    name: 'The Gourmand',
    race: 'Dwarf',
    class: 'Fighter',
    background: 'Folk Hero',
    level: 1,
    ability_scores: { STR: 16, DEX: 12, CON: 16, INT: 8, WIS: 10, CHA: 10 },
    skills: ['Athletics', 'Survival', 'Intimidation', 'Perception'],
    languages: [],
    equipment: [],
  },
  {
    name: 'The Herbalist',
    race: 'Half-Elf',
    class: 'Druid',
    background: 'Hermit',
    level: 1,
    ability_scores: { STR: 10, DEX: 12, CON: 12, INT: 12, WIS: 16, CHA: 12 },
    skills: ['Nature', 'Medicine', 'Survival', 'Perception'],
    languages: [],
    equipment: [],
  },
  {
    name: 'The Sous Chef',
    race: 'Tiefling',
    class: 'Sorcerer',
    background: 'Entertainer',
    level: 1,
    ability_scores: { STR: 8, DEX: 12, CON: 14, INT: 10, WIS: 10, CHA: 16 },
    skills: ['Arcana', 'Persuasion', 'Deception', 'Performance'],
    languages: [],
    equipment: [],
  },
] as const;

describe('starter-character-seeding', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each(academyTemplates)(
    'normalizes the real uppercase Academy template shape for $name',
    (template) => {
      const seed = buildStarterCharacterSeed(
        template as unknown as StarterCharacterTemplateLike,
        'academy-of-arcane-gastronomy',
      );

      expect(seed.stats).toMatchObject({
        strength: template.ability_scores.STR,
        dexterity: template.ability_scores.DEX,
        constitution: template.ability_scores.CON,
        intelligence: template.ability_scores.INT,
        wisdom: template.ability_scores.WIS,
        charisma: template.ability_scores.CHA,
      });
      expect(seed.stats).not.toHaveProperty('STR');
      expect(seed.stats).not.toHaveProperty('INT');
    },
  );

  it('produces identical seeded ability scores from both template entry paths', () => {
    const rawTemplate = academyTemplates[0] as unknown as StarterCharacterTemplateLike;
    const mappedTemplate = mapTemplateRow({
      ...rawTemplate,
      id: 'template-1',
      starter_campaign_id: 'academy-of-arcane-gastronomy',
      template_key: 'the-apprentice',
    });

    expect(buildStarterCharacterSeed(rawTemplate, 'academy').stats).toMatchObject(
      buildStarterCharacterSeed(
        mappedTemplate as unknown as StarterCharacterTemplateLike,
        'academy',
      ).stats as Record<string, unknown>,
    );
  });

  it('preserves authored spell preferences when mapping a template row', () => {
    const mappedTemplate = mapTemplateRow({
      ...academyTemplates[0],
      id: 'template-1',
      starter_campaign_id: 'academy-of-arcane-gastronomy',
      template_key: 'the-apprentice',
      spells: { knownSpells: ['shield'], preparedSpells: ['shield'] },
    });

    expect(mappedTemplate.spells).toEqual({
      knownSpells: ['shield'],
      preparedSpells: ['shield'],
    });
  });

  it('seeds identical create-payloads whether template.spells is null or undefined', () => {
    const templateNull = {
      ...clericTemplate,
      spells: null,
    };
    const templateUndefined = {
      ...clericTemplate,
      spells: undefined,
    };

    const payloadNull = buildStarterCharacterSeed(templateNull, 'campaign-id');
    const payloadUndefined = buildStarterCharacterSeed(templateUndefined, 'campaign-id');

    expect(payloadNull).toEqual(payloadUndefined);
  });

  it('normalizes full ability names without regard to casing', () => {
    expect(
      getAbilityScores({
        ...academyTemplates[0],
        ability_scores: {
          sTrEnGtH: 8,
          DeXtErItY: 12,
          CoNsTiTuTiOn: 12,
          InTeLlIgEnCe: 16,
          WiSdOm: 12,
          ChArIsMa: 10,
        },
      } as unknown as StarterCharacterTemplateLike),
    ).toEqual({
      strength: 8,
      dexterity: 12,
      constitution: 12,
      intelligence: 16,
      wisdom: 12,
      charisma: 10,
    });
  });

  it('logs, reports telemetry, and throws for an unrecognized ability score key', () => {
    const template = {
      ...academyTemplates[0],
      ability_scores: { ...academyTemplates[0].ability_scores, LUCK: 18 },
    } as unknown as StarterCharacterTemplateLike;

    expect(() => buildStarterCharacterSeed(template, 'academy-of-arcane-gastronomy')).toThrow(
      'Unrecognized ability score key "LUCK"',
    );
    expect(logger.error).toHaveBeenCalledWith(
      '[AbilityScoreNormalization] Invalid starter ability scores',
      expect.objectContaining({
        templateName: 'The Apprentice',
        key: 'LUCK',
        keys: expect.arrayContaining(['STR', 'INT', 'LUCK']),
      }),
    );
    expect(userDataApi.reportClientFailure).toHaveBeenCalledWith(
      'invalid_ability_score_key',
      undefined,
      expect.stringContaining('LUCK'),
    );
  });

  it('transforms known equipment and preserves campaign items as trinket records', () => {
    const equipment = transformStarterEquipment([
      'mace',
      'mace',
      { name: 'an item not in the SRD', description: 'A keepsake from the campaign.' },
    ]);

    expect(equipment).toEqual([
      { item_name: 'Mace', item_type: 'weapon', quantity: 2, equipped: true },
      {
        item_name: 'an item not in the SRD',
        item_type: 'trinket',
        quantity: 1,
        equipped: false,
        weight: 0,
        description: 'A keepsake from the campaign.',
      },
    ]);
    expect(
      transformStarterInventory([
        { name: 'an item not in the SRD', description: 'A keepsake from the campaign.' },
      ]),
    ).toEqual([
      {
        name: 'an item not in the SRD',
        item_type: 'trinket',
        quantity: 1,
        weight: 0,
        description: 'A keepsake from the campaign.',
        is_equipped: false,
      },
    ]);
  });

  it('resolves SRD names across case, pluralization, punctuation, and aliases', () => {
    const equipment = transformStarterEquipment([
      'HANDAXES',
      'priest’s pack',
      'lute',
      'holy symbol',
    ]);

    expect(equipment.map((item) => item.item_name)).toEqual([
      'Handaxe',
      "Priest's Pack",
      'Lute',
      'Amulet',
    ]);
    expect(equipment.every((item) => item.item_type !== 'custom')).toBe(true);
  });

  it('grants arrows and the SRD quiver for the quiver-with-arrows bundle', () => {
    expect(transformStarterEquipment(['quiver with 20 arrows'])).toEqual([
      { item_name: 'Arrows (20)', item_type: 'gear', quantity: 20, equipped: false },
      { item_name: 'Quiver', item_type: 'gear', quantity: 1, equipped: false },
    ]);
  });

  it('seeds the bolt bundle at 20 with its case', () => {
    expect(transformStarterEquipment(['case with 20 crossbow bolts'])).toEqual([
      { item_name: 'Crossbow Bolts (20)', item_type: 'gear', quantity: 20, equipped: false },
      { item_name: 'Case, crossbow bolt', item_type: 'gear', quantity: 1, equipped: false },
    ]);
  });

  it('seeds 20 arrows for the Longbow + quiver template (#1096)', () => {
    expect(transformStarterEquipment(['Longbow', 'quiver with 20 arrows'])).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          item_name: 'Longbow',
          item_type: 'weapon',
          quantity: 1,
          equipped: true,
        }),
        expect.objectContaining({ item_name: 'Arrows (20)', quantity: 20 }),
        expect.objectContaining({ item_name: 'Quiver', quantity: 1 }),
      ]),
    );
  });

  it('accepts an object entry with an explicit quantity', () => {
    expect(transformStarterEquipment([{ name: 'Arrow', quantity: 20 }])).toEqual([
      { item_name: 'Arrow', item_type: 'gear', quantity: 20, equipped: false },
    ]);
    // An explicit quantity wins over the bundle count.
    expect(transformStarterEquipment([{ name: 'Arrows (20)', quantity: 5 }])).toEqual([
      { item_name: 'Arrows (20)', item_type: 'gear', quantity: 5, equipped: false },
    ]);
    // A non-positive quantity is not a count; the bundle rule still applies.
    expect(transformStarterEquipment([{ name: 'Arrows (20)', quantity: 0 }])).toEqual([
      { item_name: 'Arrows (20)', item_type: 'gear', quantity: 20, equipped: false },
    ]);
    expect(transformStarterEquipment([{ name: 'an item not in the SRD', quantity: 3 }])).toEqual([
      {
        item_name: 'an item not in the SRD',
        item_type: 'trinket',
        quantity: 3,
        equipped: false,
        weight: 0,
        description: 'A campaign-specific item from the starter template: an item not in the SRD.',
      },
    ]);
    expect(transformStarterInventory([{ name: 'an item not in the SRD', quantity: 3 }])).toEqual([
      {
        name: 'an item not in the SRD',
        item_type: 'trinket',
        quantity: 3,
        weight: 0,
        description: 'A campaign-specific item from the starter template: an item not in the SRD.',
        is_equipped: false,
      },
    ]);
  });

  it('uses class data for Cleric cantrips and WIS-based preparation', () => {
    const spells = buildStarterSpellSeed(clericTemplate);

    expect(spells.cantrips).toHaveLength(3);
    expect(spells.knownSpells).toHaveLength(0);
    expect(spells.preparedSpells).toHaveLength(5);
    expect(spells.cantrips.every((id) => id.length > 0)).toBe(true);
  });

  it('keeps the Wizard spellbook quota separate from the prepared quota', () => {
    const template = {
      ...clericTemplate,
      class: 'Wizard',
      ability_scores: { ...clericTemplate.ability_scores, intelligence: 16 },
    };
    const spells = buildStarterSpellSeed(template);

    expect(getStarterSpellQuotas('Wizard', 1, { intelligence: 16 })).toEqual({
      known: 6,
      prepared: 4,
    });
    expect(spells.knownSpells).toHaveLength(6);
    expect(spells.preparedSpells).toHaveLength(4);
    expect(spells.preparedSpells.every((id) => spells.knownSpells.includes(id))).toBe(true);
  });

  it('uses the SRD fixed known progression for known-spell casters', () => {
    expect(getStarterSpellQuotas('Bard', 1, { charisma: 16 })).toEqual({
      known: 4,
      prepared: 0,
    });
    expect(getStarterSpellQuotas('Sorcerer', 1, { charisma: 16 })).toEqual({
      known: 2,
      prepared: 0,
    });
    expect(getStarterSpellQuotas('Warlock', 1, { charisma: 16 })).toEqual({
      known: 2,
      prepared: 0,
    });
    expect(getStarterSpellQuotas('Paladin', 1, { charisma: 18 })).toEqual({
      known: 0,
      prepared: 0,
    });
    expect(getStarterSpellQuotas('Paladin', 2, { charisma: 18 })).toEqual({
      known: 0,
      prepared: 5,
    });
    expect(getStarterSpellQuotas('Ranger', 2, { wisdom: 16 })).toEqual({
      known: 2,
      prepared: 0,
    });
    expect(getStarterSpellQuotas('Ranger', 4, { wisdom: 16 })).toEqual({
      known: 3,
      prepared: 0,
    });
    expect(getStarterSpellQuotas('Ranger', 20, { wisdom: 16 })).toEqual({
      known: 11,
      prepared: 0,
    });
  });

  it('resolves authored spell names to ids and skips unknown/off-class names', () => {
    const seed = buildStarterSpellSeed({
      ...clericTemplate,
      class: 'Warlock',
      spells: { knownSpells: ['Arms of Hadar', 'Definitely Not A Spell', 'Cure Wounds'] },
    });
    const fallbackSeed = buildStarterSpellSeed({ ...clericTemplate, class: 'Warlock' });

    expect(seed.knownSpells[0]).toBe('arms-of-hadar');
    expect(seed.knownSpells).toHaveLength(fallbackSeed.knownSpells.length);
    expect(seed.knownSpells).not.toContain('cure-wounds');
    expect(logger.warn).toHaveBeenCalled();
  });

  it('uses an authored class spell before filling the remainder from SRD defaults', () => {
    const seed = buildStarterSpellSeed({
      ...clericTemplate,
      class: 'Warlock',
      spells: { knownSpells: ['arms-of-hadar'] },
    });
    const fallbackSeed = buildStarterSpellSeed({ ...clericTemplate, class: 'Warlock' });

    expect(seed.knownSpells).toEqual(['arms-of-hadar', expect.any(String)]);
    expect(fallbackSeed.knownSpells).not.toContain('arms-of-hadar');
  });

  it.each([['Cleric'], ['Fighter']])(
    'sends no HP for a level-1 %s; the server computes it (#620)',
    (characterClass) => {
      const seed = buildStarterCharacterSeed(
        { ...clericTemplate, class: characterClass },
        'campaign-id',
      );

      const stats = seed.stats as Record<string, unknown>;
      expect(stats).not.toHaveProperty('max_hit_points');
      expect(stats).not.toHaveProperty('current_hit_points');
    },
  );

  it('sets both portrait fields and the server-facing spell/equipment fields', () => {
    const seed = buildStarterCharacterSeed(clericTemplate, 'campaign-id');

    expect(seed.image_url).toBe('/images/the-faithful.png');
    expect(seed.avatar_url).toBe('/images/the-faithful.png');
    expect(seed.background_image).toBe('/images/the-faithful-card.png');
    expect(seed.cantrips).toBeTruthy();
    expect(seed.known_spells).toBe('');
    expect(seed.prepared_spells).toBeTruthy();
    expect(seed.equipment).toEqual(
      expect.arrayContaining([expect.objectContaining({ item_name: 'Mace', item_type: 'weapon' })]),
    );
  });

  it('sends no armour class; the server derives it from the equipment (#620)', () => {
    // #1858: The Faithful shipped at AC 10 in Scale Mail and a Shield because
    // the seeder sent 10 + DEX. The seeder no longer sends AC at all — the
    // server computes it from the equipment rows in the same payload.
    const seed = buildStarterCharacterSeed(clericTemplate, 'campaign-id');
    const stats = seed.stats as Record<string, unknown>;

    expect(stats).not.toHaveProperty('armor_class');
    expect(seed.equipment).toEqual(
      expect.arrayContaining([expect.objectContaining({ item_name: 'Scale Mail' })]),
    );
  });

  it('sends no armour class for a template that carries no armour either (#620)', () => {
    const seed = buildStarterCharacterSeed(
      {
        ...clericTemplate,
        equipment: ['mace'],
        ability_scores: { ...clericTemplate.ability_scores, dexterity: 16 },
      },
      'campaign-id',
    );
    const stats = seed.stats as Record<string, unknown>;

    expect(stats).not.toHaveProperty('armor_class');
  });

  it('keeps both starter creation call sites on the shared helper', () => {
    // #89 moved the page call site from the retired selection page to the
    // campaign detail page; the hook call site is unchanged. The detail
    // page imports sibling helpers from the same module, so its import
    // assertion allows other names in the braces — the call count stays 1.
    const page = readFileSync(resolve(process.cwd(), 'src/pages/CampaignDetailPage.tsx'), 'utf8');
    const hook = readFileSync(
      resolve(process.cwd(), 'src/features/campaign/hooks/use-character-selection.ts'),
      'utf8',
    );

    expect(page).toMatch(
      /import \{[^}]*seedStarterCharacter[^}]*\} from .*starter-character-seeding/,
    );
    expect(hook).toMatch(/import \{ seedStarterCharacter \} from .*starter-character-seeding/);
    expect(page.match(/seedStarterCharacter\(/g)).toHaveLength(1);
    expect(hook.match(/seedStarterCharacter\(/g)).toHaveLength(1);
  });

  describe('starter spell_slots wire shape (#2459, #617)', () => {
    it('emits no spell_slots key for a level-1 wizard premade (#617: legacy JSONB no longer written)', () => {
      // The Apprentice (academyTemplates[0]) is a level-1 Wizard.
      const seed = buildStarterCharacterSeed(
        academyTemplates[0] as unknown as StarterCharacterTemplateLike,
        'academy-of-arcane-gastronomy',
      );

      expect(seed.spell_slots).toBeUndefined();
    });

    it('emits no spell_slots key for a non-caster premade', () => {
      const seed = buildStarterCharacterSeed(
        { ...academyTemplates[0], class: 'Fighter' } as unknown as StarterCharacterTemplateLike,
        'academy-of-arcane-gastronomy',
      );

      expect(seed).not.toHaveProperty('spell_slots');
    });
  });

  // The heroes of the #217 gate tests were made before the starter spell order (#1025), so their
  // lists go in as authored ones here. What this pins is the wire form that the seeder writes.
  const asAuthored = (lists: Record<string, string>) => ({
    cantrips: lists.cantrips.split(', '),
    knownSpells: lists.known_spells.split(', ').filter(Boolean),
    preparedSpells: lists.prepared_spells.split(', '),
  });

  it("emits The Apprentice's cantrips, spellbook and prepared list exactly as the #217 gate tests seed them", () => {
    const seed = buildStarterCharacterSeed(
      {
        ...academyTemplates[0],
        spells: asAuthored(apprenticeSpellLists),
      } as unknown as StarterCharacterTemplateLike,
      'academy-of-arcane-gastronomy',
    );

    expect({
      cantrips: seed.cantrips,
      known_spells: seed.known_spells,
      prepared_spells: seed.prepared_spells,
    }).toEqual(apprenticeSpellLists);

    const level2 = buildStarterCharacterSeed(
      {
        ...academyTemplates[0],
        level: 2,
        spells: asAuthored(apprenticeLevel2SpellLists),
      } as unknown as StarterCharacterTemplateLike,
      'academy-of-arcane-gastronomy',
    );
    expect({
      cantrips: level2.cantrips,
      known_spells: level2.known_spells,
      prepared_spells: level2.prepared_spells,
    }).toEqual(apprenticeLevel2SpellLists);
  });

  it("emits The Herbalist's cantrips and prepared list exactly as the #217 step d2 gate tests seed them", () => {
    // The Herbalist (academyTemplates[3]) is a level-1 Druid.
    const seed = buildStarterCharacterSeed(
      {
        ...academyTemplates[3],
        spells: asAuthored(herbalistSpellLists),
      } as unknown as StarterCharacterTemplateLike,
      'academy-of-arcane-gastronomy',
    );

    expect({
      cantrips: seed.cantrips,
      known_spells: seed.known_spells,
      prepared_spells: seed.prepared_spells,
    }).toEqual(herbalistSpellLists);
  });
});

describe('starter template subclass (#829)', () => {
  // The raw row shape the secured templates route returns (SELECT *): the
  // level-3 Fighter template from issue #829's real-route test, carrying the
  // subclass column migration 0028 adds.
  const championRow = {
    id: 'template-829-champion',
    starter_campaign_id: 'one-shot-829',
    template_key: 'the-champion',
    name: 'The Champion',
    tagline: null,
    race: 'Human',
    subrace: null,
    class: 'Fighter',
    subclass: 'Champion',
    background: 'Soldier',
    level: 3,
    ability_scores: {
      strength: 16,
      dexterity: 14,
      constitution: 14,
      intelligence: 10,
      wisdom: 12,
      charisma: 8,
    },
    personality: {},
    skills: ['Athletics', 'Perception'],
    languages: ['Common'],
    equipment: ['Chain Mail', 'Longsword', 'Shield'],
    adapted_backstory: null,
    campaign_hook: null,
    portrait_url: null,
    card_image_url: null,
    portrait_prompt: null,
    display_order: 0,
  };

  it('carries the template subclass from the row through the mapper into the create payload', () => {
    const template = mapTemplateRow(championRow);
    expect(template.subclass).toBe('Champion');

    const seed = buildStarterCharacterSeed(template, 'campaign-829');
    expect(seed.subclass).toBe('Champion');
    expect(seed.level).toBe(3);
  });

  it('emits subclass null when the template carries none', () => {
    const template = mapTemplateRow({ ...championRow, subclass: null });
    expect(template.subclass).toBeNull();

    const seed = buildStarterCharacterSeed(template, 'campaign-829');
    expect(seed.subclass).toBeNull();
  });

  it('the subclass survives prepareCharacterPayload, the whitelist createCharacter applies before the POST', () => {
    // The full client producer chain (AGENTS.md §4): row -> mapper -> seed
    // -> prepareCharacterPayload -> POST /v1/characters. The payload helper
    // copies only CHARACTER_FIELDS, so a field the seeder emits but the
    // whitelist lacks never reaches the route — this pins 'subclass' in it.
    const template = mapTemplateRow(championRow);
    const seed = buildStarterCharacterSeed(template, 'campaign-829');
    const wire = prepareCharacterPayload(seed as unknown as Record<string, unknown>);
    expect(wire.subclass).toBe('Champion');

    const nullSeed = buildStarterCharacterSeed(
      mapTemplateRow({ ...championRow, subclass: null }),
      'campaign-829',
    );
    const nullWire = prepareCharacterPayload(nullSeed as unknown as Record<string, unknown>);
    expect(nullWire.subclass).toBeNull();
  });

  it('pins the #1007 premade-rogue fixture to this producer chain', () => {
    // Two-sided fixture lock (AGENTS.md §4, the #2286 pattern): the server
    // suite character-create-starting-package.real-db.test.ts POSTs
    // shared/test-fixtures/premade-rogue-create-payload.json through the
    // real creation route; this test asserts the client producer chain
    // still emits exactly that body, so a change to the seed transform
    // (equip rule, quiver expansion, item typing) fails HERE instead of
    // silently unpinning the server test.
    //
    // The template is a reconstruction of Hark's Grimnir from N22-024 —
    // Hill Dwarf Rogue, Criminal background, the issue's package (the
    // "Quiver with 20 Arrows" phrase is the template form whose bundle
    // expansion supplies the ammunition rows) — because the Abyss
    // premades' prod template rows are data, not repo content. Ability
    // scores are the probe character's, from the playtest report.
    const template = {
      name: 'Grimnir Probe',
      race: 'Hill Dwarf',
      class: 'Rogue',
      level: 3,
      background: 'Criminal',
      ability_scores: {
        strength: 10,
        dexterity: 16,
        constitution: 14,
        intelligence: 12,
        wisdom: 11,
        charisma: 8,
      },
      equipment: [
        'Leather Armor',
        'Dagger',
        'Dagger',
        "Thieves' Tools",
        'Shortbow',
        'Quiver with 20 Arrows',
      ],
      skills: [] as string[],
      languages: [] as string[],
    };
    const fixture = JSON.parse(
      readFileSync(
        resolve(__dirname, '../../../../shared/test-fixtures/premade-rogue-create-payload.json'),
        'utf8',
      ),
    ) as Record<string, unknown>;
    const seed = buildStarterCharacterSeed(template, 'campaign-1007-pin');
    const wire = prepareCharacterPayload(seed as unknown as Record<string, unknown>);
    // The fixture carries campaign_id: null because the server test binds
    // its own campaign; everything else must match byte-for-byte in shape.
    expect({ ...wire, campaign_id: null }).toEqual(fixture);
  });
});

describe('starter spell picker respects the 2014 slot rules (#1025)', () => {
  const CASTING_ABILITY: Record<string, string> = {
    Bard: 'charisma',
    Cleric: 'wisdom',
    Druid: 'wisdom',
    Paladin: 'charisma',
    Ranger: 'wisdom',
    Sorcerer: 'charisma',
    Warlock: 'charisma',
    Wizard: 'intelligence',
  };

  const spellLevel = (id: string): number => {
    const spell = getSpellById(id);
    if (!spell) throw new Error(`spell catalog has no entry for id ${id}`);
    return spell.level;
  };

  // Highest spell level the class can cast at this level, derived
  // independently from the same slot tables the seed's spellSlots use
  // (not from the picker's own cap), so this pins the picker against
  // the tables. It does not pin the tables themselves against the PHB.
  const slotMaxSpellLevel = (className: string, level: number): number => {
    if (className === 'Warlock') return getPactMagicProgression(level)?.pactSlotLevel ?? 0;
    const slots = getSpellSlotsByLevel(className, level);
    let max = 0;
    slots.forEach((count, index) => {
      if (count > 0) max = index + 1;
    });
    return max;
  };

  const assertLegalSeed = (
    className: string,
    level: number,
    abilityScores: Record<string, number>,
  ): StarterSpellSeed => {
    const seed = buildStarterSpellSeed({
      name: `Probe ${className} ${level}`,
      race: 'Human',
      class: className,
      level,
      ability_scores: abilityScores,
    } as unknown as StarterCharacterTemplateLike);
    const quotas = getStarterSpellQuotas(className, level, abilityScores);
    const maxLevel = slotMaxSpellLevel(className, level);
    const poolSize = getSrdClassSpells(className).spells.filter(
      (spell) => spell.level <= maxLevel,
    ).length;
    expect(seed.knownSpells).toHaveLength(Math.min(quotas.known, poolSize));
    const expectedPrepared =
      className === 'Wizard'
        ? Math.min(quotas.prepared, seed.knownSpells.length)
        : Math.min(quotas.prepared, poolSize);
    expect(seed.preparedSpells).toHaveLength(expectedPrepared);
    for (const id of [...seed.knownSpells, ...seed.preparedSpells]) {
      expect(spellLevel(id)).toBeLessThanOrEqual(maxLevel);
    }
    expect(new Set(seed.knownSpells).size).toBe(seed.knownSpells.length);
    expect(new Set(seed.preparedSpells).size).toBe(seed.preparedSpells.length);
    expect(new Set(seed.cantrips).size).toBe(seed.cantrips.length);
    // The fallback fills the lower slots first: picked levels never
    // decrease in seed order when no curated list is given. Prepared
    // lists fill from the same sorted fallback, so the same holds there.
    const levels = seed.knownSpells.map(spellLevel);
    expect(levels).toEqual([...levels].sort((a, b) => a - b));
    const preparedLevels = seed.preparedSpells.map(spellLevel);
    expect(preparedLevels).toEqual([...preparedLevels].sort((a, b) => a - b));
    if (className === 'Wizard') {
      expect(seed.preparedSpells.every((id) => seed.knownSpells.includes(id))).toBe(true);
    }
    return seed;
  };

  const matrixCases: Array<[string, number]> = [];
  for (const className of Object.keys(CASTING_ABILITY)) {
    for (let level = 1; level <= 20; level++) {
      matrixCases.push([className, level]);
    }
  }

  it.each(matrixCases)('picks a legal list for %s at level %s', (className, level) => {
    const ability = CASTING_ABILITY[className];
    assertLegalSeed(className, level, {
      strength: 10,
      dexterity: 10,
      constitution: 10,
      intelligence: 10,
      wisdom: 10,
      charisma: 10,
      [ability]: 16,
    });
  });

  // Every caster the repo's seed SQL actually ships (24 rows, all level 1),
  // with the ability scores the seeds carry. The remaining premades are prod
  // rows, not repo content; any premade is a (class, level, scores) triple,
  // which the matrix above covers at every level. The seed SQL names two
  // rows 'The Chaplain'; the second is labelled '(II)' here only so the
  // test titles are unique.
  const seededCasters = [
    {
      name: 'The Scholar',
      className: 'Wizard',
      level: 1,
      abilityScores: {
        strength: 8,
        dexterity: 12,
        constitution: 12,
        intelligence: 18,
        wisdom: 14,
        charisma: 10,
      },
    },
    {
      name: 'The Hunter',
      className: 'Ranger',
      level: 1,
      abilityScores: {
        strength: 14,
        dexterity: 16,
        constitution: 14,
        intelligence: 12,
        wisdom: 14,
        charisma: 8,
      },
    },
    {
      name: 'The Pact-Bound',
      className: 'Warlock',
      level: 1,
      abilityScores: {
        strength: 8,
        dexterity: 14,
        constitution: 14,
        intelligence: 12,
        wisdom: 10,
        charisma: 18,
      },
    },
    {
      name: 'The Exile',
      className: 'Ranger',
      level: 1,
      abilityScores: {
        strength: 10,
        dexterity: 18,
        constitution: 12,
        intelligence: 12,
        wisdom: 14,
        charisma: 10,
      },
    },
    {
      name: 'The Storyteller',
      className: 'Bard',
      level: 1,
      abilityScores: {
        strength: 8,
        dexterity: 14,
        constitution: 12,
        intelligence: 14,
        wisdom: 12,
        charisma: 18,
      },
    },
    {
      name: 'The Faithful',
      className: 'Cleric',
      level: 1,
      abilityScores: {
        strength: 14,
        dexterity: 10,
        constitution: 14,
        intelligence: 10,
        wisdom: 18,
        charisma: 12,
      },
    },
    {
      name: 'The Seeker',
      className: 'Ranger',
      level: 1,
      abilityScores: {
        strength: 10,
        dexterity: 16,
        constitution: 12,
        intelligence: 14,
        wisdom: 16,
        charisma: 10,
      },
    },
    {
      name: 'The Tracker',
      className: 'Ranger',
      level: 1,
      abilityScores: {
        strength: 12,
        dexterity: 16,
        constitution: 14,
        intelligence: 10,
        wisdom: 15,
        charisma: 9,
      },
    },
    {
      name: 'The Circuit Preacher',
      className: 'Cleric',
      level: 1,
      abilityScores: {
        strength: 14,
        dexterity: 10,
        constitution: 15,
        intelligence: 11,
        wisdom: 16,
        charisma: 12,
      },
    },
    {
      name: 'The Almanac-Keeper',
      className: 'Wizard',
      level: 1,
      abilityScores: {
        strength: 8,
        dexterity: 14,
        constitution: 14,
        intelligence: 16,
        wisdom: 13,
        charisma: 11,
      },
    },
    {
      name: 'The Cardsharp',
      className: 'Bard',
      level: 1,
      abilityScores: {
        strength: 8,
        dexterity: 14,
        constitution: 12,
        intelligence: 12,
        wisdom: 10,
        charisma: 17,
      },
    },
    {
      name: 'The Chaplain',
      className: 'Cleric',
      level: 1,
      abilityScores: {
        strength: 12,
        dexterity: 10,
        constitution: 14,
        intelligence: 10,
        wisdom: 17,
        charisma: 13,
      },
    },
    {
      name: 'The Luck Scholar',
      className: 'Wizard',
      level: 1,
      abilityScores: {
        strength: 8,
        dexterity: 14,
        constitution: 13,
        intelligence: 17,
        wisdom: 12,
        charisma: 10,
      },
    },
    {
      name: 'The Cartographer',
      className: 'Wizard',
      level: 1,
      abilityScores: {
        strength: 8,
        dexterity: 14,
        constitution: 14,
        intelligence: 16,
        wisdom: 13,
        charisma: 10,
      },
    },
    {
      name: 'The Windspeaker',
      className: 'Cleric',
      level: 1,
      abilityScores: {
        strength: 12,
        dexterity: 12,
        constitution: 14,
        intelligence: 10,
        wisdom: 16,
        charisma: 14,
      },
    },
    {
      name: 'The Deserter',
      className: 'Ranger',
      level: 1,
      abilityScores: {
        strength: 15,
        dexterity: 15,
        constitution: 14,
        intelligence: 10,
        wisdom: 14,
        charisma: 8,
      },
    },
    {
      name: 'The Surveyor',
      className: 'Wizard',
      level: 1,
      abilityScores: {
        strength: 9,
        dexterity: 15,
        constitution: 14,
        intelligence: 16,
        wisdom: 13,
        charisma: 11,
      },
    },
    {
      name: 'The Chaplain (II)',
      className: 'Cleric',
      level: 1,
      abilityScores: {
        strength: 14,
        dexterity: 11,
        constitution: 15,
        intelligence: 9,
        wisdom: 16,
        charisma: 13,
      },
    },
    {
      name: 'The Echo',
      className: 'Bard',
      level: 1,
      abilityScores: {
        strength: 8,
        dexterity: 16,
        constitution: 13,
        intelligence: 10,
        wisdom: 13,
        charisma: 15,
      },
    },
    {
      name: 'The Thespian',
      className: 'Bard',
      level: 1,
      abilityScores: {
        strength: 10,
        dexterity: 14,
        constitution: 12,
        intelligence: 12,
        wisdom: 10,
        charisma: 16,
      },
    },
    {
      name: 'The Lovesick',
      className: 'Sorcerer',
      level: 1,
      abilityScores: {
        strength: 8,
        dexterity: 14,
        constitution: 14,
        intelligence: 12,
        wisdom: 10,
        charisma: 16,
      },
    },
    {
      name: 'The Woodsman',
      className: 'Ranger',
      level: 1,
      abilityScores: {
        strength: 12,
        dexterity: 16,
        constitution: 12,
        intelligence: 10,
        wisdom: 14,
        charisma: 10,
      },
    },
    {
      name: 'The Hedgewitch',
      className: 'Druid',
      level: 1,
      abilityScores: {
        strength: 8,
        dexterity: 12,
        constitution: 14,
        intelligence: 12,
        wisdom: 16,
        charisma: 10,
      },
    },
    {
      name: 'The Oathbound',
      className: 'Paladin',
      level: 1,
      abilityScores: {
        strength: 16,
        dexterity: 10,
        constitution: 14,
        intelligence: 10,
        wisdom: 12,
        charisma: 14,
      },
    },
  ];

  it.each(seededCasters)(
    'seeds a legal list for premade $name ($className, level $level)',
    (row) => {
      assertLegalSeed(row.className, row.level, row.abilityScores);
    },
  );

  it('Tavo Brejo (Ranger 3) knows 3 first-level spells, never Animal Messenger', () => {
    const seed = buildStarterSpellSeed({
      name: 'Tavo Brejo',
      race: 'Half-Orc',
      class: 'Ranger',
      subclass: 'Hunter',
      level: 3,
      ability_scores: {
        strength: 12,
        dexterity: 17,
        constitution: 15,
        intelligence: 10,
        wisdom: 13,
        charisma: 8,
      },
    } as unknown as StarterCharacterTemplateLike);

    expect(seed.knownSpells).toHaveLength(3);
    expect(seed.knownSpells.map(spellLevel)).toEqual([1, 1, 1]);
    expect(seed.knownSpells).not.toContain('animal-messenger');
    expect(seed.cantrips).toEqual([]);
  });

  it('Clarice Faro (Sorcerer 3) fills her lower slots first, and has one spell for the new ones', () => {
    const seed = buildStarterSpellSeed({
      name: 'Clarice Faro',
      race: 'Human',
      class: 'Sorcerer',
      subclass: 'Draconic',
      level: 3,
      ability_scores: {
        strength: 10,
        dexterity: 10,
        constitution: 10,
        intelligence: 10,
        wisdom: 10,
        charisma: 16,
      },
    } as unknown as StarterCharacterTemplateLike);

    expect(seed.knownSpells).toHaveLength(4);
    expect(seed.knownSpells.map(spellLevel)).toEqual([1, 1, 1, 2]);
  });
});
