/**
 * #2291: what a story message does with a healing spell, and how many taps it costs. A sentence
 * heals at once, or it is not a cast of the hero (0 taps), or the player gets a question (1 tap).
 * Pure, no database.
 */
import { describe, expect, it } from 'bun:test';

import { getSpellById } from '../../../data/spellData';
import { choicesFor, readStoryHealing, type PartyName } from '../story-healing-words';

const ADDA: PartyName = { id: 'adda', name: 'Adda Vale', hurt: true };
const BRAM: PartyName = { id: 'bram', name: 'Bram Stone', hurt: true };
const MIRA: PartyName = { id: 'mira', name: 'Mira', hurt: false };

/** "bram", "bram+mira", "outside", "1 tap", "for the DM". */
const resultOf = (words: string, party: readonly PartyName[]): string => {
  const read = readStoryHealing(words, party);
  if (!read) return 'for the DM';
  if (read.kind === 'question') return '1 tap';
  return read.kind === 'outside' ? 'outside' : read.targetIds.join('+');
};

const WITH_BRAM: Record<string, string[]> = {
  bram: [
    'I cast Cure Wounds on Bram.',
    'i cast cure wounds on bram stone',
    'I cast Cure Wounds on Stone.',
    'I cast Cure Wounds to Bram.',
    'I open the door and cast Cure Wounds on Bram.',
    'I walk to the villager and cast Cure Wounds on Bram.',
    'I gently cast Cure Wounds on Bram.',
    'I now softly cast Cure Wounds on Bram.',
    "I'll cast Cure Wounds on Bram.",
    'I will cast Cure Wounds on Bram.',
    'Then I cast Cure Wounds on Bram.',
    'I cast Cure Wounds on Bram and tell him to rest.',
    'I cast Cure Wounds on Bram and hope he wakes.',
    'I cast Cure Wounds on Bram who almost died.',
    'I cast Cure Wounds on Bram, who almost died.',
    'I cast Cure Wounds on Bram. Next we go to the inn.',
    'I cast Cure Wounds on Bram, then I open the door.',
    'I cast Cure Wounds on Bram while the others watch the road.',
    'I cast Cure Wounds on Bram with my hand on his chest.',
    'I cast Cure Wounds on Bram gently.',
    'I cast Cure Wounds on Bram to save him.',
    'I cast Cure Wounds on Bram before he dies.',
    'The priest nods and I cast Cure Wounds on Bram.',
    'I am tired. I cast Cure Wounds on Bram.',
    '"Hold still!" I cast Cure Wounds on Bram.',
    'Bram falls — I cast Cure Wounds on Bram!',
    'I use Cure Wounds on Bram.',
    'I cast Cure Wounds on my companion.',
    'I cast Prayer of Healing on Bram Stone.',
    'I cast a glance at the door. I cast Cure Wounds on Bram.',
    '*I cast **Cure Wounds** on Bram*',
    'I cast Cure Wounds on Bram and sleep.',
    'I cast "Cure Wounds" on Bram.',
    'I cast Cure Wounds on Bram and say "Hold still".',
    '"Hold still." I cast Cure Wounds on Bram.',
    'I cast Cure Wounds on Bram. Is he awake?',
    'I cast Cure Wounds on Bram. The priest casts Healing Word on me.',
  ],
  adda: [
    'I cast Cure Wounds on myself.',
    'I cast Cure Wounds on me.',
    'I cast Cure Wounds on self.',
    'I cast Cure Wounds on Adda.',
  ],
  'adda+bram': [
    'I cast Mass Healing Word.',
    'I cast Mass Healing Word and smile.',
    'I cast Mass Healing Word on us.',
    'I cast Mass Healing Word on all.',
    'I cast Mass Healing Word on everyone, and we go on.',
    'I cast Prayer of Healing on the party.',
  ],
  outside: ['I cast Cure Wounds on someone outside the party.'],
  '1 tap': [
    // The review: the player meant the party, paid a slot, and nobody was healed.
    'I cast Cure Wounds on my wounded leg.',
    'I cast Cure Wounds on the fighter.',
    "I cast Cure Wounds on the gash in Bram's side.",
    "I cast Cure Wounds on Bram's arm.",
    'I cast Cure Wounds on poor Bram.',
    'I cast Cure Wounds on my wounded companion.',
    'I cast Cure Wounds on my friend Bram.',
    // No target, or a word for somebody.
    'I cast Cure Wounds.',
    'I cast Cure Wounds on him.',
    'I cast Cure Wounds on them.',
    'Marta is hurt. I cast Cure Wounds on her.',
    'I walk over to Bram and cast Cure Wounds.',
    'I kneel beside Bram and cast Cure Wounds on him.',
    'I cast Cure Wounds on the party.',
    'I cast Cure Wounds to save him.',
    // Another name.
    'I cast Cure Wounds on the wounded villager.',
    'I cast Cure Wounds on Marta.',
    'I cast Cure Wounds on the stone golem.',
    'I cast Cure Wounds on Stone Golem.',
    'I cast Cure Wounds on Bram Ironfist.',
    "I cast Cure Wounds on Bram's horse.",
    'I cast Mass Healing Word on the villagers.',
    'I cast Mass Healing Word on everyone in the village.',
    'I cast Cure Wounds on Bram or myself.',
    'I cast Cure Wounds on Bram and the villager.',
    'I cast Cure Wounds on Bram and Marta.',
    'I cast Cure Wounds on Bram and myself.',
    // Other words around the cast.
    'I nearly cast Cure Wounds on Bram.',
    'After I cast Cure Wounds on Bram, we rest.',
    'I dream that I cast Cure Wounds on Bram.',
    'I kneel to cast Cure Wounds on Bram.',
    'I use my action to cast Cure Wounds on Bram.',
    'I try to cast Cure Wounds on Bram.',
    'I want to cast Cure Wounds on Bram.',
    'I could cast Cure Wounds on Bram.',
    'I tell Bram to hold still and I cast Cure Wounds on Bram.',
    'I ask the priest to kneel and cast Cure Wounds on Bram.',
    'I do not want to fight, so I cast Cure Wounds on Bram.',
    'If Bram falls, I cast Cure Wounds on Bram.',
    'I cast Cure Wounds on Bram when he falls.',
    'I cast Cure Wounds on Bram, if he lives.',
    'I raise my hand, casting Cure Wounds on Bram.',
    'Cast Cure Wounds on Bram.',
    'Adda casts Cure Wounds on Bram.',
    'I use my magic to cast Cure Wounds on Bram.',
    'I heal Bram using Cure Wounds.',
    'I cast Cure Wounds on Bram at 2nd level with a level 3 slot.',
    'I cast Cure Wounds on Bram at the highest level.',
    // Two times, or two spells.
    'I cast Cure Wounds twice on Bram.',
    'I cast Cure Wounds on Bram. Never mind.',
    // A second thought, or a second target.
    'I cast Cure Wounds on Bram, no wait, on me.',
    'I cast Cure Wounds on Bram, no, on the villager.',
    'I cast Cure Wounds on Bram and then on myself.',
    'I cast Cure Wounds on Bram and then myself.',
    'I cast Cure Wounds on Bram. Then on me.',
    'I cast Cure Wounds on Bram and also on the villager.',
    'I cast Cure Wounds on Bram, or rather Marta.',
    // The words after the target speak of the cast again.
    'I cast Cure Wounds on Bram and wait until he wakes.',
    'I cast Cure Wounds on Bram. Cancel that.',
    'I cast Cure Wounds on Bram. No! Me!',
    'I cast Cure Wounds on Bram. I use a 3rd-level slot.',
    'I cast Mass Healing Word on everyone but Bram.',
    'I cast Cure Wounds on Bram with a scroll.',
    'I cast Cure Wounds on Bram as a ritual.',
    'I cast Cure Wounds on Bram. Then Mira.',
    'I cast Cure Wounds on Bram. Hold on.',
    // A quote beside the cast.
    'I say "Hold still" and cast Cure Wounds on Bram.',
    'I say "Hold still!" and cast Cure Wounds on Bram.',
    'I shout “For the light!” and cast Cure Wounds on Bram.',
    'I shout "Cure Wounds" and cast it on Bram.',
    'I cast Cure Wounds on Bram and Healing Word on myself.',
    'I cast Bless on Bram and Cure Wounds on myself.',
    'I cast Bless and cast Cure Wounds on Bram.',
    'I cast Cure Wounds on Bram, then Bless on myself.',
    'I cast Cure Wounds on Bram. I cast Cure Wounds on myself.',
    'I cast Cure Wounds on Bram. Then I cast Bless.',
    "I don't cast Bless, I cast Cure Wounds on Marta.",
  ],
  'for the DM': [
    // A question, a denial, a quote.
    'Can I cast Cure Wounds on Bram?',
    'What if I cast Cure Wounds on Bram?',
    "I don't cast Cure Wounds on Bram.",
    'I never cast Cure Wounds.',
    "I won't cast Cure Wounds on Bram.",
    'I do not cast Cure Wounds on Bram.',
    'I do not want to cast Cure Wounds.',
    'I do not cast it.',
    'Mira says "I cast Cure Wounds on Bram."',
    // Another caster.
    'The priest casts Cure Wounds on me.',
    'The priest kneels and casts Cure Wounds on Bram.',
    'The old priest is casting Cure Wounds on me.',
    'I ask the priest to cast Cure Wounds on me.',
    'I ask Bram to use Cure Wounds.',
    'I watch the priest cast Cure Wounds on Bram.',
    'I smile when she casts Cure Wounds on Bram.',
    'Bram casts Cure Wounds on me.',
    'Priest, cast Cure Wounds on me!',
    // No "cast" or "use", or no healing spell's name.
    'I heal Bram.',
    'I bandage Bram and heal him.',
    'I heal Bram with a bandage.',
    'I use Lay on Hands to heal Bram.',
    'I give Bram a healing potion.',
    'I use the healing herbs on Bram.',
    'Cure Wounds is my favourite spell.',
    'I prepare Cure Wounds.',
    'I cast Bless on Bram.',
    'I cast Light. Cure Wounds is ready.',
  ],
};
const WITH_TWO: Record<string, string[]> = {
  bram: ['I cast Cure Wounds on Bram.'],
  mira: ['I cast Cure Wounds on Mira and hope he wakes.'],
  '1 tap': ['I cast Cure Wounds on my companion.', 'I cast Mass Healing Word on Bram and Mira.'],
};
const ALONE: Record<string, string[]> = {
  adda: ['I cast Cure Wounds on myself.', 'I cast Mass Healing Word.'],
  '1 tap': [
    'I cast Cure Wounds.',
    'I cast Cure Wounds on my companion.',
    'I cast Cure Wounds on Bram.',
  ],
};

