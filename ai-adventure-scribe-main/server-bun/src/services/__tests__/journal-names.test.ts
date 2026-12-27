/**
 * #2079: one name for each place and person in the Journal. Names are the published campaigns'
 * (The Gardener's Heir, Twelve Bells); rows have the shape the extraction job stores.
 */
import { describe, expect, test } from 'bun:test';

import { journalPeople, nameJournal, personOfRow, placeOfRow, proseNames } from '../journal-names';

const places = (...names: string[]) => names.map((name) => ({ key: name, name }));

const GARDENER_PLACES = [
  'The Heartwood Basin',
  'The Sweet Mud',
  'The Hanging Archive',
  'The Sunken Temple',
  'The Weeping Pool',
  'The Coil Door',
  'The Glass Scar',
  'The Forest of Glass',
  'The Bloomhouse Camp',
  'The Heartwood',
  'The Root Stair',
];
const TWELVE_PLACES = [
  'Hodinov',
  'The Market Square',
  "Zdena's Pastry Stall",
  'The House of Porcelain',
  'The Bell Tower',
];
const TWELVE_CAST = [
  'Tomik Brož',
  'Zdena Brožová',
  'Ondra',
  'Grandmother Porcelain',
  'Porcelain Servant',
  'Mother Kasia',
  'The Faceless Knight',
];
const GARDENER_CAST = [
  'Ombu',
  'Ines Calado',
  'Gives-Twice',
  'Little Fig',
  'Breaks-Branches',
  'Abbess Hessarine',
  'Factor Ottilie Brandt',
  "Brandt's Runner",
];

const placed = (content: string, names = GARDENER_PLACES): string | null =>
  placeOfRow(content, places(...names), names)?.name ?? null;
const who = (content: string, cast: string[], names: string[]): string | null =>
  personOfRow(content, journalPeople(cast, names))?.name ?? null;

describe('placeOfRow', () => {
  test.each([
    ['The Weeping Pool chamber', 'The Weeping Pool'],
    ['Weeping Pool, a still green basin.', 'The Weeping Pool'],
    ['The Pool chamber, where the water stands.', 'The Weeping Pool'],
    ['chamber of the Weeping Pool', 'The Weeping Pool'],
    ['The Sunken Temple is half drowned.', 'The Sunken Temple'],
    ['Sweet-Mud banks, warm and soft.', 'The Sweet Mud'],
    ['Heartwood Basin, the old nursery.', 'The Heartwood Basin'],
    ['The Heartwood stands over the river.', 'The Heartwood'],
    ['The Glass Scar path', null],
    ['Fig trees line the bank.', null],
    // Rule 1: any word may follow a whole name.
    ['The Sunken Temple floods at night.', 'The Sunken Temple'],
    ['The Forest of Glass rings in the wind.', 'The Forest of Glass'],
    ['The Hanging Archive drips.', 'The Hanging Archive'],
    ['The Sunken Temple road', null],
    ["The Sunken Temple's bridge", null],
    ['The Sunken Temple of the Drowned King', null],
    ['', null],
    [`The Sunken Temple ${'floods '.repeat(2000)}`, 'The Sunken Temple'],
  ])('%s', (row, place) => expect(placed(row)).toBe(place));

  test('The House of Porcelain takes its own rows; two rows of one place are one place', () => {
    expect(placed('The House of Porcelain smells of lye.', TWELVE_PLACES)).toBe(
      'The House of Porcelain',
    );
    expect(
      ['The Hanging Archive', 'The Hanging Archive, above the pool.'].map((row) => placed(row)),
    ).toEqual(['The Hanging Archive', 'The Hanging Archive']);
  });

  test('the parts of Hodinov are Hodinov; the Bell Tower stays its own place', () => {
    expect(placed('Hodinov square', TWELVE_PLACES)).toBe('Hodinov');
    expect(placed('Hodinov tower', TWELVE_PLACES)).toBe('Hodinov');
    expect(placed('The Bell Tower, still and dark.', TWELVE_PLACES)).toBe('The Bell Tower');
    expect(placed('Market Square', TWELVE_PLACES)).toBe('The Market Square');
  });

  test('a longer name the player does not know yet is never filed under a shorter one', () => {
    expect(
      placeOfRow('Heartwood Basin', places('The Heartwood'), ['The Heartwood Basin']),
    ).toBeNull();
    expect(placeOfRow('The Sunken Temple', places('The Weeping Pool'), GARDENER_PLACES)).toBeNull();
  });

  test('a head noun two places share names neither', () => {
    const towers = ['The Bell Tower', 'The Watch Tower'];
    expect(placed('The Tower, dark.', towers)).toBeNull();
  });
});

