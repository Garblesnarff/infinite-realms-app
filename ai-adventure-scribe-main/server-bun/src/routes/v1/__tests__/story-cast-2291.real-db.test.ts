/**
 * #2291: a spell cast outside a fight, with the sheet's Cast button or in words, through the real
 * generate route and a real database. Only the sign-in and the model are stubbed.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, mock, spyOn } from 'bun:test';
import { and, asc, eq, sql } from 'drizzle-orm';
import { Elysia } from 'elysia';

import {
  campaigns,
  characterConcentration,
  characterSpellSlots,
  characters,
  characterStats,
  dialogueHistory,
  gameSessions,
  spellSlotUsageLog,
} from '../../../../../db/schema/index';
import { SHEET_CASTS, STORED_NAME_CAST } from '../../../../../shared/test-fixtures/story-cast-2291';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db';

// More turns than one minute of the plan's limit gives.
mock.module('../../../middleware/rate-limit.js', () => ({
  planRateLimit: () => new Elysia({ name: 'test-plan-rate-limit' }),
}));

process.env.PORT ??= '8893';
process.env.CORS_ORIGIN ??= 'http://localhost:8891';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';
process.env.OPENROUTER_API_KEY ??= 'test-openrouter-key';

const real = await importWithRealDb(async () => ({
  auth: await import('../../../lib/auth'),
  ...(await import('../../../services/llm-provider-service')),
  ...(await import('../../../http-pipeline')),
  ...(await import('../llm')),
}));

const ENVELOPE = {
  text: 'The air hums.',
  options: [],
  narration_segments: [],
  roll_requests: [],
  combat_transition: 'none',
  combatants: [],
  combat_actions: [],
  map_actions: [],
  handout_actions: [],
  scene_spec: null,
};

describeWithDb('#2291 a cast outside a fight takes its slot', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const userId = testId('story-cast-2291');
  let campaignId = '';
  let characterId = '';
  let sessionId = '';
  let modelFails = false;
  let app: { handle: (request: Request) => Promise<Response> };
  const spies: Array<{ mockRestore: () => void }> = [];

  beforeAll(() => {
    app = real.createRequestPipelineApp().use(real.llmRoutes);
    spies.push(
      spyOn(real.auth, 'authenticateRequest').mockResolvedValue({
        user: { userId, email: 'user@example.test', plan: 'tester' },
        error: null,
      } as never),
      spyOn(real.LLMProviderService, 'generate').mockImplementation((async () =>
        modelFails
          ? { text: '', error: 'provider down', status: 400, provider: 'openrouter', model: 't/m' }
          : {
              text: JSON.stringify(ENVELOPE),
              provider: 'openrouter',
              model: 't/m',
              usage: { inputTokens: 1, outputTokens: 1 },
            }) as never),
    );
  });

  beforeEach(async () => {
    modelFails = false;
    await db.execute(sql`DELETE FROM ai_usage WHERE user_id = ${userId}`);
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('story-cast') })
      .returning({ id: campaigns.id });
    [{ id: characterId }] = await db
      .insert(characters)
      .values({
        userId,
        campaignId,
        name: 'Elara',
        class: 'Sorcerer',
        level: 3,
        cantrips: 'Fire Bolt',
        knownSpells: 'Burning Hands, Detect Evil and Good',
      })
      .returning({ id: characters.id });
    await db.insert(characterStats).values({
      characterId,
      charisma: 16,
      maxHitPoints: 20,
      currentHitPoints: 20,
      isConscious: true,
      vitalState: 'standing',
    });
    await db.insert(characterSpellSlots).values([
      { characterId, spellLevel: 1, totalSlots: 2, usedSlots: 0 },
      { characterId, spellLevel: 2, totalSlots: 1, usedSlots: 0 },
    ]);
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
  });
  afterEach(async () => {
    await db.delete(dialogueHistory).where(eq(dialogueHistory.sessionId, sessionId));
    await db.delete(spellSlotUsageLog).where(eq(spellSlotUsageLog.characterId, characterId));
    await db
      .delete(characterConcentration)
      .where(eq(characterConcentration.characterId, characterId));
    await db.delete(gameSessions).where(eq(gameSessions.id, sessionId));
    await db.delete(characters).where(eq(characters.id, characterId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
  });
  afterAll(async () => {
    spies.forEach((spy) => spy.mockRestore());
    await closeRealDb();
  });

  const say = (message: string) =>
    db.insert(dialogueHistory).values({ sessionId, speakerType: 'player', message });

  /** The turn for the newest player message. A Retry is this same call again. */
  const answer = async (playerInput: string, inCombat = false): Promise<string> => {
    const response = await app.handle(
      new Request('http://localhost/v1/llm/generate', {
        method: 'POST',
        headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
        body: JSON.stringify({
          prompt: `<player_input>\n${playerInput}\n</player_input>`,
          player_input: playerInput,
          sessionId,
          dmReply: { messageId: crypto.randomUUID(), inCombat },
          combatEntry: { sessionId, player: { name: 'Elara', initiativeModifier: 2 } },
          provider: 'openrouter',
          requestType: 'user',
        }),
      }),
    );
    expect(response.status).toBe(200);
    const { text } = (await response.json()) as { text: string };
    return text;
  };
  const turn = async (playerInput: string, inCombat = false): Promise<string> => {
    await say(playerInput);
    return answer(playerInput, inCombat);
  };
  const usedSlots = async (): Promise<number[]> =>
    (
      await db
        .select({ used: characterSpellSlots.usedSlots })
        .from(characterSpellSlots)
        .where(eq(characterSpellSlots.characterId, characterId))
        .orderBy(asc(characterSpellSlots.spellLevel))
    ).map((row) => row.used);
  const engineLines = async (): Promise<string[]> =>
    (
      await db
        .select({ speaker: dialogueHistory.speakerType, message: dialogueHistory.message })
        .from(dialogueHistory)
        .where(eq(dialogueHistory.sessionId, sessionId))
        .orderBy(asc(dialogueHistory.createdAt))
    )
      .filter((row) => row.speaker === 'system')
      .map((row) => row.message);

  it.each([
    ['the sheet button', SHEET_CASTS.burningHands.playerInput, 'Burning Hands'],
    ['words', 'I cast Burning Hands at the webs.', 'Burning Hands'],
    [
      'the sheet, "and" in the name',
      SHEET_CASTS.detectEvilAndGood.playerInput,
      'Detect Evil and Good',
    ],
  ])('%s: one slot, and the line says so', async (_name, playerInput, spell) => {
    await turn(playerInput);
    expect(await usedSlots()).toEqual([1, 0]);
    expect(await engineLines()).toEqual([`${spell}: 1st-level slot spent, 1 of 2 left.`]);
  });

  it('a cantrip from the sheet takes no slot', async () => {
    await turn(SHEET_CASTS.fireBolt.playerInput);
    expect(await usedSlots()).toEqual([0, 0]);
    expect(await engineLines()).toEqual(['Fire Bolt: cantrip, no slot spent.']);
  });

  it.each([
    ['the sheet button', SHEET_CASTS.burningHandsUpcast.playerInput],
    ['words', 'I cast Burning Hands at the webs.'],
  ])('%s with no 1st-level slot left takes the 2nd-level slot', async (_name, playerInput) => {
    await db
      .update(characterSpellSlots)
      .set({ usedSlots: 2 })
      .where(eq(characterSpellSlots.spellLevel, 1));
    await turn(playerInput);
    expect(await usedSlots()).toEqual([2, 1]);
    expect(await engineLines()).toEqual(['Burning Hands: 2nd-level slot spent, 0 of 1 left.']);
    // Then nothing is left, and the cast is refused.
    expect(await turn(playerInput)).toContain('Burning Hands');
    expect(await usedSlots()).toEqual([2, 1]);
    expect(await engineLines()).toHaveLength(1);
  });

  it('a Retry and a double send pay one time, a new cast pays again', async () => {
    const { playerInput } = SHEET_CASTS.burningHands;
    await say(playerInput);
    await Promise.all([answer(playerInput), answer(playerInput)]);
    await answer(playerInput);
    expect(await usedSlots()).toEqual([1, 0]);
    expect(await engineLines()).toHaveLength(1);
    await turn(playerInput);
    expect(await usedSlots()).toEqual([2, 0]);
  });

  it('a failed DM answer takes nothing, and the Retry pays one time', async () => {
    const { playerInput } = SHEET_CASTS.burningHands;
    modelFails = true;
    await turn(playerInput);
    expect(await usedSlots()).toEqual([0, 0]);
    modelFails = false;
    await answer(playerInput);
    expect(await usedSlots()).toEqual([1, 0]);
  });

  it('in a fight the engine owns the cast: this path takes nothing', async () => {
    await turn(SHEET_CASTS.burningHands.playerInput, true);
    expect(await usedSlots()).toEqual([0, 0]);
  });

  it('a tag with a stored name takes the slot, and is refused with no slot left', async () => {
    await db
      .update(characters)
      .set({ class: 'Druid', knownSpells: '', preparedSpells: STORED_NAME_CAST.spellName })
      .where(eq(characters.id, characterId));
    for (const { playerInput } of [STORED_NAME_CAST, SHEET_CASTS.createOrDestroyWater])
      await turn(playerInput);
    expect(await usedSlots()).toEqual([2, 0]);
    await turn(STORED_NAME_CAST.playerInput);
    expect(await usedSlots()).toEqual([2, 1]);
    expect(await turn(STORED_NAME_CAST.playerInput)).toContain(
      "Elara can't cast Create or Destroy Water: no 1st-level spell slots left.",
    );
    expect(await engineLines()).toHaveLength(3);
  });

  it.each([
    ['the sheet button', SHEET_CASTS.identify.playerInput],
    ['words', 'I cast Identify on the ring.'],
  ])('%s: a ritual in the book that is not prepared is a ritual', async (_name, playerInput) => {
    await db
      .update(characters)
      .set({ class: 'Wizard', knownSpells: 'identify, sleep', preparedSpells: 'Sleep' })
      .where(eq(characters.id, characterId));
    await turn(playerInput);
    expect(await usedSlots()).toEqual([0, 0]);
    await db
      .update(characterSpellSlots)
      .set({ usedSlots: characterSpellSlots.totalSlots })
      .where(eq(characterSpellSlots.characterId, characterId));
    expect(await turn(playerInput)).toContain('The air hums.');
    expect(await engineLines()).toEqual(
      Array(2).fill('Identify: cast as a ritual, no slot spent.'),
    );
  });

  it('a prepared ritual from the sheet takes a slot', async () => {
    await db
      .update(characters)
      .set({ class: 'Wizard', knownSpells: 'identify, sleep', preparedSpells: 'Sleep,Identify' })
      .where(eq(characters.id, characterId));
    await turn(SHEET_CASTS.identify.playerInput);
    expect(await usedSlots()).toEqual([1, 0]);
  });

  it('a Warlock with no pact slot left is refused, and starts no concentration', async () => {
    await db
      .update(characters)
      .set({ class: 'Warlock', knownSpells: 'hold-person' })
      .where(eq(characters.id, characterId));
    await db
      .delete(characterSpellSlots)
      .where(
        and(
          eq(characterSpellSlots.characterId, characterId),
          eq(characterSpellSlots.spellLevel, 1),
        ),
      );
    const concentrating = async () =>
      (
        await db
          .select({ id: characterConcentration.characterId })
          .from(characterConcentration)
          .where(eq(characterConcentration.characterId, characterId))
      ).length;
    await turn(SHEET_CASTS.holdPerson.playerInput);
    expect([await usedSlots(), await concentrating()]).toEqual([[1], 1]);
    await db
      .delete(characterConcentration)
      .where(eq(characterConcentration.characterId, characterId));
    expect(await turn(SHEET_CASTS.holdPerson.playerInput)).toContain(
      "Elara can't cast Hold Person: no 2nd-level spell slots left.",
    );
    expect([await usedSlots(), await concentrating()]).toEqual([[1], 0]);
  });

  it('a spell that is not prepared is refused, and the reason is true', async () => {
    await db
      .update(characters)
      .set({ class: 'Wizard', preparedSpells: 'Magic Missile' })
      .where(eq(characters.id, characterId));
    const text = await turn(SHEET_CASTS.burningHands.playerInput);
    expect(text).toContain('Elara cannot cast Burning Hands now. Prepare it on the sheet first.');
    expect(await usedSlots()).toEqual([0, 0]);
  });
});
