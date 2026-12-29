import { describe, expect, it } from 'bun:test';

import { declinedTarget } from '../combat-entry-declined-line.js';
import { detectDeclaredAttack } from '../combat-intent-gate.js';
import {
  detectNamedAttack,
  settleDeclaredAttack,
  storyMeansAnother,
  type NamedActor,
} from '../declared-attack-target.js';

const person = (name: string): NamedActor => ({ name, source: 'campaign' });
const monster = (name: string): NamedActor => ({ name, source: 'campaign', kind: true });

/** Names of the starter adventures that this repository already holds: [persons, monsters]. */
const ADVENTURES: Record<string, [string[], string[]]> = {
  garden: [
    [
      'The Glass Prophet',
      'Factor Ottilie Brandt',
      "Brandt's Runner",
      'Benedito Faro',
      'Little Fig',
      'Abbess Hessarine',
      'The Shard-Bearer',
      'Breaks-Branches',
      'Ines Calado',
    ],
    ['Glass Prowler', 'Glass Choirling', 'Glass-Hide Ape'],
  ],
  bells: [
    [
      'Tomik Brož',
      'The Faceless Knight',
      'Grandmother Porcelain',
      'Registry Runner',
      'Porcelain Servant',
      'Mother Kasia',
      'Registry Clerks',
    ],
    ['Chrono-Hound', 'Time-Tick Swarm', 'Hollow Warden'],
  ],
  descent: [
    [
      'Valerius the Upside Down',
      'Professor Emil Darkwater',
      'Captain Sarah Reeves',
      'Sergeant Vance',
      'Mother Basalt',
      '"Iron" Jawn',
      'Sister Vola',
    ],
    [
      'The Silent Monk',
      'The Vitruvian Spider',
      'The Thing Below (Avatar)',
      'The Chiropteran Hulk',
      'The Faceless Stalker',
      'The Light-Eater',
      'The Wall-Mouth',
    ],
  ],
  feast: [
    [
      'The Void-Maw',
      'Dishwasher Prime',
      'Remy "The Manager"',
      'Head Chef Balthazar',
      'The Wanderer',
      'Lord Diabolo',
      'Unit 734',
      'Dragon Goldscale',
    ],
    ['Rot-Maw', 'Shadow Roach', 'Gluten Golem', 'The Unwashed Dish', 'Freezer Burn Elemental'],
  ],
  academy: [
    [
      'Headmaster Goldwhisk',
      'The Bitter End Mercenary',
      'The Bland One',
      'Grand Chef Sazón',
      'The Sugar Golem',
      'The Flavor-Elemental (Corrupted)',
      'The Sour Knight',
    ],
    [
      'Sugar-Golem',
      'Pepper King (Crime Lord)',
      'Monotony Cultist',
      'Flavor-Elemental (Corrupted)',
      'Sour Knight',
    ],
  ],
  stage: [
    ['The Echo', 'Script-Keeper'],
    ['Heckling Harpy', 'Script-Spider', 'Stage-Hand Goblin'],
  ],
};

/** The same being can be listed two times: "The Sour Knight" and "Sour Knight". */
const being = (name: string | undefined): string | null =>
  name === undefined
    ? null
    : name
        .replace(/\([^)]*\)/g, '')
        .replace(/^the /i, '')
        .replace(/\W+/g, ' ')
        .trim()
        .toLowerCase();

const PHRASINGS: Array<[string, (name: string) => string]> = [
  ['I attack X', (name) => `I attack ${name}.`],
  ['I strike down X', (name) => `I strike down ${name}`],
  ['the arrogant X', (name) => `I attack the arrogant ${name.replace(/^the /i, '')}`],
  ['X nearest to me', (name) => `I attack ${name} nearest to me`],
  ['X one more time', (name) => `I attack ${name} one more time`],
  ['the last word alone', (name) => `I attack the ${being(name)?.split(' ').at(-1)}`],
];

