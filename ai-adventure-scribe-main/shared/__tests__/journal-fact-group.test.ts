import { describe, expect, it } from 'vitest';

import {
  groupJournalPeople,
  groupJournalPlaces,
  joinJournalPlaces,
  journalFactGroup,
  journalPlaceKey,
  journalPersonName,
  memoryTypeToStore,
  readsAsPerson,
  readsAsPlace,
} from '../journal-fact-group';
import { RETEST_X_PEOPLE } from '../test-fixtures/journal-retest-x';
import {
  RETEST_Z_EXTRACTOR_PEOPLE,
  RETEST_Z_EXTRACTOR_PEOPLE_BY_NAME,
  RETEST_Z_EXTRACTOR_PLACES,
} from '../test-fixtures/journal-retest-z';

/**
 * #1974: People holds named people. The capital on a sentence's first word is
 * not a name, so an action or a place line stays in Plot.
 */
describe('readsAsPerson (#1974)', () => {
  const notPeople = [
    // The six lines from the strategist review of 8dc39418.
    'Found a silver key in the well.',
    'Promised to return by dawn.',
    'Rolled a natural 20 against the ogre.',
    'Dawn breaks over the hills.',
    'The Gates of Basalt are sealed.',
    "Searched the Hollow Keep cellars for Mira's ring.",
    // Siblings of the same shapes.
    'Night falls on the harbor.',
    'The Hollow Keep stands empty.',
    'Fire at the gaunt figure, loose a bolt…',
    'Later, the party rests at the inn.',
    // An action whose object is a role, and a role word as an order.
    'Killed the bandit chief.',
    'Defeated the ogre.',
    'Met the innkeeper at dawn.',
    'Paid the ferryman two silver.',
    'Scout Hollow Keep before dawn.',
    "Hunter's Mark cast on the ogre.",
    'Afterwards, the guard let them pass.',
    // Places whose names hold a role or creature word.
    'The Dragon Gate is sealed.',
    'The Merchant Quarter is closed.',
    'The Guard Tower stands empty.',
    "The King's Road lies north.",
  ];

  const people = [
    // A name with a role.
    'Quillon Varr-Hesk, a cook.',
    'Quillon Varr-Hesk, a cook, gave the hero a brass thimble.',
    'Bram — a cook at the Gilded Ladle.',
    'Bram, the cook.',
    'Mira is a smuggler.',
    // A title only.
    'The Harbormaster wants the toll paid.',
    // A title with a name.
    'Sergeant Vance guards the gate',
    // A name at the end.
    'The cook here is Quillon.',
    "The innkeeper's name is Bram.",
    // A one-word name as the subject.
    'Vola leads the choir.',
    // A lower-case title with a name.
    'sister Vola leads the choir',
    // A creature with a proper name.
    'The dragon Vorlath sleeps beneath the mountain.',
    'Grimtooth, a goblin chief, holds the bridge.',
    // A capitalised adjective before a title and a name.
    'Old Mother Cairn carves names.',
  ];

  it.each(notPeople)('files "%s" outside People', (line) => {
    expect(readsAsPerson(line)).toBe(false);
    expect(journalFactGroup('npc', line)).toBe('plot_point');
  });

  it.each(people)('keeps "%s" under People', (line) => {
    expect(readsAsPerson(line)).toBe(true);
    expect(journalFactGroup('npc', line)).toBe('npc');
  });

  it('leaves a row whose stored type is not npc in its own group', () => {
    expect(journalFactGroup('location', 'The Gates of Basalt are sealed.')).toBe('location');
    expect(journalFactGroup('quest', 'Promised to return by dawn.')).toBe('quest');
  });
});

