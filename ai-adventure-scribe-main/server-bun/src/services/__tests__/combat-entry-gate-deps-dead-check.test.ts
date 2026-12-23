/**
 * #2139 — a failed dead-ledger read at seating keeps the encounter context, so sizing still runs.
 */
import { describe, expect, it, mock, spyOn } from 'bun:test';

import { buildCampaignMonsterIndex } from '../combat/campaign-monster-index.js';
import { expandDerivedCombatants, type EncounterContext } from '../combat/encounter-sizing.js';

process.env.DATABASE_URL ??= 'postgres://test.invalid/unused';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';

const context: EncounterContext = {
  difficulty: 'hard',
  difficultyRaw: 'hard',
  index: buildCampaignMonsterIndex('campaign-2139', [
    {
      entityName: 'Faceless Stalker',
      chunkType: 'monster',
      content: '**Faceless Stalker**\n\n**HP:** 12 **AC:** 13 **Speed:** 30ft',
    },
  ]),
};

mock.module('../combat/combat-entry-campaign-index.js', () => ({
  loadSessionEncounterContext: async () => context,
  loadSessionCampaignMonsterIndex: async () => context.index,
}));
mock.module('../combat/combat-intent-roster.js', () => ({
  loadDeadActorCheck: async () => {
    throw new Error('ledger read failed');
  },
  loadCombatIntentRoster: async () => ({ actors: [], deadNames: [], deadExcludedCount: 0 }),
  loadCombatIntentActorRoster: async () => [],
}));

const { combatEntryGateDeps } = await import('../combat/combat-entry-gate-deps.js');
const { combatLogger } = await import('../../lib/logger.js');

describe('#2139 seating context when the dead check rejects', () => {
  it('still loads the context, still sizes, and logs one warning', async () => {
    const warn = spyOn(combatLogger, 'warn').mockImplementation((() => {}) as never);

    const loaded = await combatEntryGateDeps.loadEncounterContext!('session-2139', 'user-2139');

    expect(loaded?.difficulty).toBe('hard');
    expect(
      expandDerivedCombatants([{ name: 'Faceless Stalker', count: 1 }], loaded!),
    ).toMatchObject([{ name: 'Faceless Stalker', count: 2 }]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatchObject({ msg: 'COMBAT_ENTRY_DEAD_LEDGER_UNAVAILABLE' });
    warn.mockRestore();
  });
});
