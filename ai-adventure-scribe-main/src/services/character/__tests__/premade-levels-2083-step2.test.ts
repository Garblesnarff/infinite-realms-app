/**
 * #2083: the Academy premades at level 3 and the Jersey Devil premades at level 5.
 *
 * The fixture holds each template row as the database holds it after migration 0050, and the
 * body the client seeder builds from it. The server suite (character-create-every-class
 * real-db) asserts the rows match the migrated database and posts these bodies.
 */
import { describe, expect, it } from 'vitest';

import fixture from '../../../../shared/test-fixtures/premade-levels-2083-step2.json';
import { buildStarterCharacterSeed } from '../starter-character-seeding';

import srdSpells from '@/data/srd/spells.json';
import { mapTemplateRow } from '@/hooks/use-starter-character-templates';

const CAMPAIGN = '00000000-0000-4000-8000-000000002083';

/** 2014 SRD class tables at these levels, written out so the app's tables are not the judge. */
const RULES: Record<string, { cantrips: number; known: number; prepared: number; top: number }> = {
  'the-apprentice': { cantrips: 3, known: 10, prepared: 6, top: 2 },
  'the-gourmand': { cantrips: 0, known: 0, prepared: 0, top: 0 },
  'the-herbalist': { cantrips: 2, known: 0, prepared: 6, top: 2 },
  'the-kitchen-hand': { cantrips: 0, known: 0, prepared: 0, top: 0 },
  'the-oathbound': { cantrips: 0, known: 0, prepared: 3, top: 1 },
  'the-sous-chef': { cantrips: 4, known: 4, prepared: 0, top: 2 },
  'the-tracker': { cantrips: 0, known: 4, prepared: 0, top: 2 },
  'the-circuit-preacher': { cantrips: 4, known: 0, prepared: 9, top: 3 },
  'the-almanac-keeper': { cantrips: 4, known: 14, prepared: 9, top: 3 },
  'the-moonshiner': { cantrips: 0, known: 0, prepared: 0, top: 0 },
  'the-furnace-born': { cantrips: 0, known: 0, prepared: 0, top: 0 },
};

const names = (value: unknown): string[] => String(value).split(', ').filter(Boolean);

describe('premade heroes at their campaign level, step 2 (#2083)', () => {
  it('covers all eleven heroes', () => {
    expect(fixture.map((hero) => hero.template.template_key).sort()).toEqual(
      Object.keys(RULES).sort(),
    );
  });

  it.each(fixture)('$template.name', ({ template, payload }) => {
    // The JSON holds both ability key spellings (STR and strength), as the database does, so
    // TypeScript infers a union that no single row type accepts.
    const row = { ...template, id: payload.starter_template_id } as unknown as Parameters<
      typeof buildStarterCharacterSeed
    >[0] &
      Parameters<typeof mapTemplateRow>[0];
    expect(buildStarterCharacterSeed(row, CAMPAIGN)).toEqual(payload);
    // The /explore page maps the row before it seeds; both paths must send the same hero.
    const mapped = buildStarterCharacterSeed(mapTemplateRow(row), CAMPAIGN);
    for (const key of ['level', 'subclass', 'stats', 'equipment'] as const) {
      expect(mapped[key]).toEqual(payload[key]);
    }
    for (const key of ['cantrips', 'known_spells', 'prepared_spells'] as const) {
      expect(mapped[key]).toBe(payload[key]);
    }

    expect(payload.level).toBe(
      template.starter_campaign_id === 'academy-of-arcane-gastronomy' ? 3 : 5,
    );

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
  });
});