describe("journalFactGroup for the model's other types (#1974 Retest Y junk entries)", () => {
  it("files the player's own action typed as a place or an item under Plot", () => {
    for (const line of [
      'I search the barn for tracks.',
      'Fire at the gaunt figure, loose a bolt…',
      'Open the cedar box.',
      'Take the lantern from the hook.',
    ]) {
      expect(journalFactGroup('location', line), line).toBe('plot_point');
      expect(journalFactGroup('item', line), line).toBe('plot_point');
    }
  });

  it('files a named person typed as a place or an item under People', () => {
    for (const line of [
      ...RETEST_X_PEOPLE,
      'Agatha Winter — An elderly woman.',
      'Emma Leeds is a young woman in Leeds Point.',
      'Quillon Varr-Hesk, a cook.',
    ]) {
      expect(journalFactGroup('location', line), line).toBe('npc');
      expect(journalFactGroup('item', line), line).toBe('npc');
    }
  });

  it('keeps a place or a thing whose description names a role later in the line', () => {
    expect(journalFactGroup('item', 'Crow Amulet is a charm the witch wore.')).toBe('item');
    expect(journalFactGroup('location', 'Willow Creek is a village the elder founded.')).toBe(
      'location',
    );
    expect(journalFactGroup('location', "Hollow Oak, a dragon's lair.")).toBe('location');
  });

  it('keeps names of places and things that start with an order word', () => {
    expect(journalFactGroup('location', 'Fire pit behind the chapel.')).toBe('location');
    expect(journalFactGroup('location', 'Rest Hollow, a clearing in the pines.')).toBe('location');
    expect(journalFactGroup('location', 'Open Hand Tavern stands by the road.')).toBe('location');
    expect(journalFactGroup('item', 'Light crossbow with a cracked stock.')).toBe('item');
    expect(journalFactGroup('item', 'Hide armor, patched at the shoulder.')).toBe('item');
    expect(journalFactGroup('item', 'Roll of vellum sealed with wax.')).toBe('item');
  });

  it('leaves quests as typed, a named person included', () => {
    expect(journalFactGroup('quest', 'Find Garrick, the smith.')).toBe('quest');
    expect(journalFactGroup('quest', RETEST_X_PEOPLE[0])).toBe('quest');
  });

  it('keeps real places, things and goals where the model put them', () => {
    expect(
      journalFactGroup('location', 'Leeds Point is a village on the edge of the Pine Barrens.'),
    ).toBe('location');
    expect(journalFactGroup('location', 'The Leeds barn smells of cedar and old smoke.')).toBe(
      'location',
    );
    expect(journalFactGroup('location', "Sawyer's Inn, a tavern at the crossroads.")).toBe(
      'location',
    );
    expect(journalFactGroup('item', 'A brass thimble etched with a heron.')).toBe('item');
    expect(journalFactGroup('item', "Damaris Leeds's Pact Page, a torn sheet of vellum.")).toBe(
      'item',
    );
    expect(journalFactGroup('quest', 'Find the lost ledger.')).toBe('quest');
    expect(journalFactGroup('quest', 'Search the Leeds farm for the family bible.')).toBe('quest');
    expect(journalFactGroup('plot_point', 'I search the barn for tracks.')).toBe('plot_point');
  });
});

