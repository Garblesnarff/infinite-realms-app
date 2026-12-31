import { expect, spyOn } from 'bun:test';

import * as spellData from '../../../data/spellData.js';

/**
 * Reading a phrase repeated 500 times is one spell look-up for each repeat and little else (#2271).
 *
 * The look-ups are about 98% of the time, so they are counted: a read that does its work twice has
 * 1,000. Each different text is looked up one time only, so all the rest is about 10 ms, and a
 * pattern that backtracks over the long text passes 100 ms. That part is processor time. The limit
 * was 1 s on the clock for everything, which also counts the time that other processes had the core:
 * a read of the usual cost failed in CI at 1,002 ms.
 */
export function expectLinearRead(phrase: string, read: (words: string) => unknown): void {
  const repeats = 500;
  const words = phrase.repeat(repeats);
  const lookUp = spellData.findPlayerCombatSpellInText;
  const found = new Map<string, ReturnType<typeof lookUp>>();
  const spy = spyOn(spellData, 'findPlayerCombatSpellInText').mockImplementation((text, held) => {
    if (!found.has(text)) found.set(text, lookUp(text, held));
    return found.get(text);
  });
  try {
    const before = process.cpuUsage();
    read(words);
    const { user, system } = process.cpuUsage(before);
    // At least one, or the reader no longer goes through the function that is counted here.
    expect(spy.mock.calls.length).toBeGreaterThan(0);
    expect(spy.mock.calls.length).toBeLessThanOrEqual(repeats + 5);
    expect((user + system) / 1000).toBeLessThan(100);
  } finally {
    spy.mockRestore();
  }
}