describe('personOfRow', () => {
  test.each([
    ['Ines Calado, a halfling with ink on her cuffs.', 'Ines Calado'],
    ['Ines waits by the ladder.', 'Ines Calado'],
    ['Breaks Branches fears the heir.', 'Breaks-Branches'],
    ['Gives Twice offers the gourd.', 'Gives-Twice'],
    ['Little Fig, a young chimp, hides.', 'Little Fig'],
    ['Abbess Hessarine sits at the far end of the hall.', 'Abbess Hessarine'],
    ['Hessarine nods.', 'Abbess Hessarine'],
    ['Ottilie Brandt counts the crates.', 'Factor Ottilie Brandt'],
    // "Brandt's Runner" is hers, so the surname alone is still Ottilie Brandt.
    ['Brandt leaves.', 'Factor Ottilie Brandt'],
    ["Brandt's Runner waits.", "Brandt's Runner"],
    // "Fig" is half of a nickname, and "Ines Okonjo" is another Ines.
    ['Fig trees line the bank.', null],
    ['Ines Okonjo sells rope.', null],
    ["Little Fig's mother sells rope.", null],
    ['Iolanda, a temple guard with her hand near her sword hilt.', null],
  ])('%s', (row, person) => expect(who(row, GARDENER_CAST, GARDENER_PLACES)).toBe(person));

  test('the stall is not Zdena, and Porcelain is three different things', () => {
    const at = (row: string) => who(row, TWELVE_CAST, TWELVE_PLACES);
    expect(at("Zdena's Pastry Stall smells of butter.")).toBeNull();
    expect(at('Zdena, the baker, waits.')).toBe('Zdena Brožová');
    expect(at('Grandmother Porcelain pours the tea.')).toBe('Grandmother Porcelain');
    expect(at('The Porcelain Servant bows.')).toBe('Porcelain Servant');
    expect(at('Porcelain cups line the shelf.')).toBeNull();
    expect(at('Kasia rings the bell.')).toBe('Mother Kasia');
    expect(at('The Faceless Knight does not move.')).toBe('The Faceless Knight');
  });

  test('Balthazar and Head Chef Balthazar are two cast entries', () => {
    const cast = ['Balthazar', 'Head Chef Balthazar'];
    expect(who('Balthazar smiles.', cast, [])).toBe('Balthazar');
    expect(who('Head Chef Balthazar smiles.', cast, [])).toBe('Head Chef Balthazar');
  });

  test('hostile inputs: empty, very long, two names at once', () => {
    expect(who('', GARDENER_CAST, GARDENER_PLACES)).toBeNull();
    expect(placed('')).toBeNull();
    const long = `Ines Calado ${'waits and waits '.repeat(5000)}`;
    expect(who(long, GARDENER_CAST, GARDENER_PLACES)).toBe('Ines Calado');
    expect(who('Ombu and Little Fig share a fruit.', GARDENER_CAST, GARDENER_PLACES)).toBe('Ombu');
    expect(who('(*+?[', ['(*+?[ Weird', ''], [])).toBeNull();
  });
});

describe('a shared surname', () => {
  const cast = ['Bram Ketteridge', 'Tilly Ketteridge'];

  test('each is found by the given name; the surname alone is no one', () => {
    expect(who('Bram waits by the door.', cast, [])).toBe('Bram Ketteridge');
    expect(who('Tilly counts the coins.', cast, [])).toBe('Tilly Ketteridge');
    expect(who('Ketteridge owes the ferryman.', cast, [])).toBeNull();
  });
});