describe('groupJournalPeople (#1974 Retest X)', () => {
  const facts = RETEST_X_PEOPLE.map((content, index) => ({ id: `p${index + 1}`, content }));

  it('reads the name before " (NPC)" or before the dash', () => {
    expect(RETEST_X_PEOPLE.map(journalPersonName)).toEqual([
      'Emma Leeds',
      'Agatha Winter',
      'Emma Leeds',
      'Agatha Winter',
      'Emma Leeds',
      'Ezra Leeds',
    ]);
    expect(journalPersonName('Agatha Winter — An elderly woman.')).toBe('Agatha Winter');
    expect(journalPersonName('Agatha Winter - An elderly woman.')).toBe('Agatha Winter');
    expect(journalPersonName('Quillon Varr-Hesk — a cook.')).toBe('Quillon Varr-Hesk');
    expect(journalPersonName('Quillon Varr-Hesk, a cook.')).toBe('Quillon Varr-Hesk');
    // Without the marker: the forms a People line takes when the name leads.
    expect(journalPersonName('Emma Leeds is a young woman in Leeds Point.')).toBe('Emma Leeds');
    expect(journalPersonName('Emma Leeds is a woman — who waits.')).toBe('Emma Leeds');
    expect(journalPersonName('Agatha Winter: an elderly guide.')).toBe('Agatha Winter');
    expect(journalPersonName('The Jersey Devil is a winged creature.')).toBeNull();
    expect(journalPersonName('A heavily pregnant woman in Leeds Point.')).toBeNull();
    expect(journalPersonName('the stranger — someone in a grey coat.')).toBeNull();
  });

  it('keeps every Retest X People line under People: a name marked " (NPC)" is a person', () => {
    for (const line of RETEST_X_PEOPLE) {
      expect(readsAsPerson(line), line).toBe(true);
      expect(journalFactGroup('npc', line), line).toBe('npc');
    }
    expect(readsAsPerson('found a key (NPC) — in the well.')).toBe(false);
  });

  it('reads no name from a pronoun or from an article before a dash', () => {
    for (const line of [
      'She is a heavily pregnant woman in Leeds Point.',
      'He is counting the fence posts again.',
      'They — the Leeds family — keep a cedar box.',
      'It was a winged shape over the pines.',
      'An old man — he watches the road from the inn.',
      'A young boy — Ezra, counting fence posts.',
      'The innkeeper — gossip about the Leeds name.',
      'An old man - he watches the road.',
    ]) {
      expect(journalPersonName(line), line).toBeNull();
    }
    expect(journalPersonName('The Reverend Josiah Crane (NPC) — keeper of the records.')).toBe(
      'The Reverend Josiah Crane',
    );
    expect(journalPersonName('Agatha Winter — An elderly woman.')).toBe('Agatha Winter');
  });

  it('keeps pronoun and article lines as their own entries, not one "She" or "An old man"', () => {
    const entries = groupJournalPeople([
      { content: 'She is a heavily pregnant woman in Leeds Point.' },
      { content: 'She is fearful and protective of her unborn child.' },
      { content: 'An old man — he watches the road from the inn.' },
      { content: 'An old man — he keeps a lantern by the door.' },
    ]);
    expect(entries.map((entry) => entry.name)).toEqual([null, null, null, null]);
  });

  it('makes one entry per person, newest fact first, in the place of the newest fact', () => {
    const entries = groupJournalPeople(facts);
    expect(entries.map((entry) => entry.name)).toEqual([
      'Emma Leeds',
      'Agatha Winter',
      'Ezra Leeds',
    ]);
    expect(entries.map((entry) => entry.facts.map((fact) => fact.id))).toEqual([
      ['p1', 'p3', 'p5'],
      ['p2', 'p4'],
      ['p6'],
    ]);
  });

  it('matches a name whatever its case or form, and keeps a line with no name first on its own', () => {
    const entries = groupJournalPeople([
      { content: 'EMMA LEEDS (NPC) — shouts from the porch.' },
      { content: 'Emma Leeds (NPC) — A heavily pregnant woman.' },
      { content: 'Emma Leeds is a young woman in Leeds Point who is nine months pregnant.' },
      { content: 'A heavily pregnant woman in Leeds Point.' },
      { content: 'A heavily pregnant woman in Leeds Point.' },
    ]);
    // With or without the marker, Emma is one entry; a line naming no one stays alone.
    expect(entries.map((entry) => entry.facts.length)).toEqual([3, 1, 1]);
  });
});