const rows = (table: Record<string, string[]>): string[][] =>
  Object.entries(table).flatMap(([result, list]) => list.map((words) => [result, words]));

describe('a healing spell in the words of a story (#2291)', () => {
  it.each(rows(WITH_BRAM))('with one companion, %s: %s', (result, words) => {
    expect(resultOf(words, [ADDA, BRAM])).toBe(result);
  });
  it.each(rows(WITH_TWO))('with two companions, %s: %s', (result, words) => {
    expect(resultOf(words, [ADDA, BRAM, MIRA])).toBe(result);
  });
  it.each(rows(ALONE))('a hero alone, %s: %s', (result, words) => {
    expect(resultOf(words, [ADDA])).toBe(result);
  });

  it.each([
    ['I cast Cure Wounds on Bram at 2nd level.', 2],
    ['I cast a 2nd-level Cure Wounds on Bram.', 2],
    ['I cast Cure Wounds (2nd level) on Bram.', 2],
    ['I cast Cure Wounds at 3rd level on Bram and smile.', 3],
    ['I upcast Cure Wounds on Bram to 3rd level.', 3],
    ['I cast Cure Wounds on Bram using a level 2 slot.', 2],
    ['I cast Cure Wounds on Bram, level 3, and smile.', 3],
    ['I cast Cure Wounds on Bram at level two.', 2],
    ['I cast Cure Wounds on Bram L2.', 2],
    ['I cast Cure Wounds lvl 2 on Bram.', 2],
    ['I cast Cure Wounds on Bram.', null],
  ])('%s: the slot level is %p', (words, slotLevel) => {
    expect(readStoryHealing(words, [ADDA, BRAM])).toMatchObject({ targetIds: ['bram'], slotLevel });
  });

  it.each([
    ['I cast Cure Wounds on the fighter at level two.', 2],
    ['I cast Cure Wounds on the fighter with an L2 slot.', 2],
    ['I cast Cure Wounds lvl 2 on the fighter.', 2],
    ['I cast an L2 Cure Wounds on Bram.', 2],
    ['I cast Cure Wounds on Bram. I use a 3rd-level slot.', 3],
    ['I cast Cure Wounds on a lone wolf.', null],
  ])('%s: the question keeps the level %p', (words, slotLevel) => {
    expect(readStoryHealing(words, [ADDA, BRAM])).toMatchObject({ kind: 'question', slotLevel });
  });

  it.each([
    'Bram Stone',
    'The Scholar',
    "Kel'Thas D'Or",
    'Mira, the Bold',
    'Salt and Pepper',
    'Dr. Voss',
    'Bram "Bear" Oak',
    'May',
    'Emily',
    'Will',
    'Light',
    'Tom of the Hill',
    'Your Grace',
    'J. R. Oak',
  ])('each choice under a question for a party with %s is read, so one tap is enough', (name) => {
    const party = [ADDA, { id: 'x', name, hurt: true }, { ...MIRA, name: 'Mira Vale' }];
    const read = (words: string) => resultOf(words, party);
    const spells = ['cure-wounds', 'mass-healing-word'].map((id) => getSpellById(id)!);
    for (const level of [null, 3]) {
      const levels = choicesFor(spells, [name, 'myself', 'Mira Vale'], level)
        .map((choice) => readStoryHealing(choice, party))
        .map((wish) => wish && wish.slotLevel);
      expect(levels).toEqual([...Array(6).fill(level), null]);
      expect(choicesFor(spells, [name, 'myself', 'Mira Vale'], level).map(read)).toEqual([
        'x',
        'adda',
        'mira',
        'outside',
        'adda+x',
        'outside',
        'for the DM',
      ]);
    }
  });

  it('a part of a name that two have is a question', () => {
    const party = [ADDA, BRAM, { ...MIRA, name: 'Bram Oak' }];
    expect(resultOf('I cast Cure Wounds on Bram.', party)).toBe('1 tap');
    expect(resultOf('I cast Cure Wounds on Oak.', party)).toBe('mira');
    expect(resultOf('I cast Cure Wounds on Bram Oak.', party)).toBe('mira');
  });

  it.each([
    'cast cure wounds ',
    'I cast Cure Wounds on Bram and ',
    'and Cure Wounds ',
    'I cast Bless, ',
    'I never cast ',
    'ask the priest ',
    'now gently ',
    'the old priest ',
    'at 2nd level ',
    '" ',
  ])('1,200 times "%s" is read at once', (words) => {
    const time = (): number => {
      const start = performance.now();
      readStoryHealing(words.repeat(1200), [ADDA, BRAM]);
      readStoryHealing(`I cast Cure Wounds ${words.repeat(1200)}`, [ADDA, BRAM]);
      return performance.now() - start;
    };
    time();
    expect(time()).toBeLessThan(100);
  });
});
