/**
 * Arcane Recovery and Natural Recovery through the real routes (#2261, 2014 SRD 5.1): a hero is
 * created, spends slots, takes a short rest and chooses the slots that come back. The use took one
 * count before and gave nothing.
 */
import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test';
import { and, desc, eq, inArray, like } from 'drizzle-orm';

import {
  campaigns,
  characterFeatures,
  characterSpellSlots,
  characters,
  classFeaturesLibrary,
  combatEncounters,
  combatParticipants,
  dialogueHistory,
  gameSessions,
  restEvents,
  spellSlotUsageLog,
} from '../../../../../db/schema/index';
import { arcaneRecoveryUseBody } from '../../../../../shared/test-fixtures/feature-use-bodies';
import { longRestInGameBody } from '../../../../../shared/test-fixtures/rest-bodies';
import {
  closeRealDb,
  describeWithDb,
  grantLegendPlan,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

import type { SpellSlotsService } from '../../../services/spell-slots-service.js';

let userId = '';

mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId, email: 'recovery@example.test', plan: 'free' },
    error: null,
  }),
}));

if (hasRealDb) {
  process.env.CORS_ORIGIN ??= 'http://localhost:5173';
  process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';
  process.env.PORT ??= '8888';
}

describeWithDb('Arcane Recovery and Natural Recovery (#2261)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  let app: { handle: (request: Request) => Promise<Response> };
  let service: typeof SpellSlotsService;
  let campaignId = '';
  let wizardId = '';
  let druidId = '';
  let plainDruidId = '';
  let sessionId = '';
  /** The same Wizard in another game. */
  let otherCampaignId = '';
  let otherSessionId = '';
  const openFight = () => `Odile is in a fight in ${campaignName}. Finish it first.`;
  const campaignName = testId('2261-recovery');

  const api = async (path: string, payload: unknown = {}) => {
    const response = await app.handle(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer test' },
        body: JSON.stringify(payload),
      }),
    );
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };

  /** The server's reason why no slot can come back now, as the Features tab reads it. */
  const blocked = async (characterId: string) => {
    const response = await app.handle(
      new Request(`http://localhost/v1/class-features/characters/${characterId}/features`, {
        headers: { authorization: 'Bearer test' },
      }),
    );
    return ((await response.json()) as { slotRecoveryBlocked?: string | null }).slotRecoveryBlocked;
  };

  /** Puts the Wizard in an active fight in the first game while `run` runs. */
  const inFight = async (run: () => Promise<void>) => {
    const [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    try {
      await db.insert(combatParticipants).values({
        encounterId,
        characterId: wizardId,
        name: 'Odile',
        participantType: 'player',
        turnOrder: 0,
        initiative: 10,
        maxHp: 30,
      });
      await run();
    } finally {
      await db.delete(combatEncounters).where(eq(combatEncounters.id, encounterId));
    }
  };

  const create = async (name: string, className: string, level: number, subclass?: string) => {
    const created = await api('/v1/characters', {
      name,
      race: 'Human',
      class: className,
      level,
      campaign_id: campaignId,
      ...(subclass ? { subclass } : {}),
      stats: {
        strength: 10,
        dexterity: 12,
        constitution: 14,
        intelligence: 16,
        wisdom: 16,
        charisma: 10,
      },
      equipment: [],
    });
    expect(created.status, JSON.stringify(created.body)).toBeLessThan(300);
    return (created.body.id ?? created.body.character?.id) as string;
  };

  const featureRow = async (characterId: string, featureName: string) => {
    const [row] = await db
      .select({ id: characterFeatures.featureId, uses: characterFeatures.usesRemaining })
      .from(characterFeatures)
      .innerJoin(classFeaturesLibrary, eq(characterFeatures.featureId, classFeaturesLibrary.id))
      .where(
        and(
          eq(characterFeatures.characterId, characterId),
          eq(classFeaturesLibrary.featureName, featureName),
        ),
      );
    return row;
  };

  const recover = async (
    characterId: string,
    payload: Record<string, unknown> = {},
    featureName = 'Arcane Recovery',
  ) =>
    api(
      `/v1/class-features/characters/${characterId}/features/${(await featureRow(characterId, featureName)).id}/use`,
      payload,
    );
  const rest = (characterId: string, type: 'short' | 'long', payload: object = {}) =>
    api(`/v1/rest/characters/${characterId}/${type}`, payload);

  /** Spent slots by level. */
  const used = async (characterId: string) => {
    const rows = await db
      .select()
      .from(characterSpellSlots)
      .where(eq(characterSpellSlots.characterId, characterId));
    return Object.fromEntries(rows.map((row) => [row.spellLevel, row.usedSlots]));
  };

  const cast = async (characterId: string, slots: number[]) => {
    for (const slotLevelUsed of slots) {
      await service.useSpellSlot(
        { characterId, spellName: 'Magic Missile', spellLevel: 1, slotLevelUsed },
        userId,
      );
    }
  };

  beforeAll(async () => {
    if (!hasRealDb) return;
    userId = testId('user-2261');
    await grantLegendPlan(userId);
    await importWithRealDb(async () => {
      const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
      const { charactersRoutes } = await import('../characters.js');
      const { classFeaturesRoutes } = await import('../class-features.js');
      const { restRoutes } = await import('../rest.js');
      service = (await import('../../../services/spell-slots-service.js')).SpellSlotsService;
      app = createRequestPipelineApp()
        .use(charactersRoutes)
        .use(classFeaturesRoutes)
        .use(restRoutes);
    });
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: campaignName })
      .returning({ id: campaigns.id });
    wizardId = await create('Odile', 'Wizard', 5);
    druidId = await create('Fern', 'Druid', 3, 'Circle of the Land');
    plainDruidId = await create('Moss', 'Druid', 3);
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId: wizardId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    [{ id: otherCampaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('2261-other') })
      .returning({ id: campaigns.id });
    [{ id: otherSessionId }] = await db
      .insert(gameSessions)
      .values({
        campaignId: otherCampaignId,
        characterId: wizardId,
        sessionNumber: 1,
        status: 'active',
      })
      .returning({ id: gameSessions.id });
  });

  beforeEach(async () => {
    for (const id of [wizardId, druidId]) {
      await db.delete(spellSlotUsageLog).where(eq(spellSlotUsageLog.characterId, id));
      await db.delete(restEvents).where(eq(restEvents.characterId, id));
      expect((await rest(id, 'long')).status).toBe(200);
    }
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    await db.delete(gameSessions).where(inArray(gameSessions.id, [sessionId, otherSessionId]));
    await db.delete(characters).where(inArray(characters.id, [wizardId, druidId, plainDruidId]));
    await db.delete(campaigns).where(inArray(campaigns.id, [campaignId, otherCampaignId]));
    await closeRealDb();
  });

  test('a level 5 Wizard chooses a 2nd and a 1st level slot, once a day', async () => {
    await cast(wizardId, [1, 1, 2, 3]);
    await rest(wizardId, 'short');
    const back = await recover(wizardId, arcaneRecoveryUseBody);
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body).toMatchObject({
      usesRemaining: 0,
      message: 'Arcane Recovery: one 2nd-level slot and one 1st-level slot came back.',
    });
    expect(await used(wizardId)).toMatchObject({ 1: 1, 2: 0, 3: 1 });

    await rest(wizardId, 'short');
    const again = await recover(wizardId);
    expect(again.status).toBe(400);
    expect(again.body.message).toBe('No uses remaining for Arcane Recovery');
    expect(await used(wizardId)).toMatchObject({ 1: 1, 2: 0, 3: 1 });

    await rest(wizardId, 'long');
    await cast(wizardId, [1]);
    await rest(wizardId, 'short');
    expect((await recover(wizardId)).status).toBe(200);
  });

  test('without a pick, the highest slot comes back', async () => {
    await cast(wizardId, [1, 2, 3]);
    await rest(wizardId, 'short');
    expect((await recover(wizardId)).body.message).toBe(
      'Arcane Recovery: one 3rd-level slot came back.',
    );
    expect(await used(wizardId)).toMatchObject({ 1: 1, 2: 1, 3: 0 });
  });

  test.each<[string, number[], 'short' | 'long' | null, number[], Record<string, unknown>, string]>(
    [
      ['no short rest', [2], null, [], {}, 'Take a short rest first'],
      ['a spell cast after the rest', [2], 'short', [1], {}, 'before you cast again'],
      ['nothing spent', [], 'short', [], {}, 'You have no spent spell slot'],
      [
        'more than half the level',
        [3, 2],
        'short',
        [],
        { option: '3+2' },
        'cannot come back together',
      ],
      [
        'a slot that was not spent',
        [1],
        'short',
        [],
        { option: '2+1' },
        'cannot come back together',
      ],
      [
        'a pick that is not a pick',
        [1],
        'short',
        [],
        { option: 'all' },
        'cannot come back together',
      ],
    ],
  )('%s: refused, and the use stays', async (_name, before, rested, after, payload, words) => {
    await cast(wizardId, before);
    if (rested) await rest(wizardId, rested);
    await cast(wizardId, after);
    const spent = await used(wizardId);
    const refused = await recover(wizardId, payload);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toContain(words);
    expect(refused.body.message).toContain('Arcane Recovery was not used.');
    expect(await used(wizardId)).toEqual(spent);
    expect((await featureRow(wizardId, 'Arcane Recovery')).uses).not.toBe(0);
  });

  test('in a fight, neither rest nor the recovery works, and nothing moves', async () => {
    await cast(wizardId, [1, 2, 3]);
    await rest(wizardId, 'short');
    const spent = await used(wizardId);
    const rests = async () =>
      (await db.select().from(restEvents).where(eq(restEvents.characterId, wizardId))).length;
    const before = await rests();
    await inFight(async () => {
      // The sheet names no game, so the words name the one with the fight.
      for (const [game, words] of [
        [{}, openFight()],
        [{ sessionId }, 'You cannot rest in a fight.'],
      ] as const) {
        for (const type of ['short', 'long'] as const) {
          const refused = await rest(wizardId, type, game);
          expect(refused.status).toBe(422);
          expect(JSON.stringify(refused.body)).toContain(words);
        }
        const refused = await recover(wizardId, { ...arcaneRecoveryUseBody, ...game });
        expect(refused.status).toBe(400);
        expect(refused.body.message).toBe(`${words} Arcane Recovery was not used.`);
      }
      expect(await blocked(wizardId)).toBe(openFight());
    });
    expect(await used(wizardId)).toEqual(spent);
    expect(await rests()).toBe(before);
    // The fight is over: the short rest before it still counts.
    expect(await blocked(wizardId)).toBeNull();
    expect((await recover(wizardId, arcaneRecoveryUseBody)).status).toBe(200);
  });

  test('a fight left open in one game stops nothing in another game', async () => {
    const { applyStoryRest } = await importWithRealDb(
      () => import('../../../services/dm/story-rest.js'),
    );
    const other = { userId, sessionId: otherSessionId, rest: undefined };
    const says = (message: string) =>
      db
        .insert(dialogueHistory)
        .values({ sessionId: otherSessionId, speakerType: 'player', message });
    await inFight(async () => {
      await cast(wizardId, [1, 2]);
      await says('I take a short rest.');
      expect(await applyStoryRest(other)).toBe('applied');
      const back = await recover(wizardId, {
        ...arcaneRecoveryUseBody,
        sessionId: otherSessionId,
      });
      expect(back.status, JSON.stringify(back.body)).toBe(200);
      expect(await used(wizardId)).toMatchObject({ 1: 0, 2: 0 });

      await cast(wizardId, [3]);
      await says('I take a long rest.');
      expect(await applyStoryRest(other)).toBe('applied');
      expect(await used(wizardId)).toMatchObject({ 3: 0 });

      // The "Rest first?" prompt of the other game.
      await cast(wizardId, [3]);
      const first = await rest(wizardId, 'long', longRestInGameBody(otherSessionId));
      expect(first.status).toBe(200);
      expect(await used(wizardId)).toMatchObject({ 3: 0 });
    });
  });

  test('a rest that the story tells in a fight gives nothing, and the chat says so', async () => {
    const { applyStoryRest } = await importWithRealDb(
      () => import('../../../services/dm/story-rest.js'),
    );
    await cast(wizardId, [1]);
    await db
      .insert(dialogueHistory)
      .values({ sessionId, speakerType: 'player', message: 'I take a long rest.' });
    await inFight(async () => {
      // A retry of the same message posts no second line.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        expect(await applyStoryRest({ userId, sessionId, rest: undefined })).toBe('in_fight');
      }
    });
    const lines = await db
      .select({ message: dialogueHistory.message })
      .from(dialogueHistory)
      .where(
        and(
          eq(dialogueHistory.sessionId, sessionId),
          like(dialogueHistory.message, '%rest in a fight%'),
        ),
      );
    expect(lines).toEqual([
      { message: '⚙️ Engine: You cannot rest in a fight. You did not get a rest.' },
    ]);
    expect(await used(wizardId)).toMatchObject({ 1: 1 });
    // The same message after the fight still gets its rest.
    expect(await applyStoryRest({ userId, sessionId, rest: undefined })).toBe('applied');
    expect(await used(wizardId)).toMatchObject({ 1: 0 });
  });

  test('the sheet knows when the recovery is open: after a short rest, until the next cast', async () => {
    await cast(wizardId, [2]);
    expect(await blocked(wizardId)).toContain('Take a short rest first');
    await rest(wizardId, 'short');
    expect(await blocked(wizardId)).toBeNull();
    await cast(wizardId, [1]);
    expect(await blocked(wizardId)).toContain('Take a short rest first');
    // A hero without the feature gets no such field.
    expect(await blocked(plainDruidId)).toBeUndefined();
  });

  test('two requests at once bring slots back one time', async () => {
    await cast(wizardId, [1, 1, 1, 2, 2]);
    await rest(wizardId, 'short');
    const answers = await Promise.all([
      recover(wizardId, arcaneRecoveryUseBody),
      recover(wizardId, arcaneRecoveryUseBody),
    ]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 400]);
    expect(await used(wizardId)).toMatchObject({ 1: 2, 2: 1 });
  });

  test('in a session, the engine line is in the chat', async () => {
    await cast(wizardId, [1]);
    await rest(wizardId, 'short');
    expect((await recover(wizardId, { sessionId })).status).toBe(200);
    const lines = await db
      .select({ message: dialogueHistory.message })
      .from(dialogueHistory)
      .where(
        and(
          eq(dialogueHistory.sessionId, sessionId),
          like(dialogueHistory.message, '%Arcane Recovery%'),
        ),
      );
    expect(lines).toEqual([
      { message: '⚙️ Engine: Arcane Recovery: one 1st-level slot came back.' },
    ]);
  });

  test('a Druid of the Land has Natural Recovery with the same rule; another Druid has none', async () => {
    await cast(druidId, [1, 1, 2]);
    await rest(druidId, 'short');
    const back = await recover(druidId, { option: '2' }, 'Natural Recovery');
    expect(back.body.message).toBe('Natural Recovery: one 2nd-level slot came back.');
    expect(await used(druidId)).toMatchObject({ 1: 2, 2: 0 });
    expect(await featureRow(plainDruidId, 'Natural Recovery')).toBeUndefined();
  });

  test('the short rest line in the chat says that it is ready, and only then', async () => {
    const { applyStoryRest } = await importWithRealDb(
      () => import('../../../services/dm/story-rest.js'),
    );
    const typedRest = async () => {
      await db.insert(dialogueHistory).values({
        sessionId,
        speakerType: 'player',
        message: 'I take a short rest.',
      });
      expect(await applyStoryRest({ userId, sessionId, rest: undefined })).toBe('applied');
      const [line] = await db
        .select({ message: dialogueHistory.message })
        .from(dialogueHistory)
        .where(
          and(
            eq(dialogueHistory.sessionId, sessionId),
            like(dialogueHistory.message, '%Short rest%'),
          ),
        )
        .orderBy(desc(dialogueHistory.createdAt))
        .limit(1);
      return line.message;
    };
    const ready = 'Arcane Recovery is ready: choose the spell slots to bring back on your sheet';

    expect(await typedRest()).not.toContain('Arcane Recovery');
    await cast(wizardId, [1]);
    expect(await typedRest()).toContain(ready);
    expect((await recover(wizardId)).status).toBe(200);
    await cast(wizardId, [1]);
    expect(await typedRest()).not.toContain('Arcane Recovery');
  });
});