describe('Places hold named places only (#2079)', () => {
  const sentenceAndSpeech = [
    // The narration and dialogue lines of Hark's retest, typed `location` by the classifier.
    `"You'll have to go out there and find it yourself." Across the yard, the old man points at the pines.`,
    "Wet ferns brush at your boots, and the ruts beneath them are deep with black water from the night's rain.",
    'Orville Bracken sets down the rag and nods toward the cellar door.',
    'The road bends west into the Barrens.',
    'She watches the stool by the door.',
    'The door creaks open as the cellar floods.',
    'The guard lets them pass.',
    'Rain hits the road.',
    'Night falls on the harbor.',
    'A cracked blue tile by the east door.',
    'God forgive us, she whispers.',
    // A statement about a place is scenery, not a place.
    'The cellar is damp and cold.',
    'The barn is empty.',
    'The Leeds farm is quiet.',
    'The Pine Barrens are cold and wet.',
    'Old Leeds Manor is dark.',
    'The old well is dry.',
    'Josiah / Leeds / ironworks',
    ...RETEST_Z_EXTRACTOR_PLACES.scenery,
  ];

  it.each(sentenceAndSpeech)('lists "%s" nowhere', (line) => {
    expect(readsAsPlace(line)).toBe(false);
    expect(journalFactGroup('location', line)).toBeNull();
  });

  it.each([
    ...RETEST_Z_EXTRACTOR_PLACES.named,
    'Town Hall cellar',
    'Pine Barrens',
    'The Gates of Basalt are sealed.',
    'The Leeds barn smells of cedar and old smoke.',
    'Open Hand Tavern stands by the road.',
    'Fire pit behind the chapel.',
    'Tower of the Winds',
    'The Whispering Woods',
    'Throne Room',
    "Sawyer's Inn, a tavern at the crossroads.",
    'Hollowmere, a hamlet beyond the fens.',
    'Hollowmere',
    'the ferry landing',
    'the hanging tree',
    'the old well',
    'the woods north of town',
    'North Gate',
    'Waterdeep',
    'The Pines',
    'Leeds Point is a village on the edge of the Pine Barrens.',
  ])('keeps "%s" under Places', (line) => {
    expect(readsAsPlace(line)).toBe(true);
    expect(journalFactGroup('location', line)).toBe('location');
  });

  it('does not reclassify other types by this rule', () => {
    const line = 'Wet ferns brush at your boots.';
    expect(journalFactGroup('plot_point', line)).toBe('plot_point');
    expect(journalFactGroup('item', line)).toBe('item');
    expect(journalFactGroup('quest', line)).toBe('quest');
  });

  it('files a named person typed as a place under People, whatever follows the name', () => {
    for (const line of RETEST_Z_EXTRACTOR_PEOPLE) {
      expect(journalFactGroup('location', line), line).toBe('npc');
      expect(journalFactGroup('item', line), line).toBe('npc');
    }
  });

  it('keeps a place whose line goes on with an owner or a keeper out of People', () => {
    for (const line of [
      'Black Pine Inn, owner Mara Cole',
      'Green Dragon Inn, proprietor Hale',
      'Marsh Hollow, keeper of the light',
      'Rest Hollow, whose ruins lie north',
      'Hobart Farm, owner Marta',
    ]) {
      expect(journalFactGroup('location', line), line).toBe('location');
      expect(journalFactGroup('npc', line), line).toBe('plot_point');
    }
  });

  it('is stable: a row the server regrouped keeps its group when the client groups it again', () => {
    const rows: Array<[string, string]> = [
      ...RETEST_Z_EXTRACTOR_PLACES.named.map((line): [string, string] => ['location', line]),
      // Names with an inner capital or an apostrophe read the same on the server and the client.
      ...[
        "Sean O'Neil, who runs the pub",
        'Orville McBracken, who knows more than he says',
        "Mara D'Arcy, editor of the Ledger",
        'Ian MacLeod, who sells tonics',
      ].flatMap(
        (line): Array<[string, string]> => [
          ['location', line],
          ['item', line],
        ],
      ),
      ...RETEST_Z_EXTRACTOR_PEOPLE.flatMap(
        (line): Array<[string, string]> => [
          ['location', line],
          ['npc', line],
        ],
      ),
    ];
    for (const [type, line] of rows) {
      const once = journalFactGroup(type, line);
      expect(once, line).not.toBeNull();
      expect(journalFactGroup(once as string, line), line).toBe(once);
    }
  });
});

describe('People holds a full name followed by who or a role (#2079)', () => {
  it('lists the named people the extractor typed npc that the verb list did not know', () => {
    for (const line of RETEST_Z_EXTRACTOR_PEOPLE) {
      expect(readsAsPerson(line), line).toBe(true);
      expect(journalFactGroup('npc', line), line).toBe('npc');
      expect(journalPersonName(line), line).not.toBeNull();
    }
    expect(journalPersonName(RETEST_Z_EXTRACTOR_PEOPLE[0])).toBe('Cora Vance');
    expect(journalPersonName(RETEST_Z_EXTRACTOR_PEOPLE[1])).toBe('Orville Bracken');
  });

  it('keeps lines that name no one out of People', () => {
    for (const line of [
      'The creature has been hurt by the men who took the girl.',
      'The lean one',
      'Afterwards, who knows?',
      "Rest Hollow, hunter's camp.",
      'Hollow Keep, tower of the old barons.',
    ]) {
      expect(readsAsPerson(line), line).toBe(false);
      expect(journalFactGroup('npc', line), line).toBe('plot_point');
    }
  });
});

