/**
 * The cantrips and spells a level gives (#2232): what a hero holds, what it may learn, and the
 * write. A hero's spells are in two places, `character_spells` and the comma lists on
 * `characters`; older heroes have only one of them, so both are read and both are written.
 *
 * @module server/services/progression/spell-choice
 */
import { asc, eq } from 'drizzle-orm';

import { db } from '../../../../db/client';
import {
  characters,
  characterSpells,
  classes,
  classSpells,
  spells,
} from '../../../../db/schema/index';
import { classSpellsHeld, type SpellOffer } from '../../../../shared/level-up-choices';
import { slugForLookup } from '../../../../shared/slug-for-lookup';
import { highestSpellLevel } from '../../../../shared/spell-slot-tables';
import { getSrdCantripsKnown, getSrdSpellQuotas } from '../../../../shared/srd-class-data';
import { BusinessLogicError } from '../../lib/errors.js';
import { CharacterSpellService, spellRefResolver } from '../character/character-spell-service.js';

import type { Character } from '../../../../db/schema/index';

export type SpellChoiceKind = 'cantrips' | 'spells';

/** Whether the class table gives this class cantrips or spells to choose at any level. */
const learnsSpells = (className: string): boolean =>
  getSrdCantripsKnown(className, 20) > 0 || getSrdSpellQuotas(className, 20, 0).known > 0;

const spellRowsOf = async (characterId: string) =>
  db
    .select({
      id: spells.id,
      name: spells.name,
      level: spells.level,
      alwaysPrepared: characterSpells.isAlwaysPrepared,
    })
    .from(characterSpells)
    .innerJoin(spells, eq(characterSpells.spellId, spells.id))
    .where(eq(characterSpells.characterId, characterId))
    .orderBy(asc(spells.level), asc(spells.name));

/** Each spell the hero has, once, from both stores. A name the catalog lacks counts as held. */
async function heldSpells(character: Character) {
  const rows = await spellRowsOf(character.id);
  const held = new Map(
    rows.map((row) => [row.id, { ...row, alwaysPrepared: row.alwaysPrepared === true }]),
  );
  const resolve = await spellRefResolver();
  const catalog = new Map(
    (await db.select({ id: spells.id, name: spells.name, level: spells.level }).from(spells)).map(
      (spell) => [spell.id, spell],
    ),
  );
  for (const [list, listLevel] of [
    [character.cantrips, 0],
    [character.knownSpells, 1],
    // #2327: a hero can have his names only here.
    [character.preparedSpells, 1],
  ] as const) {
    for (const ref of CharacterSpellService.parseSpells(list)) {
      const spell = catalog.get(resolve(ref) ?? '') ?? {
        id: slugForLookup(ref),
        name: ref,
        level: listLevel,
      };
      if (!held.has(spell.id)) held.set(spell.id, { ...spell, alwaysPrepared: false });
    }
  }
  return [...held.values()];
}

/** Whether the hero knows Eldritch Blast, which some invocations need (#2261). */
export const knowsEldritchBlast = async (character: Character): Promise<boolean> =>
  (await heldSpells(character)).some((spell) => slugForLookup(spell.name) === 'eldritch-blast');

/** The two numbers the owed-choices rule needs, or undefined for a class that learns no spells. */
export async function countClassSpells(
  character: Character,
  className: string,
): Promise<{ cantrips: number; spells: number } | undefined> {
  if (!learnsSpells(className)) return undefined;
  const held = await heldSpells(character);
  return classSpellsHeld(
    character,
    held
      .filter((spell) => !spell.alwaysPrepared)
      .map((spell) => ({ slug: slugForLookup(spell.name), level: spell.level })),
  );
}

/** What the hero may learn: on the class list, not held, and of a level it has a slot for. */
export async function spellOffer(
  character: Character,
  className: string,
  kind: SpellChoiceKind,
): Promise<SpellOffer[]> {
  const held = new Set((await heldSpells(character)).map((spell) => spell.id));
  const highest = highestSpellLevel(className, character.level);
  const list = await db
    .selectDistinct({ id: spells.id, name: spells.name, level: spells.level })
    .from(classSpells)
    .innerJoin(classes, eq(classSpells.classId, classes.id))
    .innerJoin(spells, eq(classSpells.spellId, spells.id))
    .where(eq(classes.name, className))
    .orderBy(asc(spells.level), asc(spells.name));
  return list.filter(
    (spell) =>
      !held.has(spell.id) &&
      (kind === 'cantrips' ? spell.level === 0 : spell.level > 0 && spell.level <= highest),
  );
}

/** Write the picks to both stores. The caller holds the spell lock and the hero row. */
export async function learnSpells(
  character: Character,
  className: string,
  kind: SpellChoiceKind,
  spellIds: readonly string[],
  owedCount: number,
): Promise<void> {
  const refuse = (message: string): never => {
    throw new BusinessLogicError(message, { reason: 'not_allowed' });
  };
  if (new Set(spellIds).size !== spellIds.length) refuse('The same spell is there two times');
  if (spellIds.length > owedCount) refuse(`This hero can learn only ${owedCount} more`);
  const offer = new Map(
    (await spellOffer(character, className, kind)).map((spell) => [spell.id, spell]),
  );
  const picked = spellIds.map(
    (id) => offer.get(id) ?? refuse('This hero cannot learn one of those spells'),
  );

  const column = kind === 'cantrips' ? 'cantrips' : 'knownSpells';
  const listed = CharacterSpellService.parseSpells(character[column]);
  // An empty list is filled from the rows first: every reader takes a list with one name as whole.
  const before = listed.length
    ? listed
    : (await spellRowsOf(character.id))
        .filter((row) => (kind === 'cantrips' ? row.level === 0 : row.level > 0))
        .map((row) => row.name);

  const [classRow] = await db
    .select({ id: classes.id })
    .from(classes)
    .where(eq(classes.name, className))
    .limit(1);
  await db.insert(characterSpells).values(
    picked.map((spell) => ({
      characterId: character.id,
      spellId: spell.id,
      sourceClassId: classRow.id,
      // A wizard writes the spell in the book and prepares it later.
      isPrepared: kind === 'cantrips' || className !== 'Wizard',
    })),
  );
  const names = [...before, ...picked.map((spell) => spell.name)].join(',');
  await db
    .update(characters)
    .set({ [column]: names, updatedAt: new Date() })
    .where(eq(characters.id, character.id));
}
