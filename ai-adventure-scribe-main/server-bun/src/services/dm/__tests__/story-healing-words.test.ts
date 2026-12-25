/**
 * #2291: what a story message does with a healing spell. Each sentence has one of four results: it
 * heals somebody, the player is asked, it is for a creature outside the party, or it is not a cast.
 * Pure, no database.
 */
import { describe, expect, it } from 'bun:test';

import { readStoryHealing, type PartyName } from '../story-healing-words';

const ADDA: PartyName = { id: 'adda', name: 'Adda Vale', hurt: true };
const BRAM: PartyName = { id: 'bram', name: 'Bram Stone', hurt: true };
const MIRA: PartyName = { id: 'mira', name: 'Mira', hurt: false };

/** "bram", "bram+mira", "asks", "outside", "no cast". */
const resultOf = (words: string, party: readonly PartyName[]): string => {
  const read = readStoryHealing(words, party);
  if (!read) return 'no cast';
  if (read.kind === 'unclear') return 'asks';
  return read.kind === 'outside' ? 'outside' : read.targetIds.join('+');
};

const TWO: Record<string, string[]> = {
  bram: [
    'I cast Cure Wounds on Bram.',
    'i cast cure wounds on bram stone',
    'I cast Cure Wounds on Stone.',
    'I cast Cure Wounds to Bram.',
    'I open the door and cast Cure Wounds on Bram.',
    'I gently cast Cure Wounds on Bram.',
    'I now softly cast Cure Wounds on Bram.',
    "I'll cast Cure Wounds on Bram.",
    'I will cast Cure Wounds on Bram.',
    'Then I cast Cure Wounds on Bram.',
    'I cast Cure Wounds on Bram and tell him to rest.',
    'I cast Cure Wounds on Bram. Next we go to the inn.',
    'I cast Cure Wounds on Bram, then I open the door.',
    'I cast Cure Wounds on Bram while the others watch the road.',
    'I cast Cure Wounds on Bram and wait until he wakes.',
    'I cast Cure Wounds on Bram at 2nd level.',
    'I cast Cure Wounds on Bram with my hand on his chest.',
    'I cast Cure Wounds on Bram gently.',
    'I cast Cure Wounds on Bram as the rain falls.',
    'I cast Cure Wounds on Bram, not on myself.',
    'I cast Cure Wounds on Bram Stone, the fighter.',
    'I cast Cure Wounds to close the wound on Bram.',
    'I cast Cure Wounds to heal Bram.',
    'I kneel beside Bram and softly cast Cure Wounds on Bram.',
    'I walk to the villager and cast Cure Wounds on Bram.',
    'I tell Bram to hold still and I cast Cure Wounds on Bram.',
    'I do not want to fight, so I cast Cure Wounds on Bram.',
    'I am tired. I cast Cure Wounds on Bram.',
    'After the fight, I cast Cure Wounds on Bram.',
    '"Hold still!" I cast Cure Wounds on Bram.',
    'Bram falls — I cast Cure Wounds on Bram!',
    'I use Cure Wounds on Bram.',
    'I cast Cure Wounds on my companion.',
    'I cast Prayer of Healing on Bram Stone.',
    'I heal Bram.',
    'I gently heal Bram and tell him to rest.',
    'I heal Bram with Cure Wounds.',
    'Cast Cure Wounds on Bram.',
    'Cure Wounds on Bram.',
    'I cast a glance at the door. I cast Cure Wounds on Bram.',
    '*I cast **Cure Wounds** on Bram*',
    'I cast Cure Wounds on Bram and sleep.',
    'I cast Cure Wounds on Bram and Mira casts Bless.',
  ],
  adda: [
    'I cast Cure Wounds on myself.',
    'I cast Cure Wounds on me.',
    'I heal myself.',
    'I cast Cure Wounds on Adda.',
  ],
  'adda+bram': [
    'I cast Mass Healing Word on the party.',
    'I cast Mass Healing Word on everyone, and we go on.',
    'I cast Prayer of Healing on us.',
    'I cast Mass Healing Word on myself and Bram.',
  ],
  asks: [
    // No target, or a word that names nobody.
    'I cast Cure Wounds.',
    'I cast Mass Healing Word.',
    'I cast Cure Wounds on him.',
    'I cast Cure Wounds on them.',
    'Marta is hurt. I cast Cure Wounds on her.',
    'I walk to the villager and cast Cure Wounds on her.',
    'I walk over to Bram and cast Cure Wounds.',
    'I kneel beside Bram and cast Cure Wounds on him.',
    'I cast Cure Wounds on his arm.',
    'I cast Cure Wounds on the party.',
    'I cast Cure Wounds on somebody.',
    'I cast Cure Wounds for the last time.',
    // Perhaps Bram.
    'I cast Cure Wounds on my wounded companion.',
    'I cast Cure Wounds on poor Bram.',
    'I cast Cure Wounds on Bram Ironfist.',
    "I cast Cure Wounds on Bram's arm.",
    'I cast Cure Wounds on Bram or myself.',
    'I cast Cure Wounds on Bram and the villager.',
    'I cast Mass Healing Word on Bram and Marta.',
    'Bram, I cast Cure Wounds on you.',
    // Two spells.
    'I cast Cure Wounds on Bram and Healing Word on myself.',
    'I cast Bless on Bram and Cure Wounds on myself.',
    'I cast Bless and cast Cure Wounds on Bram.',
    'I cast Cure Wounds on Bram, then Bless on myself.',
    'I cast Cure Wounds on Bram. I cast Cure Wounds on myself.',
    'I cast Light on my staff and cast Cure Wounds on Bram.',
    'I cast Cure Wounds on Bram before casting Bless on myself.',
    'I cast Protection from Evil and Good on me and Cure Wounds on Bram.',
    'I heal Bram and cast Bless on him.',
    // A plan, or taken back.
    'I cast Cure Wounds on Bram when he falls.',
    'When Bram falls, I cast Cure Wounds on Bram.',
    'I cast Cure Wounds on Bram. Never mind.',
    'I cast Cure Wounds on Bram at 2nd level with a level 3 slot.',
    'Cast Cure Wounds on me!',
    'We stop. Cure Wounds on Bram. I cast Cure Wounds.',
  ],
  outside: [
    'I cast Cure Wounds on the wounded villager.',
    'I cast Cure Wounds to the villager.',
    'I cast Cure Wounds on the old man and tell Bram to wait.',
    'I cast Cure Wounds on the priest beside me.',
    'I cast Cure Wounds on Marta.',
    'I cast Cure Wounds on Zorblax.',
    'I cast Cure Wounds on the stone golem.',
    'I cast Cure Wounds on the stone bridge.',
    "I cast Cure Wounds on Bram's horse.",
    'I cast Cure Wounds on my horse.',
    'I cast Mass Healing Word on the villagers.',
    'I cast Mass Healing Word on everyone in the village.',
  ],
  'no cast': [
    // Another word between "I" and "cast", or before "I".
    'I nearly cast Cure Wounds on Bram.',
    'I rarely cast Cure Wounds on Bram.',
    'I almost cast Cure Wounds on Bram.',
    'After I cast Cure Wounds on Bram, we rest.',
    'I dream that I cast Cure Wounds on Bram.',
    'I hope I cast Cure Wounds on Bram.',
    'I try to cast Cure Wounds on Bram.',
    'I want to cast Cure Wounds on Bram.',
    'I could cast Cure Wounds on Bram.',
    'I would kneel and cast Cure Wounds on Bram.',
    "I don't cast Cure Wounds on Bram.",
    "I won't cast Cure Wounds on Bram.",
    'I have cast Cure Wounds on Bram.',
    'Yesterday I cast Cure Wounds on Bram.',
    'Yesterday, I cast Cure Wounds on Bram.',
    'Can I cast Cure Wounds on Bram?',
    'If Bram falls, I cast Cure Wounds on him.',
    'In my dream, I cast Cure Wounds on Bram.',
    'Bram says I cast Cure Wounds on him.',
    'Mira says "I cast Cure Wounds on Bram."',
    // Somebody else.
    'The priest casts Cure Wounds on me.',
    'The priest kneels and casts Cure Wounds on Bram.',
    'I ask the priest to cast Cure Wounds on me.',
    'I ask the priest to kneel and cast Cure Wounds on Bram.',
    'I watch the priest cast Cure Wounds on Bram.',
    'Priest, cast Cure Wounds on me!',
    'Bram casts Cure Wounds on me.',
    // "I heal" is a cast only as its own clause, with nothing before it.
    'I hope I heal Bram.',
    'I bandage Bram and heal him.',
    'I bandage Bram and heal Bram.',
    'I open the door and I heal Bram.',
    'I heal him.',
    'I heal the old man with herbs.',
    'I heal Bram with a bandage.',
    'I use Lay on Hands to heal Bram.',
    'We rest, and Bram heals.',
    'Heal me!',
    // No healing spell.
    'I give Bram a healing potion.',
    'I use the healing herbs on Bram.',
    'I cast a glance at the healing word on the wall.',
    'Cure Wounds is my favourite spell.',
    'I prepare Cure Wounds.',
    'I cast Bless on Bram.',
    'I cast Bless on Bram and Shield on myself.',
  ],
};
const THREE: Record<string, string[]> = {
  bram: ['I cast Cure Wounds on Bram.'],
  'bram+mira': ['I cast Mass Healing Word on Bram and Mira.'],
  'bram+mira+adda': ['I cast Mass Healing Word on Bram, Mira and me.'],
  asks: ['I cast Cure Wounds on my companion.', 'I cast Cure Wounds on my friend.'],
};
const ALONE: Record<string, string[]> = {
  adda: ['I cast Cure Wounds.', 'I cast Cure Wounds on myself.', 'I heal myself.'],
  asks: ['Marta is hurt. I cast Cure Wounds.', 'I kneel beside Marta and cast Cure Wounds.'],
  outside: [
    'Marta is hurt. I cast Cure Wounds on her.',
    'I cast Cure Wounds on my companion.',
    'I cast Cure Wounds on Bram.',
  ],
};