describe('proseNames', () => {
  const [fig, saplings, end] = journalPeople(['Little Fig', 'The Saplings', 'End'], []);

  test('case and place in the sentence matter', () => {
    expect(proseNames('Then Little Fig climbs down.', fig)).toBe(true);
    expect(proseNames('Fig trees line the bank.', fig)).toBe(false);
    expect(proseNames('The saplings bend.', saplings)).toBe(false);
    expect(proseNames('End of the line.', end)).toBe(false);
  });
});

describe('nameJournal', () => {
  const row = (id: string, type: string, content: string) => ({
    id,
    type,
    content,
    createdAt: '2026-12-23T01:00:00.000Z',
  });

  test('lists each person once, newest first; the hero and unnamed speakers are no one', () => {
    const names = nameJournal(
      [row('1', 'npc', 'Zdena, the baker, waits.'), row('2', 'npc', 'Zdena Brožová bakes.')],
      {
        cast: TWELVE_CAST,
        placeNames: TWELVE_PLACES,
        knownPlaces: [],
        heroName: 'Vera Holub',
        messages: [
          {
            text: 'The boy Ondra tugs at your sleeve.',
            speakers: ['Unknown NPC', 'Vera', 'Lamplighter', 'Zdena'],
            createdAt: Date.parse('2026-12-23T02:00:00.000Z'),
          },
        ],
      },
    );
    expect(names.people.map((person) => person.name).sort()).toEqual([
      'Lamplighter',
      'Ondra',
      'Zdena Brožová',
    ]);
    expect([...names.entries.values()].map((entry) => entry.name)).toEqual([
      'Zdena Brožová',
      'Zdena Brožová',
    ]);
  });

  /** The People list for the Academy when the DM labels its speakers so (#2079). */
  const peopleFor = (speakers: string[], rows: ReturnType<typeof row>[] = []) =>
    nameJournal(rows, {
      cast: ['Chef Ambrosius', 'Grand Chef Sazón', 'Head Chef Balthazar', 'Headmaster Goldwhisk'],
      placeNames: ['The Grand Kitchen'],
      knownPlaces: [],
      heroName: 'The Apprentice',
      messages: speakers.map((speaker, index) => ({
        text: '',
        speakers: [speaker],
        createdAt: speakers.length - index,
      })),
    });

  test('a title alone is the one person in the story who holds it', () => {
    const names = peopleFor(
      ['Chef', 'Headmaster Goldwhisk', 'Chef Ambrosius'],
      [row('1', 'npc', 'Chef, a stern man with flour on his sleeves.')],
    );
    expect(names.people.map(({ name }) => name)).toEqual([
      'Chef Ambrosius',
      'Headmaster Goldwhisk',
    ]);
    expect([...names.entries.values()].map(({ name }) => name)).toEqual(['Chef Ambrosius']);
  });

  test.each([
    ['two people hold it', ['Chef', 'Chef Ambrosius', 'Grand Chef Sazón'], 3],
    // The Journal must not give away a name that the story has not told yet.
    ['its holder has not been named yet', ['The Chef', 'Headmaster Goldwhisk'], 2],
    ['it is a word of a name and no title', ['Vess', 'Vess Aldane', 'Chef Ambrosius'], 3],
    ['it is a longer word', ['Chefling', 'Chef Ambrosius'], 2],
    ['it is only the master of the one named', ['Chef', "The Chef's Assistant"], 2],
  ])('a label stays as it is when %s', (_why, speakers, count) => {
    expect(peopleFor(speakers).people).toHaveLength(count);
  });

  test('a chef whom the story calls by his own name alone is a chef too', () => {
    const names = nameJournal([], {
      cast: ['Balthazar', 'Head Chef Balthazar', 'Chef Mordant'],
      placeNames: [],
      knownPlaces: [],
      heroName: 'The Seeker',
      messages: [{ text: 'Chef Mordant grins.', speakers: ['Chef', 'Balthazar'], createdAt: 1 }],
    });
    expect(names.people.map(({ name }) => name).sort()).toEqual([
      'Balthazar',
      'Chef',
      'Chef Mordant',
    ]);
  });

  test('no names at all is an empty result', () => {
    const names = nameJournal([], {
      cast: [],
      placeNames: [],
      knownPlaces: [],
      heroName: '',
      messages: [],
    });
    expect(names.people).toEqual([]);
    expect(names.entries.size).toBe(0);
  });
});
