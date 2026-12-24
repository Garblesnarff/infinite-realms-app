/** #2177: the death `concludeEncounter` writes is the one the DM's dead line answers to. */
import { afterAll, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';

import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from './fixtures/real-db.js';

const { concludeEncounter } = await importWithRealDb(() => import('../combat/combat-ending.js'));
const { NarrativeLedgerService } = await importWithRealDb(
  () => import('../narrative/narrative-ledger-service.js'),
);
const schema = await importWithRealDb(() => import('../../../../db/schema/index.js'));
const { campaigns, gameSessions, combatEncounters, combatParticipants, combatParticipantStatus } =
  schema;

describeWithDb('scene state after a kill (#2177)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const userId = testId('dead-line-user');
  let campaignId = '';

  afterAll(async () => {
    await db.delete(gameSessions).where(eq(gameSessions.campaignId, campaignId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  test('a killed creature puts the dead line in the block', async () => {
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('camp') })
      .returning({ id: campaigns.id });
    const [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    const [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const [{ id: participantId }] = await db
      .insert(combatParticipants)
      .values({
        encounterId,
        name: 'The Jersey Devil',
        participantType: 'monster',
        turnOrder: 0,
        initiative: 10,
        armorClass: 12,
        maxHp: 12,
        speed: 30,
      })
      .returning({ id: combatParticipants.id });
    await db
      .insert(combatParticipantStatus)
      .values({
        participantId,
        currentHp: 0,
        maxHp: 12,
        isConscious: false,
        deathSavesFailures: 3,
      });

    await concludeEncounter(encounterId, sessionId, userId, 'last_hostile_defeated');

    const block = await NarrativeLedgerService.renderSceneState(sessionId, userId);
    expect(block).toContain('<authority>An entity with status state "dead" is dead now.');
  });
});
