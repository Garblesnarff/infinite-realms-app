/** #2261: typed class features resolve through the real DM route, without a turn of the storyteller. */
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { and, eq } from 'drizzle-orm';

import {
  campaigns,
  characterFeatures,
  characterStats,
  characters,
  classFeaturesLibrary,
  combatEncounters,
  combatParticipantStatus,
  combatParticipants,
  dialogueHistory,
  gameSessions,
  tacticalMaps,
} from '../../../../../../db/schema/index';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  realDbUrl,
  testId,
} from '../../../../services/__tests__/fixtures/real-db.js';

if (hasRealDb) process.env.DATABASE_URL = realDbUrl;

const userId = testId('typed-feature-user');
mock.module('../../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId, email: 'typed@example.test', plan: 'free' },
    error: null,
  }),
}));
mock.module('../../../../lib/user-plan.js', () => ({ resolveUserPlanStrict: async () => 'free' }));
mock.module('../../../../services/ai-usage-service.js', () => ({
  AIUsageService: {
    checkQuotaAndConsume: async () => ({
      allowed: true,
      remaining: 99,
      resetAt: new Date().toISOString(),
    }),
  },
}));
const generate = mock(() => {
  throw new Error('The storyteller was asked');
});
mock.module('../../../../services/llm-provider-service.js', () => ({
  LLMProviderService: { generate },
}));

const { createRequestPipelineApp } = await importWithRealDb(
  () => import('../../../../http-pipeline.js'),
);
const { llmRoutes } = await importWithRealDb(() => import('../../llm.js'));

