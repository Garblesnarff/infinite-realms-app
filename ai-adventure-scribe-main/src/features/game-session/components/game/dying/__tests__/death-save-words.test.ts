import { describe, expect, it } from 'vitest';

import { lastDeathSaveWords } from '../death-save-words';

const last = (roll: number, saved: boolean, successes: number, failures: number) => ({
  roll,
  saved,
  successes,
  failures,
});

describe('lastDeathSaveWords (#2402)', () => {
  it.each([
    [last(7, false, 0, 2), 'Last roll: 7. Failed. 2 of 3.'],
    [last(14, true, 1, 0), 'Last roll: 14. Saved. 1 of 3.'],
    [last(1, false, 1, 2), 'Last roll: 1. Failed. A 1 counts as two. 2 of 3.'],
  ])('says what the last save did (%o)', (save, words) => {
    expect(lastDeathSaveWords(save, save)).toBe(words);
  });

  it('counts a hit on the hero who is down since that roll', () => {
    expect(lastDeathSaveWords(last(7, false, 0, 1), { successes: 0, failures: 2 })).toBe(
      'Last roll: 7. Failed. 1 of 3. A hit since then: 2 of 3 failed.',
    );
  });

  it('says nothing after a natural 20: the hero is up', () => {
    const up = last(20, true, 0, 0);
    expect(lastDeathSaveWords(up, { successes: 0, failures: 0 })).toBeNull();
  });

  it('says nothing before the first save, or when the count is of another fall', () => {
    expect(lastDeathSaveWords(undefined, { successes: 0, failures: 0 })).toBeNull();
    expect(lastDeathSaveWords(last(7, false, 1, 2), { successes: 0, failures: 0 })).toBeNull();
  });
});
