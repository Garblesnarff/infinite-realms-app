import { describe, expect, it } from 'vitest';

import { typedMetamagic } from '../typed-metamagic';

const CREATURES = ['Vex', 'Mercy', 'Goblin Archer', "Kel'dra", 'Goblin 2'];

describe('typedMetamagic (#2261)', () => {
  it.each([
    ['I quicken my fire bolt', 'quickened'],
    ['I quicken my fire bolt at the goblin.', 'quickened'],
    ['i quicken firebolt!', 'quickened'],
    ["I'll quicken the fire-bolt", 'quickened'],
    ['I will empower my fire bolt at Goblin 2', 'empowered'],
    ['I heighten my fire bolt against him', 'heightened'],
    ['I cast a quickened fire bolt', 'quickened'],
    ['I cast an empowered Fire Bolt at the goblins!', 'empowered'],
    ["I cast my distant fire bolt at Kel'dra", 'distant'],
    ['I cast fire bolt with Quickened Spell', 'quickened'],
    ['I cast my fire bolt using my Empowered Spell.', 'empowered'],
    ['I cast fire bolt at the goblin archer with Quickened Spell', 'quickened'],
    ['I cast fire bolt with Quickened Spell at the goblin archer', 'quickened'],
  ])('an option: %s', (message, option) => {
    expect(typedMetamagic(message, 'Fire Bolt', CREATURES)).toBe(option);
  });

  it.each([
    // The sentences of the review.
    ['I cast fire bolt, then cast ray of frost with Quickened Spell'],
    ['Rather than use Quickened Spell, I cast fire bolt'],
    ['Last turn I cast a quickened fire bolt. Now I cast fire bolt'],
    ['I duck as the cultists advance and cast an empowered fire bolt at me, then I cast fire bolt'],
    ['I quicken my fire bolt, no, wait, I just cast it'],
    ['Next turn I quicken my fire bolt. This turn I cast fire bolt'],
    ['I quicken and empower my fire bolt'],
    // No declaration.
    ['I cast fire bolt at the goblin'],
    ['Can I quicken my fire bolt?'],
    ['I quicken my fire bolt?'],
    ['I quicken my fire bolt at the goblin?'],
    ["I don't quicken my fire bolt"],
    ['I never quicken my fire bolt'],
    ['I cast fire bolt without Quickened Spell'],
    ['I avoid Quickened Spell and cast fire bolt'],
    ['I refuse to quicken my fire bolt'],
    ['If he runs, I quicken my fire bolt'],
    ['I quicken my fire bolt if he runs'],
    ['I quicken my fire bolt next turn'],
    ['I quicken my fire bolt at the goblin next turn'],
    ['I quicken my fire bolt at the goblin yesterday'],
    ['I say "I quicken my fire bolt"'],
    ['"I quicken my fire bolt"'],
    // Somebody else, or something else.
    ['Mercy casts a quickened fire bolt'],
    ['The cultists cast an empowered fire bolt at me'],
    ['He says I quicken my fire bolt'],
    ['Mercy and I quicken my fire bolt'],
    ['I quicken my pace and cast fire bolt'],
    ['I quicken my ray of frost'],
    ['I walk to the distant fire bolt scorch marks'],
    // Two spells, two options, two targets.
    ['I quicken my fire bolt and my ray of frost'],
    ['I quicken my fire bolt, then I cast ray of frost'],
    ['I quicken my fire bolt at the goblin and cast ray of frost at Mercy'],
    ['I cast a quickened, empowered fire bolt'],
    ['I cast a quickened fire bolt with Empowered Spell'],
    ['I quicken my fire bolt. I empower my fire bolt.'],
    // A target that is not in the fight, or an option that is not in the game.
    ['I quicken my fire bolt at the dragon'],
    ['I quicken my fire bolt at'],
    ['I cast fire bolt with Careful Spell'],
    ['I cast a constructor fire bolt'],
    [`I quicken my fire bolt at the${' goblin'.repeat(30)}`],
    [''],
    [undefined],
  ])('no option: %s', (message) => {
    expect(typedMetamagic(message, 'Fire Bolt', CREATURES)).toBeNull();
  });

  it('stays fast on 500 repeats, and just under the length limit', () => {
    const parts = [
      'i cast fire bolt ',
      ' at',
      'at goblin with ',
      'with quickened spell ',
      ' ',
      '.',
    ];
    for (const part of parts) {
      for (const text of [part.repeat(500), part.repeat(200).slice(0, 130)]) {
        const start = performance.now();
        typedMetamagic(`I cast fire bolt at ${text}`, 'Fire Bolt', CREATURES);
        expect(performance.now() - start).toBeLessThan(50);
      }
    }
  });
});