describe('a row typed npc that leads with a full name is a person (#2079 round 1)', () => {
  it.each([
    ...RETEST_Z_EXTRACTOR_PEOPLE_BY_NAME,
    'Josiah Leeds built the ironworks.',
    'Cora Vance',
    'Sergeant Vance watches the road.',
  ])('lists "%s" under People', (line) => {
    expect(readsAsPerson(line)).toBe(true);
    expect(journalFactGroup('npc', line)).toBe('npc');
    expect(journalPersonName(line)).not.toBeNull();
  });

  it.each([
    'Hollow Keep stands empty.',
    'Scout Hollow Keep before dawn.',
    'Found a silver key in the well.',
    'Night falls on the harbor.',
    'Dragon Gate is sealed.',
    'Guard Tower stands empty.',
  ])('keeps "%s" in Plot', (line) => {
    expect(journalFactGroup('npc', line)).toBe('plot_point');
  });

  it('makes one entry per person: rows for the same name merge, newest first', () => {
    const entries = groupJournalPeople([
      { id: 'newest', content: 'Orville Bracken sets down the rag and nods.' },
      {
        id: 'mid',
        content: "Orville Bracken, who seems to have information he's waiting to share.",
      },
      { id: 'josiah', content: 'Josiah Leeds' },
      { id: 'oldest', content: 'Orville Bracken' },
    ]);
    expect(entries.map((entry) => entry.name)).toEqual(['Orville Bracken', 'Josiah Leeds']);
    expect(entries[0].facts.map((fact) => fact.id)).toEqual(['newest', 'mid', 'oldest']);
  });
});

/**
 * #2079: the write uses the Journal's rule, so a row is stored with the type the Journal would
 * file it under. The same lines the Journal tests use, now as the type a producer stores.
 */
describe('memoryTypeToStore (#2079)', () => {
  it('keeps a named place a location', () => {
    for (const place of RETEST_Z_EXTRACTOR_PLACES.named) {
      expect(memoryTypeToStore('location', place)).toBe('location');
    }
  });

  it('stores scenery typed as a place as atmosphere', () => {
    for (const scenery of [
      ...RETEST_Z_EXTRACTOR_PLACES.scenery,
      'The road bends west into the Barrens.',
      'Wet ferns brush at your boots, and the ruts are deep with black water.',
    ]) {
      expect(memoryTypeToStore('location', scenery)).toBe('atmosphere');
    }
  });

  it('stores a spoken line typed as a place as a dialogue gem', () => {
    expect(
      memoryTypeToStore(
        'location',
        '"You\'ll have to go out there and find it yourself," he says.',
      ),
    ).toBe('dialogue_gem');
  });

  it('stores a person description typed as a place as npc, and an action as plot', () => {
    expect(
      memoryTypeToStore('location', 'Agatha Winter — An elderly woman who knows the Pine Barrens.'),
    ).toBe('npc');
    expect(memoryTypeToStore('location', 'I search the barn for tracks.')).toBe('plot_point');
  });

  it('stores a gesture sentence typed as a place as atmosphere: it is no Journal entry', () => {
    // The Journal hides this line when typed `location` (it is not a place and not a description
    // of a person), so the row is stored as a type the Journal does not read.
    const line = 'Orville Bracken sets down the rag and nods toward the cellar door.';
    expect(journalFactGroup('location', line)).toBeNull();
    expect(memoryTypeToStore('location', line)).toBe('atmosphere');
  });

  it('keeps a named person an npc and stores an action typed npc as plot', () => {
    for (const person of RETEST_Z_EXTRACTOR_PEOPLE) {
      expect(memoryTypeToStore('npc', person)).toBe('npc');
    }
    expect(memoryTypeToStore('npc', 'Fire at the gaunt figure, loose a bolt.')).toBe('plot_point');
  });

  it('leaves every other type as given', () => {
    for (const type of ['general', 'item', 'quest', 'event', 'atmosphere', 'dialogue_gem']) {
      expect(memoryTypeToStore(type, 'The road bends west into the Barrens.')).toBe(type);
    }
  });

  it('files each row where the Journal would, so write and read agree', () => {
    const lines = [
      ...RETEST_Z_EXTRACTOR_PLACES.named,
      ...RETEST_Z_EXTRACTOR_PLACES.scenery,
      ...RETEST_Z_EXTRACTOR_PEOPLE,
      ...RETEST_Z_EXTRACTOR_PEOPLE_BY_NAME,
      'The road bends west into the Barrens.',
      'I search the barn for tracks.',
    ];
    for (const type of ['location', 'npc']) {
      for (const line of lines) {
        const stored = memoryTypeToStore(type, line);
        const read = journalFactGroup(type, line);
        // A row the Journal lists is stored under the group it lists it in; a row it does not
        // list is stored under a type the Journal does not read.
        if (read === null) expect(['atmosphere', 'dialogue_gem']).toContain(stored);
        else expect(stored).toBe(read);
        // Idempotent: reading what was stored gives the same group (no row moves twice).
        expect(journalFactGroup(stored, line)).toBe(read === null ? stored : read);
      }
    }
  });
});