describeWithDb('typed class features in a fight (#2261)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const app = hasRealDb ? createRequestPipelineApp().use(llmRoutes) : null;
  let campaignId = '';
  let characterId = '';
  let sessionId = '';
  let heroId = '';
  let featureId = '';

  const enterFight = async (heroClass: string, level: number): Promise<void> => {
    [characterId, sessionId, heroId, campaignId] = Array.from({ length: 4 }, () =>
      crypto.randomUUID(),
    );
    const encounterId = crypto.randomUUID();
    const goblinId = crypto.randomUUID();
    await db.insert(campaigns).values({ id: campaignId, userId, name: 'Typed features' });
    await db.insert(characters).values({
      id: characterId,
      userId,
      ownerId: userId,
      campaignId,
      name: 'Hero',
      class: heroClass,
      level,
      classLevels: [{ className: heroClass, level }],
    });
    await db
      .insert(characterStats)
      .values({ characterId, dexterity: 16, maxHitPoints: 20, currentHitPoints: 20, speed: 30 });
    await db
      .insert(gameSessions)
      .values({ id: sessionId, campaignId, characterId, status: 'active' });
    await db
      .insert(combatEncounters)
      .values({ id: encounterId, sessionId, status: 'active', currentRound: 1, version: 1 });
    await db.insert(combatParticipants).values([
      {
        id: heroId,
        encounterId,
        characterId,
        name: 'Hero',
        participantType: 'player',
        turnOrder: 0,
        maxHp: 20,
        speed: 30,
      },
      {
        id: goblinId,
        encounterId,
        name: 'Goblin',
        participantType: 'monster',
        turnOrder: 1,
        maxHp: 10,
        speed: 30,
      },
    ]);
    await db.insert(combatParticipantStatus).values([
      { participantId: heroId, currentHp: 20, maxHp: 20, isConscious: true },
      { participantId: goblinId, currentHp: 10, maxHp: 10, isConscious: true },
    ]);
    const entity = (id: string, name: string, type: string, x: number) => ({
      ...{ id, name, type, x, y: 4, size: 'medium', speedFeet: 30, movementRemaining: 30 },
    });
    await db.insert(tacticalMaps).values({
      sessionId,
      active: true,
      state: {
        id: testId('typed-map'),
        sessionId,
        width: 12,
        height: 10,
        cells: Array.from({ length: 10 }, () =>
          Array.from({ length: 12 }, () => ({
            terrain: 'floor',
            blocksMovement: false,
            blocksSight: false,
            cover: 0,
            elevation: 0,
          })),
        ),
        entities: [entity(heroId, 'Hero', 'pc', 4), entity(goblinId, 'Goblin', 'monster', 8)],
        round: 1,
        sceneDescription: 'typed features',
      },
    });
  };

  const type = async (text: string) => {
    const response = await app!.handle(
      new Request('http://localhost/v1/llm/generate', {
        method: 'POST',
        headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' },
        body: JSON.stringify({
          prompt: text,
          player_input: text,
          sessionId,
          dmReply: { messageId: crypto.randomUUID(), inCombat: true, holdProse: true },
        }),
      }),
    );
    return (await response.json()) as { provider?: string; combatUtilityLine?: string };
  };
  const hero = async () => {
    const [row] = await db
      .select()
      .from(combatParticipants)
      .where(eq(combatParticipants.id, heroId));
    return row;
  };
  const ragesLeft = async () => {
    const [row] = await db
      .select({ uses: characterFeatures.usesRemaining })
      .from(characterFeatures)
      .where(eq(characterFeatures.characterId, characterId));
    return row.uses;
  };

  beforeEach(async () => {
    generate.mockClear();
    [{ id: featureId }] = await db
      .insert(classFeaturesLibrary)
      .values({
        className: 'Barbarian',
        featureName: 'Rage',
        levelAcquired: 1,
        description: 'Test-only Rage row, inserted by the #2261 suite.',
        usageType: 'limited_use',
        usesPerRest: 'long_rest',
        usesCount: 2,
      })
      .returning({ id: classFeaturesLibrary.id });
  });

  const learnRage = () =>
    db
      .insert(characterFeatures)
      .values({ characterId, featureId, usesRemaining: 2, isActive: true, acquiredAtLevel: 1 });

  afterEach(async () => {
    await db.delete(gameSessions).where(eq(gameSessions.id, sessionId));
    await db.delete(characters).where(eq(characters.id, characterId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await db.delete(classFeaturesLibrary).where(eq(classFeaturesLibrary.id, featureId));
  });
  afterAll(async () => {
    if (hasRealDb) await closeRealDb();
  });

  test('"I rage." takes one Rage and the bonus action, and the turn stays with the hero', async () => {
    await enterFight('Barbarian', 1);
    await learnRage();
    const body = await type('I rage.');
    expect(body.combatUtilityLine).toBe(
      '⚙️ Engine: Hero rages (1 use(s) left). Rage lasts through round 10.',
    );
    expect(generate).not.toHaveBeenCalled();
    expect(await ragesLeft()).toBe(1);
    expect(await hero()).toMatchObject({ bonusActionUsed: true, actionUsed: false });
    expect((await type('I rage.')).combatUtilityLine).toBe('Bonus action already used this turn');
    expect(await ragesLeft()).toBe(1);
  });

  test('"I rage and attack the goblin." rages, says so, and the storyteller gets the attack', async () => {
    await enterFight('Barbarian', 1);
    await learnRage();
    const body = await type('I rage and attack the goblin.');
    expect(body.combatUtilityLine).toBeUndefined();
    expect(generate).toHaveBeenCalled();
    expect(await ragesLeft()).toBe(1);
    const lines = await db
      .select({ message: dialogueHistory.message })
      .from(dialogueHistory)
      .where(
        and(eq(dialogueHistory.sessionId, sessionId), eq(dialogueHistory.speakerType, 'system')),
      );
    expect(lines.map((line) => line.message)).toEqual([
      '⚙️ Engine: Hero rages (1 use(s) left). Rage lasts through round 10.',
    ]);
  });

  test('"I rage." of a hero without Rage is the storyteller\'s', async () => {
    await enterFight('Wizard', 1);
    expect((await type('I rage.')).combatUtilityLine).toBeUndefined();
    expect(generate).toHaveBeenCalled();
    expect(await hero()).toMatchObject({ bonusActionUsed: false, actionUsed: false });
  });

  test('a Rogue hides with the bonus action, and keeps the Action and the turn', async () => {
    await enterFight('Rogue', 2);
    const body = await type('I hide as a bonus action.');
    expect(body.combatUtilityLine).toMatch(/^Hide: \d+ \(nat \d+[+-]\d+\)/);
    expect(await hero()).toMatchObject({ bonusActionUsed: true, actionUsed: false });
    expect(generate).not.toHaveBeenCalled();
  });

  test('"I dash to the wall." gives the movement and does not end the turn', async () => {
    await enterFight('Fighter', 1);
    const body = await type('I dash to the wall.');
    expect(body.combatUtilityLine).toBe('⚙️ Engine: Hero dashed and gained 30 ft of movement.');
    expect(await hero()).toMatchObject({ actionUsed: true });
    const [encounter] = await db
      .select()
      .from(combatEncounters)
      .where(eq(combatEncounters.sessionId, sessionId));
    expect(encounter).toMatchObject({ currentRound: 1, currentTurnOrder: 0 });
  });
});
