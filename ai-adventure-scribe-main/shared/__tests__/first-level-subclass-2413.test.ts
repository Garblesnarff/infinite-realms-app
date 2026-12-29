import { describe, expect, it } from 'vitest';

import { firstLevelSubclassRefusal } from '../class-feature-choices';

const choice = (text: string) => ({ 'sorcerous-origin': { choice: text } });

describe('firstLevelSubclassRefusal (#2413)', () => {
  it.each<[string, string | null, string, unknown, boolean]>([
    ['an empty body subclass and no choice', 'Sorcerer', '', {}, false],
    ['a very long choice', 'Sorcerer', '', choice('x'.repeat(100_000)), true],
    ['two names at once', 'Sorcerer', 'Wild Magic', choice('Draconic Bloodline: a'), true],
    ['an ordinary word', 'Sorcerer', '', choice('Draconic'), true],
    ['an older wording of the choice', 'sorcerer', '', choice('Draconic Bloodline (Fire)'), false],
    ['a class that picks later', 'Fighter', 'Battle Master', {}, false],
    ['no class', null, 'Wild Magic', null, false],
  ])('%s', (_case, className, subclass, features, refused) => {
    expect(firstLevelSubclassRefusal(className, subclass, features) !== null).toBe(refused);
  });
});
