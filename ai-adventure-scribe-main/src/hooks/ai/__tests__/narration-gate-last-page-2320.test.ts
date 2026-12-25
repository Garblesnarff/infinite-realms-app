import { expect, it, vi } from 'vitest';

import {
  lastPages,
  WITHHELD_WITHOUT_EVENT,
} from '../../../../shared/test-fixtures/last-pages-2320';
import {
  NEUTRAL_NO_EFFECT_LINE,
  enforceNarrationGate,
  narrativeTurnHasNoEngineEvent,
} from '../narration-gate';

vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/services/ai-service', () => ({ AIService: { lastRequestId: () => 'req-1' } }));
vi.mock('@/services/client-failure-reporting', () => ({ reportNarrationShadowHit: vi.fn() }));

/** The numbers of the pages an open tab does not show as written, for these fields of the reply. */
async function replacedPages(fields: Record<string, unknown>): Promise<number[]> {
  const replaced: number[] = [];
  for (const [index, [, text]] of lastPages.entries()) {
    const result = { text, ...fields };
    const gated = narrativeTurnHasNoEngineEvent({
      isInCombat: false,
      isDiceRollMessage: false,
      playerInputOrigin: 'typed',
      result,
    });
    if (!gated) continue;
    const { narration } = await enforceNarrationGate({
      narration: result,
      branch: 'narrative',
      playerMayHaveActed: true,
      regenerate: async () => result,
    });
    if (narration.text !== text) {
      expect(narration.text).toBe(NEUTRAL_NO_EFFECT_LINE);
      replaced.push(index + 1);
    }
  }
  return replaced;
}

// The server half is `dm-reply-persistence.test.ts`: it reads the same pages and the same numbers,
// so the page the server saves is the page an open tab shows (#2320).
it('an open tab shows and replaces the same last pages that the server saves and withholds', async () => {
  const ending = { summary: 'The bells ring again and the road home is open.' };
  const damage = { amount: 9, source: 'the falling roof' };
  expect(await replacedPages({ campaign_ending: ending, damage: null })).toEqual([]);
  expect(await replacedPages({ campaign_ending: null, damage })).toEqual([]);
  expect(await replacedPages({ campaign_ending: null, damage: null })).toEqual([
    ...WITHHELD_WITHOUT_EVENT,
  ]);
});