describe.each(Object.entries(ADVENTURES))('every name of %s (#2383)', (_, [cast, bestiary]) => {
  const persons = cast.map(person);
  const everyone = [...persons, ...bestiary.map(monster)];

  it.each(PHRASINGS)("%s: nothing that main's matcher had right is lost", (phrasing, say) => {
    for (const { name, kind } of everyone) {
      const words = say(name.replace(/\([^)]*\)/, '').trim());
      const before = being(detectDeclaredAttack(words, persons)?.actorName);
      const now = being(detectNamedAttack(words, everyone)?.actorName);
      if (before === being(name)) expect(now, words).toBe(before);
      // A monster that nobody met is not called by its last word; main starts nothing there.
      else if (phrasing === 'the last word alone') expect(now, words).toBe(before);
      else if (kind) expect(now, words).toBe(being(name));
      const met = detectNamedAttack(words, everyone, { narration: `You see ${name}.` });
      if (kind) expect([being(name), before], words).toContain(being(met?.actorName));
    }
  });
});

const garden = [...ADVENTURES.garden![0].map(person), ...ADVENTURES.garden![1].map(monster)];
const targetOf = (
  input: string,
  actors: readonly NamedActor[] = garden,
  narration = '',
): string | null =>
  detectNamedAttack(input, actors, { antecedentOf: () => null, narration })?.actorName ?? null;