const rows = (table: Record<string, string[]>): string[][] =>
  Object.entries(table).flatMap(([result, list]) => list.map((words) => [result, words]));

describe('a healing spell in the words of a story (#2291)', () => {
  it.each(rows(TWO))('with one companion, %s: %s', (result, words) => {
    expect(resultOf(words, [ADDA, BRAM])).toBe(result);
  });
  it.each(rows(THREE))('with two companions, %s: %s', (result, words) => {
    expect(resultOf(words, [ADDA, BRAM, MIRA])).toBe(result);
  });
  it.each(rows(ALONE))('a hero alone, %s: %s', (result, words) => {
    expect(resultOf(words, [ADDA])).toBe(result);
  });

  it.each([
    ['I cast Cure Wounds on Bram at 2nd level.', 2],
    ['I cast a 2nd-level Cure Wounds on Bram.', 2],
    ['I cast Cure Wounds (2nd level) on Bram.', 2],
    ['I upcast Cure Wounds on Bram to 3rd level.', 3],
    ['I cast Cure Wounds on Bram using a level 2 slot.', 2],
    ['I cast Cure Wounds on Bram, level 3, and smile.', 3],
    ['I heal Bram with a 2nd-level slot.', 2],
    ['I cast Cure Wounds on Bram.', null],
  ])('%s: the slot level is %p', (words, slotLevel) => {
    expect(readStoryHealing(words, [ADDA, BRAM])).toMatchObject({ targetIds: ['bram'], slotLevel });
  });

  it.each([
    'The Scholar',
    "Kel'Thas D'Or",
    'Mira, the Bold',
    'Salt and Pepper',
    'Dr. Voss',
    'May',
    'Emily',
    'Will',
    'Tom of the Hill',
  ])('an example with the name of %s works when it is typed', (name) => {
    const party = [ADDA, { id: 'x', name, hurt: true }, BRAM];
    expect(resultOf(`I cast Cure Wounds on ${name}.`, party)).toBe('x');
    expect(resultOf(`I cast Cure Wounds on ${name} and smile.`, party)).toBe('x');
  });

  it('two companions with one first name: the player says which', () => {
    const party = [ADDA, BRAM, { ...MIRA, name: 'Bram Oak' }];
    expect(resultOf('I cast Cure Wounds on Bram.', party)).toBe('asks');
    expect(resultOf('I heal Bram.', party)).toBe('asks');
    expect(resultOf('I cast Cure Wounds on Bram Oak.', party)).toBe('mira');
  });

  it.each([
    'cast cure wounds ',
    'I cast Cure Wounds on Bram and ',
    'and Cure Wounds ',
    'I cast Bless, ',
    'now gently ',
    'on the ',
    'I heal ',
    'a 2nd-level ',
  ])('the time for "%s" grows with the length and not with its square', (words) => {
    const time = (count: number): number => {
      const start = performance.now();
      readStoryHealing(words.repeat(count), [ADDA, BRAM]);
      readStoryHealing(`I cast Cure Wounds ${words.repeat(count)}`, [ADDA, BRAM]);
      return performance.now() - start;
    };
    time(1200);
    expect(time(1200)).toBeLessThan(100);
  });
});
