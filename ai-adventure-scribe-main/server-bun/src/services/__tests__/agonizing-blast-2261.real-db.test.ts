/**
 * Agonizing Blast through the real intent route (#2261, 2014 SRD 5.1): a Warlock who has the
 * invocation adds the Charisma modifier to each Eldritch Blast hit. The hero, the pick and the foe
 * are rows in a real Postgres; the body is what the action bar posts.
 */
import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { Elysia } from 'elysia';

import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from './fixtures/real-db.js';
import {
  campaigns,
  characterLevelChoices,
  characterConcentration,
  characterStats,
  characters,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  gameSessions,
  inventoryItems,
} from '../../../../db/schema/index';
import { formatCombatEngineParts } from '../../../../shared/combat-outcome-transcript';
import { setRngSeed } from '../../lib/rng.js';

const userId = `agonizing-blast-${process.pid}`;

mock.module('../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) =>
    request.headers.get('authorization') === `Bearer ${userId}`
      ? { user: { userId, email: 'warlock@example.test', plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' },
}));

const { createRequestPipelineApp } = await importWithRealDb(() => import('../../http-pipeline.js'));
const { intentRoutes } = await importWithRealDb(() => import('../../routes/v1/combat/intents.js'));

const app = hasRealDb
  ? createRequestPipelineApp().use(new Elysia({ prefix: '/v1/combat' }).use(intentRoutes))
  : null;

const FOE_HP = 900;