/**
 * #2079 review of the write fix: a line that leads with a place's name is a place when a
 * statement follows, so the write does not store it as scenery. A line that names no place, or
 * says only what a place is like, is still no Journal entry.
 */
describe('a line that leads with a named place is a place (#2079 write review)', () => {
  const places = [
    'The Hobart Farm is three miles north of the Sconce road.',
    'Old Leeds Manor stands at the end of the lane.',
    'Hollow Keep stands empty.',
    'The Boundary Stones stand at the edge of the Barrens.',
    'Hobart Farm burned down last spring.',
    'The Guard Tower stands empty.',
  ];
  const notPlaces = [
    'The cellar is damp.',
    'Old Leeds Manor is dark.',
    'The Pine Barrens are cold and wet.',
    'The Hobart Farm is empty.',
    // A person whose surname is a place noun, doing what a person does.
    'Mira Hall waves from the porch.',
    'Rain falls on Hollow Keep.',
  ];

  it.each(places)('lists "%s" under Places, and the write keeps it a location', (line) => {
    expect(readsAsPlace(line)).toBe(true);
    expect(journalFactGroup('location', line)).toBe('location');
    expect(memoryTypeToStore('location', line)).toBe('location');
  });

  it.each(notPlaces)('lists "%s" nowhere, and the write stores it as atmosphere', (line) => {
    expect(readsAsPlace(line)).toBe(false);
    expect(journalFactGroup('location', line)).toBeNull();
    expect(memoryTypeToStore('location', line)).toBe('atmosphere');
  });
});

/**
 * #2079: one place is one Journal entry. Hark's old game listed "ironworks" and "iron works" as two
 * places; names that differ only by letter case, a space or a hyphen are one.
 */
describe('groupJournalPlaces (#2079)', () => {
  const fact = (id: string, content: string): { id: string; content: string } => ({ id, content });
  const [ironWorks, ironworks] = RETEST_Z_EXTRACTOR_PLACES.named.filter((line) =>
    /iron ?works/i.test(line),
  );

  it('keys "The old iron works" and "The old ironworks" the same (Hark\'s old game)', () => {
    expect([ironWorks, ironworks]).toEqual(['The old iron works', 'The old ironworks']);
    expect(journalPlaceKey(ironWorks)).toBe(journalPlaceKey(ironworks));
  });

  it('makes one entry of the two spellings, with the newest first', () => {
    const entries = groupJournalPlaces([fact('new', ironworks), fact('old', ironWorks)]);
    expect(entries).toHaveLength(1);
    expect(entries[0].facts.map((f) => f.id)).toEqual(['new', 'old']);
  });

  it.each([
    ['Old Leeds Manor', 'OLD LEEDS MANOR'],
    ['Rest Hollow', 'Rest-Hollow'],
    ['Rest Hollow', 'Rest\u2013Hollow'],
    ['Pine Barrens', 'pine  barrens'],
    ['Iron Works', 'Ironworks'],
  ])('treats "%s" and "%s" as one place', (a, b) => {
    expect(groupJournalPlaces([fact('1', a), fact('2', b)])).toHaveLength(1);
  });

  it.each([
    ['Old Leeds Manor', 'Old Leeds Manor cellar'],
    ['The old ironworks', 'Old ironworks'],
    ['Rest Hollow', 'Rest Hollow, a clearing in the pines.'],
    ['Pine Barrens', 'Pine Barren'],
  ])('keeps "%s" and "%s" as two places', (a, b) => {
    expect(groupJournalPlaces([fact('1', a), fact('2', b)])).toHaveLength(2);
  });

  it('keeps entries in the order of their newest fact and never merges a nameless line', () => {
    const entries = groupJournalPlaces([
      fact('a', 'Pine Barrens'),
      fact('b', '  '),
      fact('c', 'Old Leeds Manor'),
      fact('d', '-'),
      fact('e', 'pine barrens'),
    ]);
    expect(entries.map((entry) => entry.facts.map((f) => f.id))).toEqual([
      ['a', 'e'],
      ['b'],
      ['c'],
      ['d'],
    ]);
  });
});

/**
 * #2079, the rows Hetzner read from Hark's newest Jersey Devil game: a place written with a
 * hyphenated or two-word direction ("north-west of the sill") is a place, as "north of town" is.
 * The first 60 characters of the game's line are "The pine woods north-west of the sill, marked
 * by a trail of"; the ending is a stand-in.
 */
