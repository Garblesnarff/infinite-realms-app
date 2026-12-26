/**
 * #2373: the sheet in the game shows every spell that the hero has. The API names a spell by the
 * uuid of its table row when the hero's list holds its name, and the client knew 44 of the uuids.
 * The rows are the ones that the seed migration puts in the `spells` table.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { loadCharacterWithSpells } from '../load-character-with-spells';

import type { Character } from '@/types/character';

import { slugForLookup } from '@/../shared/slug-for-lookup';
import { allSpells } from '@/data/spellOptions';
import { buildSpellsViewModel } from '@/features/game-session/components/game/overhaul/spell-view-model';

const { getCharacter, getCharacterSpells } = vi.hoisted(() => ({
  getCharacter: vi.fn(),
  getCharacterSpells: vi.fn(),
}));

vi.mock('@/services/user-data-api', () => ({ userDataApi: { getCharacter } }));
vi.mock('@/services/issue-1784-api', () => ({
  issue1784Api: { getCharacterEquipment: async () => [] },
}));
vi.mock('../characterSpellApi', () => ({ characterSpellService: { getCharacterSpells } }));
vi.mock('../load-granted-class-identity', () => ({ loadGrantedClassIdentity: async () => ({}) }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const seed = ['20261021_seed_spell_catalog.sql', '20261021_seed_thaumaturgy.sql']
  .map((file) => readFileSync(path.resolve(process.cwd(), 'db/migrations', file), 'utf8'))
  .join('\n');
const levelOf = new Map(allSpells.map((spell) => [spell.id, spell.level]));
const table = [
  ...new Map(
    [...seed.matchAll(/\(\s*'([0-9a-f-]{36})'\s*,\s*'((?:[^']|'')+)'/g)].map(([, id, quoted]) => {
      const name = quoted.replace(/''/g, "'");
      return [name, { id, name, level: levelOf.get(slugForLookup(name)) }] as const;
    }),
  ).values(),
].filter((spell) => spell.level !== undefined);

const hero = (over: Record<string, unknown> = {}) => ({
  id: 'hero',
  name: 'Ilse',
  race: 'Human',
  class: 'Wizard',
  level: 20,
  cantrips: '',
  known_spells: '',
  prepared_spells: 'Fireball',
  ritual_spells: '',
  character_stats: [{ intelligence: 18 }],
  ...over,
});

const sheet = async () => {
  const loaded = (await loadCharacterWithSpells('hero')) as Character;
  return buildSpellsViewModel(loaded, { spellcastingAbility: 'intelligence' } as never).spells;
};

describe('every spell of the spells table on the sheet of the game (#2373)', () => {
  beforeEach(() => {
    getCharacter.mockResolvedValue(hero());
  });

  it('the seed and the client catalog name the same spells', () => {
    expect(table.length).toBe(allSpells.length);
  });

  it.each([
    ['the uuid and the name (a learned spell)', (spell: (typeof table)[number]) => spell.id],
    [
      'the slug (a spell of the wizard)',
      (spell: (typeof table)[number]) => slugForLookup(spell.name),
    ],
    ['the name alone', (spell: (typeof table)[number]) => spell.name],
  ])('shows each one once, with its own level, from %s', async (_, idOf) => {
    getCharacterSpells.mockResolvedValue({
      cantrips: table.filter((s) => s.level === 0).map((s) => ({ id: idOf(s), name: s.name })),
      spells: table.filter((s) => s.level! > 0).map((s) => ({ id: idOf(s), name: s.name })),
    });

    const { cantrips, known } = await sheet();
    const shown = [...cantrips, ...known].map(({ name, level }) => `${name} ${level}`).sort();
    expect(shown).toEqual(table.map(({ name, level }) => `${name} ${level}`).sort());
    expect(known.every((spell) => spell.canPrepare)).toBe(true);
    expect(known.filter((spell) => spell.isPrepared).map((spell) => spell.name)).toEqual([
      'Fireball',
    ]);
  });

  it('reads the prepared list of an old hero that holds uuids', async () => {
    const [mistyStep, web] = ['Misty Step', 'Web'].map(
      (name) => table.find((spell) => spell.name === name)!,
    );
    getCharacter.mockResolvedValue(hero({ prepared_spells: `${mistyStep.id},fireball` }));
    getCharacterSpells.mockResolvedValue({
      cantrips: [],
      spells: [
        { id: 'fireball', name: 'Fireball', is_prepared: true },
        { id: mistyStep.id, name: 'Misty Step', is_prepared: true },
        { id: web.id, name: 'Web', is_prepared: false },
      ],
    });

    const { known, prepared } = await sheet();
    expect(known.map((spell) => spell.name)).toEqual(['Fireball', 'Misty Step', 'Web']);
    expect(prepared.map((spell) => spell.name).sort()).toEqual(['Fireball', 'Misty Step']);
  });

  it('keeps a spell that the catalog does not have, under its own name', async () => {
    getCharacterSpells.mockResolvedValue({
      cantrips: [],
      spells: [{ id: 'Moon Lantern', name: 'Moon Lantern' }],
    });
    const { known } = await sheet();
    expect(known[0]).toMatchObject({ name: 'Moon Lantern' });
  });
});