describeWithDb('Agonizing Blast (#2261)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  let campaignId: string;
  let characterId: string;
  let sessionId: string;
  let encounterId: string;
  let heroId: string;
  let foeId: string;
  let daggerId: string;

  beforeAll(async () => {
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('warlock-camp') })
      .returning({ id: campaigns.id });
    [{ id: characterId }] = await db
      .insert(characters)
      .values({
        userId,
        campaignId,
        name: 'Bram',
        level: 5,
        class: 'Warlock',
        cantrips: 'eldritch-blast,fire-bolt',
      })
      .returning({ id: characters.id });
    await db.insert(characterStats).values({
      characterId,
      strength: 16,
      dexterity: 14,
      charisma: 16,
      armorClass: 16,
      maxHitPoints: 30,
      currentHitPoints: 30,
    });
    [{ id: daggerId }] = await db
      .insert(inventoryItems)
      .values({ characterId, name: 'Dagger', itemType: 'weapon', isEquipped: true })
      .returning({ id: inventoryItems.id });
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const inserted = await db
      .insert(combatParticipants)
      .values([
        {
          encounterId,
          characterId,
          name: 'Bram',
          participantType: 'player',
          turnOrder: 0,
          initiative: 18,
          armorClass: 16,
          maxHp: 30,
          speed: 30,
        },
        {
          encounterId,
          name: 'Practice Dummy',
          participantType: 'monster',
          turnOrder: 1,
          initiative: 1,
          armorClass: 10,
          maxHp: FOE_HP,
          speed: 0,
        },
      ])
      .returning({ id: combatParticipants.id, turnOrder: combatParticipants.turnOrder });
    heroId = inserted.find((row) => row.turnOrder === 0)!.id;
    foeId = inserted.find((row) => row.turnOrder === 1)!.id;
    await db.insert(combatParticipantStatus).values([
      { participantId: heroId, currentHp: 30, maxHp: 30, isConscious: true },
      { participantId: foeId, currentHp: FOE_HP, maxHp: FOE_HP, isConscious: true },
    ]);
  });

  afterAll(async () => {
    if (!hasRealDb || !characterId) return;
    await db.delete(combatParticipants).where(eq(combatParticipants.encounterId, encounterId));
    await db.delete(combatEncounters).where(eq(combatEncounters.id, encounterId));
    await db.delete(gameSessions).where(eq(gameSessions.id, sessionId));
    await db.delete(inventoryItems).where(eq(inventoryItems.characterId, characterId));
    await db.delete(characters).where(eq(characters.id, characterId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await closeRealDb();
  });

  beforeEach(async () => {
    setRngSeed(undefined);
    await db
      .update(combatParticipants)
      .set({ damageResistances: null, damageImmunities: null })
      .where(eq(combatParticipants.id, foeId));
    await hero(WARLOCK);
  });

  interface Hero {
    class: string;
    level: number;
    classLevels?: Array<{ className: string; level: number }>;
    picks?: string[];
  }

  const WARLOCK: Hero = { class: 'Warlock', level: 5, picks: ['agonizing-blast'] };

  /** The hero's class, level and stored picks. */
  async function hero(input: Hero): Promise<void> {
    await db
      .update(characters)
      .set({
        class: input.class,
        level: input.level,
        classLevels: input.classLevels ?? null,
      })
      .where(eq(characters.id, characterId));
    await db
      .delete(characterLevelChoices)
      .where(eq(characterLevelChoices.characterId, characterId));
    if (input.picks) {
      await db.insert(characterLevelChoices).values({
        characterId,
        className: 'Warlock',
        classLevel: 2,
        kind: 'invocations',
        choice: { options: input.picks },
      });
    }
  }

  async function act(intent: Record<string, unknown>): Promise<Record<string, any>> {
    await db
      .update(combatParticipants)
      .set({ actionUsed: false, bonusActionUsed: false, reactionUsed: false })
      .where(eq(combatParticipants.id, heroId));
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: FOE_HP, isConscious: true })
      .where(eq(combatParticipantStatus.participantId, foeId));
    const [{ version }] = await db
      .select({ version: combatEncounters.version })
      .from(combatEncounters)
      .where(eq(combatEncounters.id, encounterId));
    const response = await app!.handle(
      new Request(`http://localhost/v1/combat/${encounterId}/intent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${userId}` },
        body: JSON.stringify({
          origin: 'action_bar',
          intent: {
            actorId: heroId,
            expectedVersion: version,
            actionId: testId('agonizing'),
            ...intent,
          },
        }),
      }),
    );
    const payload = (await response.json()) as Record<string, any>;
    expect(response.status, JSON.stringify(payload)).toBe(200);
    return payload.result;
  }

  const cast = async (d20: number, spell = 'Eldritch Blast'): Promise<Record<string, any>> => {
    const result = await act({
      type: 'spell',
      targetIds: [foeId],
      spellId: spell.toLowerCase().replace(' ', '-'),
      spellName: spell,
      d20,
    });
    // At level 5 there are two beams (#2271): `d20` is the first one's.
    const [target] = result.results;
    return { ...(target.strikes?.[0] ?? target), whole: result };
  };
  const blast = (result: Record<string, any>) =>
    (result.damageParts ?? []).find((part: any) => part.source === 'Agonizing Blast');
  const defences = (values: { damageResistances?: string[]; damageImmunities?: string[] }) =>
    db.update(combatParticipants).set(values).where(eq(combatParticipants.id, foeId));

  test('a hit adds the Charisma modifier, and the line and the card name it', async () => {
    const result = await cast(15);
    const [die] = result.damageRolls[0].faces;
    expect(blast(result)).toEqual({ damageType: 'force', amount: 3, source: 'Agonizing Blast' });
    expect(result.finalDamage).toBe(die + 3);
    expect(result.targetNewHp).toBe(FOE_HP - die - 3);
    const [{ line, card }] = formatCombatEngineParts(
      { action_type: 'cast_spell', actor_id: heroId, target_ids: [foeId] },
      result.whole,
      [
        { id: heroId, name: 'Bram' },
        { id: foeId, name: 'Practice Dummy' },
      ],
    );
    expect(line).toContain(`${die} force + 3 force (Agonizing Blast) = ${die + 3} damage.`);
    expect(card.effect).toContain('Agonizing Blast');
  });

  test('a critical hit doubles the die and not the modifier; a miss does nothing', async () => {
    const result = await cast(20);
    const [first, second] = result.damageRolls[0].faces;
    expect(result.finalDamage).toBe(first + second + 3);
    expect(await cast(1)).toMatchObject({ hit: false, finalDamage: 0 });
  });

  test('another cantrip and a weapon get nothing', async () => {
    const bolt = await cast(15, 'Fire Bolt');
    expect(bolt.hit).toBe(true);
    expect(blast(bolt)).toBeUndefined();
    expect(bolt.damageRolls[0].modifier).toBe(0);
    const stab = await act({ type: 'attack', targetId: foeId, weaponId: daggerId, d20: 15 });
    expect(JSON.stringify(stab)).not.toContain('Agonizing');
  });

  test('resistance halves the sum one time; an immune creature takes nothing', async () => {
    await defences({ damageResistances: ['force'] });
    const result = await cast(15);
    const [die] = result.damageRolls[0].faces;
    expect(result.finalDamage).toBe(Math.floor((die + 3) / 2));
    expect(result.damageParts[0].amount + blast(result).amount).toBe(result.finalDamage);
    await defences({ damageResistances: [], damageImmunities: ['force'] });
    expect((await cast(15)).finalDamage).toBe(0);
  });

  test('Hex on the same hit keeps its own part', async () => {
    await db
      .insert(characterConcentration)
      .values({ characterId, spellName: 'Hex', targetParticipantId: foeId } as never);
    const result = await cast(15);
    await db
      .delete(characterConcentration)
      .where(eq(characterConcentration.characterId, characterId));
    expect(result.damageParts.map((part: any) => part.source)).toEqual([
      undefined,
      'Agonizing Blast',
      'Hex',
    ]);
    const total = result.damageParts.reduce((sum: number, part: any) => sum + part.amount, 0);
    expect(result.finalDamage).toBe(total);
  });

  test.each<[string, Hero, boolean]>([
    ['level 2', { ...WARLOCK, level: 2 }, true],
    ['level 1', { ...WARLOCK, level: 1 }, false],
    ['no pick', { ...WARLOCK, picks: undefined }, false],
    ['another pick', { ...WARLOCK, picks: ['devils-sight'] }, false],
    [
      'Warlock 2 and Fighter 5',
      {
        ...WARLOCK,
        level: 7,
        classLevels: [
          { className: 'Warlock', level: 2 },
          { className: 'Fighter', level: 5 },
        ],
      },
      true,
    ],
    [
      'Warlock 1 and Fighter 6',
      {
        ...WARLOCK,
        level: 7,
        classLevels: [
          { className: 'Warlock', level: 1 },
          { className: 'Fighter', level: 6 },
        ],
      },
      false,
    ],
  ])('%s: %p', async (_name, input, applies) => {
    await hero(input);
    const result = await cast(15);
    expect(result.damageRolls[0].modifier).toBe(applies ? 3 : 0);
    expect(blast(result) !== undefined).toBe(applies);
  });
});
