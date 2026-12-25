/** #2291: only the healing clause of a story message must be clear. Pure, no database. */
import { describe, expect, it } from 'bun:test';

import { readStoryHealing, type PartyName } from '../story-healing-words';

const ADDA: PartyName = { id: 'adda', name: 'Adda', hurt: false };
const BRAM: PartyName = { id: 'bram', name: 'Bram Stone', hurt: true };
const MIRA: PartyName = { id: 'mira', name: 'Mira', hurt: true };
const TWO = [ADDA, BRAM];
const THREE = [ADDA, BRAM, MIRA];

const cure = (...targetIds: string[]) => ({
  kind: 'heal',
  spellId: 'cure-wounds',
  targetIds,
  slotLevel: null,
});

describe('the healing clause of a story message (#2291)', () => {
  it.each([
    'I cast Cure Wounds on Bram.',
    'i cast cure wounds on bram stone',
    'I open the door and cast Cure Wounds on Bram.',
    'I gently cast Cure Wounds on Bram.',
    'I cast Cure Wounds on Bram and tell him to rest.',
    'I cast Cure Wounds on Bram and wait until he wakes.',
    'I wait until dark and cast Cure Wounds on Bram.',
    'I walk over to Bram and cast Cure Wounds.',
    'I tell Bram to hold still and I cast Cure Wounds on him.',
    'I do not want to fight, so I cast Cure Wounds on Bram.',
    '*I cast **Cure Wounds** on Bram*',
    'I cast Cure Wounds on Bram. Next we go to the inn.',
    'I cast Cure Wounds on Bram, then I open the door.',
    'I kneel beside Bram and softly cast Cure Wounds on him.',
    'I kneel down to cast Cure Wounds on Bram while Mira watches the road.',
    'I use Cure Wounds on Bram.',
    'I use my action to cast Cure Wounds on Bram.',
    "I'll cast Cure Wounds on Bram's wounds.",
    'I cast Cure Wounds to close the wound on Bram.',
    'I cast Cure Wounds to heal Bram.',
    'I put my hand on his chest, casting Cure Wounds on Bram.',
    'I heal Bram with Cure Wounds.',
    'I heal Bram by casting Cure Wounds.',
    'With a prayer I cast Cure Wounds on my friend Bram and then sit down.',
    'Adda casts Cure Wounds on Bram.',
    'Cure Wounds on Bram.',
    'Cast Cure Wounds on Bram.',
    '"Hold still!" I cast Cure Wounds on Bram.',
    'I cast a glance at the door. I cast Cure Wounds on Bram.',
    'I cast Light on my staff and cast Cure Wounds on Bram.',
  ])('heals Bram: %s', (words) => {
    expect(readStoryHealing(words, THREE)).toEqual(cure('bram') as never);
  });

  it.each([
    ['I cast Cure Wounds on myself.', cure('adda')],
    ['I heal Bram.', { ...cure('bram'), spellId: null }],
    ['I gently heal Bram and tell him to rest.', { ...cure('bram'), spellId: null }],
    ['I cast Cure Wounds on Bram at 2nd level.', { ...cure('bram'), slotLevel: 2 }],
    ['I upcast Cure Wounds on Bram to 3rd level.', { ...cure('bram'), slotLevel: 3 }],
    ['I cast Cure Wounds (2nd level) on Bram.', { ...cure('bram'), slotLevel: 2 }],
    ['I cast a 2nd-level Cure Wounds on Bram.', { ...cure('bram'), slotLevel: 2 }],
    ['I use a 3rd-level slot to cast Cure Wounds on Bram.', { ...cure('bram'), slotLevel: 3 }],
    ['I cast Cure Wounds on Bram, level 3, and smile.', { ...cure('bram'), slotLevel: 3 }],
    ['I cast Prayer of Healing on Bram Stone.', { ...cure('bram'), spellId: 'prayer-of-healing' }],
  ])('%s', (words, wish) => {
    expect(readStoryHealing(words, THREE)).toEqual(wish as never);
  });

  it.each([
    'I cast Mass Healing Word.',
    'I cast Mass Healing Word on the party.',
    'I cast Mass Healing Word on everyone, and we go on.',
    'I cast Mass Healing Word on Bram and Mira.',
    'I cast Mass Healing Word on them.',
  ])('heals both who are hurt: %s', (words) => {
    expect(readStoryHealing(words, THREE)).toEqual({
      ...cure('bram', 'mira'),
      spellId: 'mass-healing-word',
    } as never);
  });

  it.each([
    'I cast Cure Wounds on the wounded villager.',
    'I cast Cure Wounds on the old man and tell Bram to wait.',
    'I cast Cure Wounds on Zorblax.',
    "I cast Cure Wounds on Bram's horse.",
    'I walk to the villager and cast Cure Wounds on her.',
  ])('a creature outside the party is for the DM: %s', (words) => {
    expect(readStoryHealing(words, [ADDA, { ...BRAM, hurt: false }])).toEqual({
      kind: 'outside',
      spellId: 'cure-wounds',
    });
  });

  it.each([
    ['I cast Cure Wounds on him.', 'who'],
    ['I cast Cure Wounds.', 'who'],
    ['I cast Cure Wounds on the party.', 'who'],
    ['I walk to the villager and cast Cure Wounds on him.', 'who'],
    ['I cast Cure Wounds on Bram. I cast Cure Wounds on Mira.', 'two casts'],
    ['I cast Bless and cast Cure Wounds on Bram.', 'two casts'],
    ['I cast Cure Wounds on Bram when he falls.', 'words'],
    ['I cast Cure Wounds on Bram. Never mind.', 'words'],
    ['I ask the priest to kneel and cast Cure Wounds on Bram.', 'words'],
    ['I cast Cure Wounds on Bram at 2nd level with a 3rd-level slot.', 'words'],
  ])('asks: %s', (words, why) => {
    expect(readStoryHealing(words, THREE)).toMatchObject({ kind: 'unclear', why });
  });

  it('"him" is the only companion', () => {
    expect(readStoryHealing('I cast Cure Wounds on him.', TWO)).toEqual(cure('bram') as never);
  });

  it.each([
    'The priest casts Cure Wounds on me.',
    'The priest kneels and casts Cure Wounds on Bram.',
    'I ask the priest to cast Cure Wounds on me.',
    'I beg the priest to cast Cure Wounds on me.',
    'I watch the priest cast Cure Wounds on Bram.',
    'Priest, cast Cure Wounds on me!',
    'Bram casts Cure Wounds on Mira.',
    'Can I cast Cure Wounds on Bram?',
    'If Bram falls, I cast Cure Wounds on him.',
    "I don't cast Cure Wounds on Bram.",
    'I could heal Bram.',
    'I would kneel and cast Cure Wounds on Bram.',
    "I won't cast Cure Wounds on Bram.",
    'I should cast Cure Wounds on Bram.',
    "I don't heal Bram.",
    'Mira says "I cast Cure Wounds on Bram."',
    'Yesterday I cast Cure Wounds on Bram.',
    'I heal the old man with herbs.',
    'I heal Bram with a bandage.',
    'I use Lay on Hands to heal Bram.',
    'I take a potion from my bag and heal Bram with it.',
    'I give Bram a healing potion.',
    'I use the healing herbs on Bram.',
    'Heal me!',
    'We rest, and Bram heals.',
    'I cast a glance at the healing word on the wall.',
    'Cure Wounds is my favourite spell.',
    'I cast Bless on Bram.',
  ])('is no healing spell of the hero: %s', (words) => {
    expect(readStoryHealing(words, THREE)).toBeNull();
  });

  it.each(['The Scholar', "Kel'Thas D'Or", 'Mira, the Bold', 'Salt and Pepper', 'Dr. Voss', 'May'])(
    'an example with the name of %s works when it is typed',
    (name) => {
      const party = [ADDA, { id: 'x', name, hurt: true }, MIRA];
      expect(readStoryHealing(`I cast Cure Wounds on ${name}.`, party)).toEqual(cure('x') as never);
    },
  );

  it('the article in the name of a hero is not the hero', () => {
    const party = [{ ...ADDA, name: 'The Scholar' }, BRAM];
    expect(readStoryHealing('The priest casts Cure Wounds on Bram.', party)).toBeNull();
    expect(readStoryHealing('The Scholar casts Cure Wounds on Bram.', party)).toEqual(
      cure('bram') as never,
    );
  });

  it('"I heal him" with nobody else in the party is the story\'s', () => {
    expect(readStoryHealing('I heal him.', [ADDA])).toBeNull();
    expect(readStoryHealing('I cast Cure Wounds on him.', [ADDA])).toMatchObject({
      kind: 'outside',
    });
  });

  it('two companions with one first name: the player says which', () => {
    const party = [ADDA, BRAM, { ...MIRA, name: 'Bram Oak' }];
    expect(readStoryHealing('I cast Cure Wounds on Bram.', party)).toMatchObject({ why: 'who' });
    expect(readStoryHealing('I cast Cure Wounds on Bram Oak.', party)).toEqual(
      cure('mira') as never,
    );
  });

  it.each(['I cast ', 'on Bram and ', 'I kneel to ', 'a 2nd-level ', 'I now ', 'softly ', 'heal '])(
    'reads 500 times "%s" at once',
    (words) => {
      const start = performance.now();
      readStoryHealing(`I cast Cure Wounds on Bram ${words.repeat(500)}`, THREE);
      readStoryHealing(`${words.repeat(500)} cast Cure Wounds on Bram`, THREE);
      expect(performance.now() - start).toBeLessThan(500);
    },
  );
});
