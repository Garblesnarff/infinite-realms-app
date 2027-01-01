/**
 * #2373: the Cast menu says how many slots are left, and a spell without a slot stays in it, greyed,
 * with the reason. The real route and a real database.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see services/__tests__/fixtures/real-db.ts.
 */
import { afterAll, expect, mock, test } from 'bun:test';
import { eq } from 'drizzle-orm';

import {
  campaigns,
  characters,
  characterSpellSlots,
  characterStats,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  gameSessions,
} from '../../../../../db/schema/index';
import { CAST_MENU_TWO_SLOTS_LEFT } from '../../../../../shared/test-fixtures/cast-menu-slots-2373';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

process.env.PORT ??= '8894';
process.env.CORS_ORIGIN ??= 'http://localhost:8891';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';
process.env.NODE_ENV ??= 'test';

const userId = `cast-menu-user-${process.pid}`;

// Only authentication is replaced.
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId, email: 'player@example.test', plan: 'free' },
    error: null,
  }),
}));

const { createRequestPipelineApp } = await importWithRealDb(
  () => import('../../../http-pipeline.js'),
);
const { combatRoutes } = await importWithRealDb(() => import('../combat/index.js'));

type Row = Record<string, unknown>;

describeWithDb('spell slots in the Cast menu (#2373)', () => {
  const app = hasRealDb ? createRequestPipelineApp().use(combatRoutes) : (null as never);
  const seeded: string[] = [];

  /** A Wizard of level 5 on his turn; `slots` is what is left of 4 for each level. */
  const castMenu = async (
    slots: Record<number, number>,
    spent: { actionUsed?: boolean } = {},
  ): Promise<Row[]> => {
    const db = realDb();
    const [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('2373-cast-menu') })
      .returning({ id: campaigns.id });
    seeded.push(campaignId);
    const [{ id: characterId }] = await db
      .insert(characters)
      .values({
        userId,
        campaignId,
        name: 'Adda',
        class: 'Wizard',
        level: 5,
        cantrips: 'fire-bolt',
        knownSpells: 'magic-missile, fireball, misty-step, fireball',
        preparedSpells: 'magic-missile, fireball',
      })
      .returning({ id: characters.id });
    await db
      .insert(characterStats)
      .values({ characterId, intelligence: 16, currentHitPoints: 30, maxHitPoints: 30 });
    const levels = Object.entries(slots);
    if (levels.length) {
      await db.insert(characterSpellSlots).values(
        levels.map(([spellLevel, left]) => ({
          characterId,
          spellLevel: Number(spellLevel),
          totalSlots: 4,
          usedSlots: 4 - left,
        })),
      );
    }
    const [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    const [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const fighter = { encounterId, armorClass: 12, maxHp: 30, speed: 30 };
    const rows = await db
      .insert(combatParticipants)
      .values([
        {
          ...fighter,
          ...spent,
          characterId,
          name: 'Adda',
          participantType: 'player' as const,
          turnOrder: 0,
          initiative: 20,
        },
        {
          ...fighter,
          name: 'Wolf',
          participantType: 'monster' as const,
          turnOrder: 1,
          initiative: 9,
        },
      ])
      .returning({ id: combatParticipants.id });
    await db
      .insert(combatParticipantStatus)
      .values(
        rows.map(({ id }) => ({ participantId: id, currentHp: 30, maxHp: 30, isConscious: true })),
      );
    const response = await app.handle(
      new Request(`http://localhost/v1/combat/${encounterId}/legal-actions`),
    );
    expect(response.status).toBe(200);
    const { actions } = (await response.json()) as { actions: Row[] };
    expect(actions.at(-1)?.type).toBe('end_turn');
    return actions
      .filter((action) => action.type === 'spell' && action.label !== 'Misty Step')
      .map(({ targetIds: _ids, ...action }) => action);
  };

  afterAll(async () => {
    if (!hasRealDb) return;
    const db = realDb();
    for (const campaignId of seeded) {
      await db.delete(gameSessions).where(eq(gameSessions.campaignId, campaignId));
      await db.delete(characters).where(eq(characters.campaignId, campaignId));
      await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    }
    await closeRealDb();
  });

  test('counts the slots that are left; a spell without one stays, with the reason', async () => {
    expect(await castMenu({ 1: 2, 2: 0, 3: 0 })).toEqual(CAST_MENU_TWO_SLOTS_LEFT);
  });

  test('a higher slot is counted when the low ones are gone', async () => {
    expect((await castMenu({ 1: 0, 2: 0, 3: 1 })).slice(1)).toEqual([
      {
        type: 'spell',
        label: 'Cast Magic Missile (3rd-level slot)',
        spellId: 'magic-missile',
        slotLevel: 3,
        slotsLeft: 1,
      },
      {
        type: 'spell',
        label: 'Cast Fireball',
        spellId: 'fireball',
        slotLevel: 3,
        slotsLeft: 1,
      },
    ]);
  });

  test('no slot at all: the cantrip is live and each spell says it once', async () => {
    const menu = await castMenu({ 1: 0, 2: 0, 3: 0 });
    expect(menu.map(({ label, narrated, refusal }) => [label, narrated, refusal])).toEqual([
      ['Cast Fire Bolt', undefined, undefined],
      ['Magic Missile', true, 'You have no spell slot left.'],
      ['Fireball', true, 'You have no spell slot left.'],
    ]);
  });

  test('a hero without slot rows is offered his spells without a count, as before', async () => {
    const menu = await castMenu({});
    expect(menu.map(({ label }) => label)).toEqual([
      'Cast Fire Bolt',
      'Cast Magic Missile',
      'Cast Fireball',
    ]);
    expect(menu.some((action) => 'slotsLeft' in action || action.narrated)).toBe(false);
  });

  test('no greyed row when the Action is spent', async () => {
    expect(await castMenu({ 1: 0, 2: 0, 3: 0 }, { actionUsed: true })).toEqual([]);
  });
});
