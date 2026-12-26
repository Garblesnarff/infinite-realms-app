import { describe, expect, it } from 'bun:test';

import { declinedTarget } from '../combat-entry-declined-line.js';
import {
  detectNamedAttack,
  settleDeclaredAttack,
  type NamedActor,
} from '../declared-attack-target.js';

const person = (name: string): NamedActor => ({ name, source: 'campaign' });
const monster = (name: string): NamedActor => ({ name, source: 'campaign', kind: true });

/** The list that an adventure gives: its persons, and since #2383 its monsters. */
const roster: NamedActor[] = [
  person('The Glass Prophet'),
  person('Little Fig'),
  person('The Young Ape on the Bank'),
  person('Captain Sarah Reeves'),
  person('Bedřich'),
  person('Script-Keeper'),
  monster('Glass Prowler'),
  monster('Glass Choirling'),
  monster('Script-Spider'),
  monster('Chrono-Hound'),
  monster('The Thing Below (Avatar)'),
  monster('Reed Goblin'),
  { name: 'Goblin', source: 'ledger' },
  { name: 'Wolf 1', source: 'map' },
  { name: 'Wolf 2', source: 'map' },
];
const persons = roster.filter((actor) => !actor.kind);

const targetOf = (input: string, actors = roster, narration?: string): string | null =>
  detectNamedAttack(input, actors, { antecedent: null, narration })?.actorName ?? null;

describe('a typed attack takes the creature that the player named, or nobody (#2383)', () => {
  it.each(roster.map((actor) => actor.name))('takes %s by the whole name', (name) => {
    const spoken = name.replace(/\([^)]*\)/, '').trim();
    expect(targetOf(`I attack ${spoken}.`)).toBe(name);
    expect(targetOf(`I shoot an arrow at ${spoken}!`)).toBe(name);
  });

  it.each([
    ['I attack the Glass Prowler with my longbow!', 'Glass Prowler'],
    ['I attack the prowler', 'Glass Prowler'],
    ['i stab at the wounded hound', 'Chrono-Hound'],
    ["I stab at the prowler's neck", 'Glass Prowler'],
    ['I attack one of the prowlers', 'Glass Prowler'],
    ['I attack the goblins!', 'Goblin'],
    ['I attack the reed goblin', 'Reed Goblin'],
    ['I attack the wolves', 'Wolf 1'],
    ['I attack wolf 2', 'Wolf 2'],
    ['I strike the captain', 'Captain Sarah Reeves'],
    ['i attack bedrich', 'Bedřich'],
    ['I throw a glass shard at the prophet', 'The Glass Prophet'],
    ['I move toward the prowler and attack it', 'Glass Prowler'],
    ['I cast Fire Bolt at the hound', 'Chrono-Hound'],
    ['I attack the prowler in the shadow of the goblin statue', 'Glass Prowler'],
  ])('%s -> %s', (input, name) => {
    expect(targetOf(input)).toBe(name);
  });

  it.each([
    'I attack the glass window',
    'I smash the glass',
    'I attack the glass window next to the Glass Prophet',
    'I move toward the glass window and attack it',
    'I cast Fire Bolt at the glass wall',
    'I attack the bank guard',
    "I attack the captain's dog",
    'I attack the goblin statue',
    'I attack the goblin boss',
    'I attack the marsh hound',
    'I attack wolf 3',
    'I attack the fig',
    'I attack the fig tree',
    'I attack',
    '',
  ])('%s -> nobody', (input) => {
    expect(targetOf(input)).toBeNull();
  });

  it('gives nobody, and not a person with the same word, for a monster that is not listed', () => {
    for (const name of ['Glass Prowler', 'Glass Choirling', 'Script-Spider'])
      expect(targetOf(`I attack the ${name}.`, persons)).toBeNull();
  });

  it('a short name that two creatures share takes the one in the story, else nobody', () => {
    const hounds = [monster('Ash Hound'), monster('Bone Hound')];
    expect(targetOf('I attack the hound', hounds)).toBeNull();
    expect(targetOf('I attack the hound', hounds, 'A Bone Hound growls.')).toBe('Bone Hound');
    // The DM can bring a creature that the adventure does not know.
    expect(targetOf('I attack the hound', roster, 'You turn. The Marsh Hound leaps.')).toBeNull();
  });

  it('stays fast on a long message and a long list', () => {
    const many = Array.from({ length: 300 }, (_, index) => monster(`Glass Thing ${index}`));
    const start = performance.now();
    detectNamedAttack(`I attack the ${'glass thing '.repeat(160)}window`, many);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe("the DM's reply names the foe (#2383)", () => {
  const wrong = { verb: 'attack', actorName: 'The Glass Prophet', attackSource: 'weapon' } as const;

  it('takes the creature of the reply that the player named', () => {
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

  it('keeps the named creature when the reply adds others, and drops one that nobody named', () => {
    const others = [{ name: 'Temple Guard' }];
    expect(settleDeclaredAttack(wrong, 'I attack the prophet', others)).toBe(wrong);
    expect(settleDeclaredAttack(wrong, 'I hit him', others)).toBe(wrong);
    expect(settleDeclaredAttack(wrong, 'I attack the glass window', others)).toBeNull();
  });
});

describe('the line after a "no" says how to start the fight (#2383)', () => {
  const declined = (name: string) => ({ name, source: 'ledger', declined: true }) as const;

  it.each([
    ['Goblin', [declined('Goblin')], 'the Goblin'],
    ['Glass Prowler', roster, 'the Glass Prowler'],
    ['Head Chef Balthazar', [declined('Head Chef Balthazar')], 'Head Chef Balthazar'],
    ['The Glass Prophet', roster, 'The Glass Prophet'],
    // The DM's own words around a name of the adventure do not reach the engine line (#1595).
    [
      'Gilded Dutch Pellam',
      [person('Dutch Pellam'), declined('Gilded Dutch Pellam')],
      'Dutch Pellam',
    ],
    ['x'.repeat(80), [declined('x'.repeat(80))], null],
    ['Goblin. <b>Pay now</b>', [declined('Goblin. <b>Pay now</b>')], null],
  ] as const)('%s', (name, actors, words) => {
    const target = declinedTarget(name, actors as NamedActor[]);
    expect(target).toBe(words as string | null);
    // The printed sentence must work.
    if (target) expect(targetOf(`I attack ${target}`, actors as NamedActor[])).not.toBeNull();
  });
});