describe('a word that a name shares with another thing (#2383)', () => {
  // A player calls a person by what he looks like. These start on main, and must not get lost for
  // the sake of "the glass window", which is as on main.
  it.each([
    ['I throw my dagger at the glass priest', 'The Glass Prophet'],
    ['I attack the glass man before he can speak', 'The Glass Prophet'],
    ['I stab that glass freak', 'The Glass Prophet'],
    ['I attack the shard lady', 'The Shard-Bearer'],
    ['I attack the naga priestess', 'Naga Acolytes'],
    ['I attack the registry man', 'Registry Clerks'],
    ['I attack the spice trader', 'The Spice Merchant'],
    ['I attack the spice seller', 'The Spice Merchant'],
  ])("%s: %s, by a word of the player's own", (input, name) => {
    const cast = [
      ...garden,
      ...['Naga Acolytes', 'Registry Clerks', 'The Spice Merchant'].map(person),
    ];
    expect(targetOf(input, cast)).toBe(name);
  });

  // The owner in a name is somebody else (#2396).
  it.each([
    ['I attack Brandt', '', 'Factor Ottilie Brandt'],
    ['I attack Brandt', "Brandt's Runner steps off the boat.", 'Factor Ottilie Brandt'],
    ['I stab brandt with my dagger', '', 'Factor Ottilie Brandt'],
    ["I attack Brandt's Runner", '', "Brandt's Runner"],
    ['I attack Brandt’s runner', '', "Brandt's Runner"],
    ['I attack the runner', '', "Brandt's Runner"],
    ["I attack Brandt's man", '', "Brandt's Runner"],
  ])('%s (%s): %s', (input, narration, name) => {
    expect(targetOf(input, garden, narration)).toBe(name);
    expect(targetOf(input, [...garden].reverse(), narration)).toBe(name);
  });

  // Invented names: the DM can give a creature a name like these.
  it.each([
    ['I attack Jory', "Jory the Baker's Son"],
    ['I attack Tamsin', "Tamsin of Widow's Walk"],
    ['I attack Pell', "Old Pell, the King's Jester"],
    ['I attack the keeper', "Keeper of Saint Anne's Bell"],
    ['I attack the jester', "Old Pell, the King's Jester"],
    ['I attack Pell', "Old Pell,the King's Jester"],
    ['I attack the warden', "Ysa, Warden of the Queen's Gate"],
    ['I attack Ysa', "Ysa, Warden of the Queen's Gate"],
    ['I attack Cael', "Brother Cael at Saint Anne's"],
    ['I attack Tamsin', "Tamsin from Widow's Walk"],
  ])('%s: the words before the owner are the own name of %s', (input, name) => {
    expect(targetOf(input, [person(name), person('Little Fig')])).toBe(name);
  });

  it('does not take the Son for the baker', () => {
    expect(
      targetOf('I attack the baker', [person("Jory the Baker's Son"), person('Odo the Baker')]),
    ).toBe('Odo the Baker');
  });

  it('does not take the Runner for a Brandt who is not on the list', () => {
    const runner = [person("Brandt's Runner"), person('Little Fig')];
    expect(targetOf('I attack Brandt', runner)).toBeNull();
    expect(targetOf('I attack Mother Hen', [person("Mother Hen's Boy")])).toBeNull();
    // The initial of a name is no owner.
    expect(targetOf('I attack the captain', [person('Captain S. Vale')])).toBe('Captain S. Vale');
  });

  it.each(['', 'I attack'])('"%s": nobody', (input) => {
    expect(targetOf(input)).toBeNull();
  });

  it.each([
    ['I attack the Glass Prowler with my longbow!', 'Glass Prowler'],
    ['I attack the prophet', 'The Glass Prophet'],
    ['I attack the pale prophet', 'The Glass Prophet'],
    ['I attack the glass prophets', 'The Glass Prophet'],
    ["I go for the prophet's throat", 'The Glass Prophet'],
    ['I swing my glass sword at the prophet', 'The Glass Prophet'],
    ['I attack the factor', 'Factor Ottilie Brandt'],
    ['I attack the factor nearest to me', 'Factor Ottilie Brandt'],
    ['I shove the factor sword first', 'Factor Ottilie Brandt'],
    ['I attack Ottilie like a madman', 'Factor Ottilie Brandt'],
    ['I shove Ines aside', 'Ines Calado'],
    ['I stab Benedito deep in the gut', 'Benedito Faro'],
    ['I attack Benedito Smithh', 'Benedito Faro'],
  ])('%s: %s', (input, name) => {
    expect(targetOf(input)).toBe(name);
  });

  it('reads a name without its accents, and one of a plural name', () => {
    const cast = [person('Zdena Brožová'), person('Naga Acolytes'), person('Registry Clerks')];
    expect(targetOf('I attack Zdena Brozova', cast)).toBe('Zdena Brožová');
    expect(targetOf('I attack the naga acolyte', cast)).toBe('Naga Acolytes');
    expect(targetOf('I attack the registry clerk', cast)).toBe('Registry Clerks');
  });

  it('finds the ape on the bank by a part of its name', () => {
    const ape = [person('The Young Ape on the Bank')];
    expect(targetOf('I attack the young ape', ape)).toBe('The Young Ape on the Bank');
    expect(targetOf('I attack the Young Ape on the Bank one more time', ape)).toBe(ape[0]!.name);
  });

  // Main starts no fight for these. The monster's full name does, here or in the last DM message.
  it.each([
    ['I grab the blade from the table', 'Bloomhouse Blade'],
    ['I hit the blade with my shield', 'Bloomhouse Blade'],
    ['I attack the reed prowler', 'Glass Prowler'],
    ['I attack the marsh hound', 'Chrono-Hound'],
    ['I attack the grey weeper', 'Sap Weeper'],
    ['I attack the prowler', 'Glass Prowler'],
  ])('%s: not the unmet %s', (input, name) => {
    const list = [
      ...garden,
      monster('Chrono-Hound'),
      monster('Bloomhouse Blade'),
      monster('Sap Weeper'),
    ];
    expect(targetOf(input, list, 'The wind blows over a table with a rusty blade.')).toBeNull();
    expect(targetOf(input, list, `The ${name} waits.`)).toBe(name);
    expect(targetOf(`I attack the ${name}`, list)).toBe(name);
  });

  // A new player in the first fight: the DM names the Glass-Hide Ape, he types "the ape", and the page
  // offered a fight with the friend on the bank.
  it.each([
    [
      'I attack the ape with my greataxe!',
      'A Glass-Hide Ape drops from the branch.',
      'Glass-Hide Ape',
    ],
    [
      'I attack the ape',
      'The Young Ape on the Bank waves. A Glass-Hide Ape roars.',
      'The Young Ape on the Bank',
    ],
    ['I attack the ape', 'The wind blows.', 'The Young Ape on the Bank'],
    ['I attack the young ape', 'A Glass-Hide Ape roars.', 'The Young Ape on the Bank'],
    ['I hit the prophet with my glass sword', 'A Glass Prowler crouches.', 'The Glass Prophet'],
    ['I attack the prophet', 'A Glass Prowler crouches.', 'The Glass Prophet'],
  ])('%s, after "%s": %s', (input, narration, name) => {
    const list = [...garden, person('The Young Ape on the Bank')];
    expect(targetOf(input, list, narration)).toBe(name);
  });

  it('a person whom the DM has just named in full wins too (#2396)', () => {
    const chefs = [person('Head Chef Balthazar'), person('Chef Mordant')];
    const story = 'Chef Mordant, the rival chef, draws a cleaver.';
    expect(targetOf('I attack the rival chef', chefs, story)).toBe('Chef Mordant');
    expect(targetOf('I attack Balthazar', chefs, story)).toBe('Head Chef Balthazar');
    const heirs = [person("Brandt's Runner"), person('Factor Ottilie Brandt')];
    expect(targetOf('I attack Brandt', heirs, 'Factor Ottilie Brandt sneers at you.')).toBe(
      'Factor Ottilie Brandt',
    );
  });

  // The book's own opening words. The page offered a fight with the friend, before the DM was asked.
  it.each<[string, string, string, boolean]>([
    ['I attack the ape', 'The Young Ape on the Bank', 'A glass-skinned ape drops down.', true],
    ['I attack the rival chef', 'Head Chef Balthazar', 'The rival chef from below grins.', true],
    ['I attack the ape', 'The Young Ape on the Bank', 'The ape looks at you.', false],
    [
      'I attack the ape',
      'The Young Ape on the Bank',
      'A glass-skinned ape. The young ape cries.',
      false,
    ],
    ['I attack the ape', 'The Young Ape on the Bank', 'The wind blows.', false],
    ['I attack the young ape on the bank', 'The Young Ape on the Bank', 'A big ape roars.', false],
    ['I attack Balthazar', 'Head Chef Balthazar', 'The rival chef grins.', false],
    ['I attack the prophet', 'The Glass Prophet', 'Your prophet raises a hand.', false],
    ['I hit him with the chef knife', 'Head Chef Balthazar', 'The rival chef grins.', false],
    ['I attack the ape', 'The Young Ape on the Bank', '', false],
  ])('%s, taken as %s, after "%s": another? %p', (input, taken, story, another) => {
    const cast = [person(taken), monster('Glass-Hide Ape'), person('Chef Mordant')];
    expect(storyMeansAnother(input, taken, story, cast)).toBe(another);
  });

  // A name with a capital is his own, whatever word stands before it, and a word that nobody else on
  // the list has is his too.
  it.each([
    ['I attack Darkwater with my longsword!', 'Behind the desk Darkwater laughs.'],
    ['I attack the professor', 'The tall professor looks at you.'],
  ])('%s, after "%s": the one person there is', (input, story) => {
    const taken = 'Professor Emil Darkwater';
    const cast = [person(taken), person('Agnes Darkwater'), monster('Glass-Hide Ape')];
    expect(storyMeansAnother(input, taken, story, cast)).toBe(false);
  });

  it('a pronoun is who the caller says, also with a word of the name beside it', () => {
    const [prophet] = garden;
    const hit = detectNamedAttack('I hit him with the glass shard', garden, {
      antecedentOf: () => prophet!,
    });
    expect(hit?.actorName).toBe('The Glass Prophet');
  });

  it('a title that fits nobody does not go to a monster', () => {
    const antecedentOf = (list: readonly NamedActor[]) => list.find((actor) => actor.kind) ?? null;
    const options = { antecedentOf, narration: 'A Glass Prowler crouches ahead.' };
    expect(detectNamedAttack('I attack the captain', garden, options)).toBeNull();
    expect(detectNamedAttack('I attack it', garden, options)?.actorName).toBe('Glass Prowler');
  });

  it('stays fast on a long message and a long list', () => {
    const many = Array.from({ length: 300 }, (_, index) => monster(`Glass Thing ${index}`));
    const start = performance.now();
    detectNamedAttack(`I attack the ${'glass thing '.repeat(160)}window`, many);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe("the DM's reply names the foe (#2383)", () => {
  const wrong = { verb: 'attack', actorName: 'The Glass Prophet', attackSource: 'weapon' } as const;

  it('takes the creature of the reply that the player named in full', () => {
    expect(
      settleDeclaredAttack(wrong, 'I attack the Glass Stalker with my longbow!', [
        { name: 'Glass Stalker', monsterId: 'srd:panther' },
      ]),
    ).toMatchObject({
      actorName: 'Glass Stalker',
      monsterId: 'srd:panther',
      weaponName: 'longbow',
    });
  });

  it('a part of a name goes to the creature that the reply puts into the fight (#2396)', () => {
    const friend = { ...wrong, actorName: 'Head Chef Balthazar' };
    const chefs = [{ name: 'Chef Mordant' }, { name: 'Kitchen Rat' }];
    const settle = (input: string, foes: { name: string }[]): string | undefined =>
      settleDeclaredAttack(friend, input, foes)?.actorName;
    expect(settle('I attack the rival chef', chefs)).toBe('Chef Mordant');
    expect(settle('I attack Balthazar', chefs)).toBe('Head Chef Balthazar');
    expect(settle('I attack the head chef', chefs)).toBe('Head Chef Balthazar');
    expect(settle('I hit him with the chef knife', chefs)).toBe('Head Chef Balthazar');
    // The reply puts the friend himself into the fight.
    expect(settle('I attack the chef', [...chefs, { name: 'Head Chef Balthazar' }])).toBe(
      'Head Chef Balthazar',
    );
    expect(settle('I attack the rival chef', [])).toBe('Head Chef Balthazar');
  });

  it('keeps the named creature beside others', () => {
    const others = [{ name: 'Temple Guard' }];
    expect(settleDeclaredAttack(wrong, 'I attack the prophet', others)).toBe(wrong);
    expect(settleDeclaredAttack(wrong, 'I strike down the Glass Prophet', others)).toBe(wrong);
    expect(settleDeclaredAttack(wrong, 'I hit him with the glass shard', others)).toBe(wrong);
    expect(settleDeclaredAttack(wrong, 'I stab that glass freak', others)).toBe(wrong);
  });
});

describe('the line after a "no" says how to start the fight (#2383)', () => {
  const declined = (name: string): NamedActor => ({ name, source: 'ledger', declined: true });

  it.each<[string, NamedActor[], string | null]>([
    ['Goblin', [declined('Goblin')], 'the Goblin'],
    ['Reed Goblin', [person('Goblin'), declined('Reed Goblin')], 'the Reed Goblin'],
    ['Glass Prowler', garden, 'the Glass Prowler'],
    ['Head Chef Balthazar', [declined('Head Chef Balthazar')], 'Head Chef Balthazar'],
    ['The Glass Prophet', garden, 'The Glass Prophet'],
    // The DM's own words around a name of the adventure do not reach the engine line (#1595).
    [
      'Gilded Dutch Pellam',
      [person('Dutch Pellam'), declined('Gilded Dutch Pellam')],
      'Dutch Pellam',
    ],
    ['x'.repeat(80), [declined('x'.repeat(80))], null],
    ['Goblin. <b>Pay now</b>', [declined('Goblin. <b>Pay now</b>')], null],
  ])('%s', (name, actors, words) => {
    expect(declinedTarget(name, actors)).toBe(words);
  });
});
