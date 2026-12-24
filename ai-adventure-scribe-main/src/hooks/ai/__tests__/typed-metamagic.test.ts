import { describe, expect, it } from 'vitest';

import { typedMetamagic } from '../typed-metamagic';

describe('typedMetamagic (#2261)', () => {
  it.each([
    ['I quicken my fire bolt at the goblin.', 'Fire Bolt', 'quickened'],
    ['Quicken firebolt!', 'Fire Bolt', 'quickened'],
    ["I'll quicken the fire-bolt", 'Fire Bolt', 'quickened'],
    ['I want to heighten my sacred flame', 'Sacred Flame', 'heightened'],
    ['I cast an empowered burning hands', 'Burning Hands', 'empowered'],
    ['Empower my burning hands, and roast them', 'Burning Hands', 'empowered'],
    ['I swing my dagger, then cast a quickened fire bolt', 'Fire Bolt', 'quickened'],
    ['I cast a distant chill touch at the archer', 'Chill Touch', 'distant'],
    ['I cast fire bolt with Quickened Spell', 'Fire Bolt', 'quickened'],
    ['I use my Metamagic Quickened Spell and cast fire bolt', 'Fire Bolt', 'quickened'],
    ["I quicken my fire bolt so he can't run", 'Fire Bolt', 'quickened'],
    ['“Burn!” I quicken my fire bolt.', 'Fire Bolt', 'quickened'],
  ])('%s', (message, spell, option) => {
    expect(typedMetamagic(message, spell)).toBe(option);
  });

  it.each([
    ['I cast fire bolt at the goblin'],
    ['Can I quicken my fire bolt?'],
    ['can I quicken my fire bolt'],
    ["I don't quicken my fire bolt, I just cast it"],
    ['I cast fire bolt without Quickened Spell'],
    ['If he runs, I quicken my fire bolt'],
    ['I say "I quicken my fire bolt" and cast fire bolt'],
    ["The cultist's empowered fire bolt burned me. I cast fire bolt"],
    ['The sorcerers cast an empowered fire bolt at me, so I cast fire bolt'],
    ['The cultist quickens a fire bolt'],
    ['I quicken my pace and cast fire bolt'],
    ['I quicken my ray of frost, then I cast fire bolt'],
    ['I walk to the distant fire bolt scorch marks'],
    ['I quicken my fire bolt. I empower my fire bolt.'],
    ['I cast a constructor fire bolt'],
    [''],
    [undefined],
  ])('no option: %s', (message) => {
    expect(typedMetamagic(message, 'Fire Bolt')).toBeNull();
  });

  it('stays fast on 500 repeats of each part', () => {
    const parts = ['I quicken my ', 'my the a ', 'fire bolt ', '“', '" ', 'and then , ', '. ? ! '];
    for (const part of [...parts, 'i cast an empowered fire bolt with quickened spell ']) {
      const start = performance.now();
      typedMetamagic(part.repeat(500), 'Fire Bolt');
      expect(performance.now() - start).toBeLessThan(200);
    }
  });
});