describe('a place written with a compass direction is a place (#2079 retest AA rows)', () => {
  it.each([
    'The pine woods north-west of the sill, marked by a trail of broken branches.',
    'The pine woods northwest of the sill, marked by a trail of broken branches.',
    'The pine woods north west of the sill, marked by a trail of broken branches.',
    'The pine woods north of the sill, marked by a trail of broken branches.',
    'The woods north-east of town',
  ])('lists "%s" under Places', (line) => {
    expect(readsAsPlace(line)).toBe(true);
    expect(journalFactGroup('location', line)).toBe('location');
    expect(memoryTypeToStore('location', line)).toBe('location');
  });

  it.each([
    // Rows of the same game that the rule rightly hides: a sentence about what a creature or a
    // person did, and a description of water, not a named place.
    'It walked from the side gate, stood beneath the window long enough to leave prints.',
    'The creature walked from the side gate, stood beneath the window long enough to leave prints.',
    'Thankful walked into the cedar water below the Boundary Stones path.',
    'The cedar water below the Boundary Stones path, where Thankful walked in and was not seen again.',
  ])('still lists "%s" nowhere', (line) => {
    expect(readsAsPlace(line)).toBe(false);
    expect(journalFactGroup('location', line)).toBeNull();
  });

  it('lists the first line of the place Hetzner found under Places', () => {
    expect(
      journalFactGroup(
        'location',
        'Old Leeds Manor, a collapsed shell of a house at the end of the lane.',
      ),
    ).toBe('location');
  });
});

describe('joinJournalPlaces (#2079)', () => {
  const place = (key: string, name: string) => ({
    key,
    name,
    visitedAt: '2026-12-21T04:00:00.000Z',
  });
  // One entry means the row went to the visited place; a second entry means it stayed free.
  const takes = (name: string, content: string): boolean =>
    joinJournalPlaces([place('p', name)], [{ content }]).length === 1;

  it.each([
    ['The Boundary Stones', 'Boundary Stones'],
    ['Boundary Stones', 'The Boundary Stones, a ring of weathered markers.'],
    ['The Boundary Stones', 'The Boundary Stones stand silent in the fog.'],
    ['The Old Leeds Manor', 'Old Leeds Manor, a collapsed shell of a house.'],
    ['The Ironworks', 'The old iron works'.replace('old ', '')],
    ["The Sawyer's Inn", "Sawyer's Inn is a low house by the road."],
    ['Church of the Pines', 'The Church of the Pines - a white chapel.'],
  ])('%j takes a row that leads with its name: %j', (name, content) => {
    expect(takes(name, content)).toBe(true);
  });

  it.each([
    ['The Boundary Stones', 'Boundary Stones path'],
    ['The Boundary Stones', 'The cedar water below the Boundary Stones path.'],
    ['The Gate', 'The Gate of Basalt'],
    ['The Old Leeds Manor', 'Old Leeds Manor Road'],
    ['The Old Leeds Manor', "Old Leeds Manor's cellar"],
    ['The Ironworks', 'The old ironworks'],
  ])('%j does not take the row %j', (name, content) => {
    expect(takes(name, content)).toBe(false);
  });

  it.each([
    ['The Archive', 'Archive'],
    ['The Archive', 'the archive.'],
    ['The Archive', 'Archive?'],
    ['The Ironworks', 'The iron works'],
    ['Rest Hollow', 'Rest-Hollow'],
  ])('%j drops a row that is only its name: %j', (name, content) => {
    const list = joinJournalPlaces([place('p', name)], [{ content }]);
    expect(list).toHaveLength(1);
    expect(list[0].facts).toEqual([]);
  });

  it('keeps the visit order, and puts rows naming no visited place after, grouped as before', () => {
    const facts = [
      { content: 'The old iron works' },
      { content: 'Old Leeds Manor, a collapsed shell.' },
      { content: 'The old ironworks' },
    ];
    const list = joinJournalPlaces(
      [place('stones', 'The Boundary Stones'), place('manor', 'The Old Leeds Manor')],
      facts,
    );
    expect(list.map((entry) => [entry.place?.key ?? null, entry.facts])).toEqual([
      ['stones', []],
      ['manor', [facts[1]]],
      [null, [facts[0], facts[2]]],
    ]);
  });
});
