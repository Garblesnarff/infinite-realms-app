/**
 * #2083: the ten premades of Curse of the Jersey Devil (level 4) and Abyssal Descent (level 7).
 *
 * The fixture holds each template row as the database holds it after migration 0049, and the
 * body the client seeder builds from it. The server suite (character-create-every-class
 * real-db) asserts the rows match the migrated database and posts these bodies.
 */
import { describe, expect, it } from 'vitest';

import fixture from '../../../../shared/test-fixtures/premade-levels-2083.json';
import { buildStarterCharacterSeed } from '../starter-character-seeding';

import { resolveEquipmentByName } from '@/data/equipment/resolver';
import srdSpells from '@/data/srd/spells.json';
import { mapTemplateRow } from '@/hooks/use-starter-character-templates';

const CAMPAIGN = '00000000-0000-4000-8000-000000002083';

/** 2014 SRD class tables at these levels, written out so the app's tables are not the judge. */
const RULES: Record<string, { cantrips: number; known: number; prepared: number; top: number }> = {
  'the-tracker': { cantrips: 0, known: 3, prepared: 0, top: 1 },
  'the-circuit-preacher': { cantrips: 4, known: 0, prepared: 8, top: 2 },
  'the-almanac-keeper': { cantrips: 4, known: 12, prepared: 8, top: 2 },
  'the-moonshiner': { cantrips: 0, known: 0, prepared: 0, top: 0 },
  'the-furnace-born': { cantrips: 0, known: 0, prepared: 0, top: 0 },
  'the-veteran': { cantrips: 0, known: 0, prepared: 0, top: 0 },
  'the-scholar': { cantrips: 4, known: 18, prepared: 12, top: 4 },
  'the-hunter': { cantrips: 0, known: 5, prepared: 0, top: 2 },
  'the-pact-bound': { cantrips: 3, known: 8, prepared: 0, top: 4 },
  'the-exile': { cantrips: 0, known: 5, prepared: 0, top: 2 },
};

const KEEPSAKES = [
  'hand bell',
  'ink and quill',
  'brass pocket telescope',
  'copper still coil',
  'iron slag talisman',
  'trophy from fallen enemy',
  'research notes on the Abyss',
  'trophy from dangerous quarry',
  'eldritch focus',
  'dark ritual components',
  "patron's gift",
  'dark cloak',
  'underground survival kit',
  'Underdark navigation tools',
];

const names = (value: unknown): string[] => String(value).split(', ').filter(Boolean);

describe('premade heroes at their campaign level (#2083)', () => {
  it('covers all ten heroes', () => {
    expect(fixture.map((hero) => hero.template.template_key).sort()).toEqual(
      Object.keys(RULES).sort(),
    );
  });

  it.each(fixture)('$template.name', ({ template, payload }) => {
    const row = { ...template, id: payload.starter_template_id };
    expect(buildStarterCharacterSeed(row, CAMPAIGN)).toEqual(payload);
    // The /explore page maps the row before it seeds; both paths must send the same hero.
    const mapped = buildStarterCharacterSeed(mapTemplateRow(row), CAMPAIGN);
    for (const key of ['level', 'subclass', 'stats', 'equipment'] as const) {
      expect(mapped[key]).toEqual(payload[key]);
    }
    for (const key of ['cantrips', 'known_spells', 'prepared_spells'] as const) {
      expect(mapped[key]).toBe(payload[key]);
    }

    expect(payload.level).toBe(template.starter_campaign_id === 'abyssal-descent' ? 7 : 4);

    const rules = RULES[template.template_key];
    const cantrips = names(payload.cantrips);
    const known = names(payload.known_spells);
    const prepared = names(payload.prepared_spells);
    expect([cantrips.length, known.length, prepared.length]).toEqual([
      rules.cantrips,
      rules.known,
      rules.prepared,
    ]);
    // Nothing was filled in or dropped by the picker: the hero has the template's own lists.
    expect({ cantrips, knownSpells: known, preparedSpells: prepared }).toEqual(
      template.spells ?? { cantrips: [], knownSpells: [], preparedSpells: [] },
    );
    for (const id of [...cantrips, ...known, ...prepared]) {
      const spell = srdSpells.find((entry) => entry.id === id);
      expect(spell?.classes, id).toContain(template.class.toLowerCase());
      expect(spell!.level, id).toBeLessThanOrEqual(rules.top);
      expect(spell!.level === 0, id).toBe(cantrips.includes(id));
    }
    if (template.class === 'Wizard') {
      for (const id of prepared) expect(known).toContain(id);
    }

    // Every item is in the app's catalog, except the story's own keepsakes.
    for (const item of template.equipment) {
      if (!KEEPSAKES.includes(item)) expect(resolveEquipmentByName(item), item).toBeDefined();
    }
  });
});
