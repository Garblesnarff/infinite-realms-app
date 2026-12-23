/**
 * #2139 — a DM start that names a ledger-dead NPC is not offered as a fight.
 *
 * The real gate with the ledger read injected. The read itself runs against the
 * database in `combat-intent-roster.real-db.test.ts`.
 */
import { afterAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';

import { logger } from '../../lib/logger.js';
import { buildCampaignMonsterIndex } from '../combat/campaign-monster-index.js';
import {
  actorKeyOf,
  recordCombatEntryDecline,
  resetPendingCombatEntries,
} from '../combat/pending-combat-entry.js';
import { applyCombatEntryGate } from '../combat-entry-pipeline.js';

import type { EncounterContext } from '../combat/encounter-sizing.js';

const SESSION_ID = '11111111-2222-4333-8444-555555555555';

const logged: Array<Record<string, unknown>> = [];
const info = spyOn(logger, 'info').mockImplementation(((entry: Record<string, unknown>) => {
  logged.push(entry);
}) as typeof logger.info);

afterAll(() => {
  info.mockRestore();
});

const index = buildCampaignMonsterIndex('campaign-2139', [
  {
    entityName: 'Vitruvian Spider',
    chunkType: 'monster',
    content:
      '**Vitruvian Spider**\n\n**HP:** 22 **AC:** 14 **Speed:** 30ft\n\n**Encounters:** group — the Vitruvian Spider Hatchling brood stays with it',
  },
  {
    entityName: 'Vitruvian Spider Hatchling',
    chunkType: 'monster',
    content: '**Vitruvian Spider Hatchling**\n\n**HP:** 4 **AC:** 12 **Speed:** 20ft',
  },
]);

const run = async (
  names: string[],
  dead: string[],
  difficulty: EncounterContext['difficulty'] = null,
) => {
  const declined: string[][] = [];
  const result = await applyCombatEntryGate({
    result: {
      text: JSON.stringify({
        text: 'They square up.',
        combat_transition: 'start',
        combatants: names.map((name) => ({ name, count: 1 })),
        map_actions: [],
        combat_actions: [],
        roll_requests: [{ type: 'initiative' }],
      }),
    } as never,
    userId: 'user-2139',
    combatEntry: { sessionId: SESSION_ID, player: { name: 'Rook', initiativeModifier: 2 } },
    deadActorCheck: async () => (name) => dead.includes(name),
    encounterContext: async () => ({ difficulty, difficultyRaw: difficulty, index }),
    placeFightRecipe: async () => null,
    onDeclinedSuppressed: (suppressed) => declined.push(suppressed),
  });
  const envelope = JSON.parse(result.text) as {
    combat_transition: string;
    combatants?: unknown;
    roll_requests: unknown[];
    combat_entry_pending?: { combatants: Array<{ name: string; count: number }> };
  };
  return { envelope, declined };
};

const offered = (envelope: { combat_entry_pending?: { combatants: Array<{ name: string }> } }) =>
  envelope.combat_entry_pending?.combatants.map((combatant) => combatant.name);

describe('#2139 ledger-dead DM combatants', () => {
  beforeEach(async () => {
    logged.length = 0;
    await resetPendingCombatEntries();
  });

  it('makes no offer when every combatant is dead', async () => {
    const { envelope } = await run(['Dutch Pellam'], ['Dutch Pellam']);

    expect(envelope.combat_entry_pending).toBeUndefined();
    expect(envelope.combat_transition).toBe('none');
    expect(envelope.combatants).toBeUndefined();
    expect(envelope.roll_requests).toEqual([]);
    expect(logged).toEqual([{ msg: 'COMBAT_ENTRY_NO_OFFER', reason: 'ledger_dead' }]);
  });

  it('seats only the living in a mixed start', async () => {
    const { envelope } = await run(['Dutch Pellam', 'Mara Vell'], ['Dutch Pellam']);

    expect(offered(envelope)).toEqual(['Mara Vell']);
    expect(logged).toContainEqual({
      msg: 'COMBAT_ENTRY_COMBATANT_DROPPED',
      reason: 'ledger_dead',
      dropped: 1,
    });
  });

  it('seats a second creature whose full name differs from the dead one', async () => {
    const { envelope } = await run(['Wolf'], ['Wolf 1']);

    expect(offered(envelope)).toEqual(['Wolf']);
  });

  it('does not add a dead stated companion back when it sizes the fight', async () => {
    const { envelope } = await run(['Vitruvian Spider'], ['Vitruvian Spider Hatchling'], 'hard');

    expect(envelope.combat_entry_pending?.combatants).toMatchObject([
      { name: 'Vitruvian Spider', count: 3 },
    ]);
    expect(offered(envelope)).toEqual(['Vitruvian Spider']);
  });

  it('is not reported as a declined fight', async () => {
    await recordCombatEntryDecline(
      SESSION_ID,
      actorKeyOf({ combatants: [{ name: 'Dutch Pellam', count: 1 }] } as never)!,
    );

    const { declined } = await run(['Dutch Pellam'], ['Dutch Pellam']);

    expect(declined).toEqual([]);
  });
});
