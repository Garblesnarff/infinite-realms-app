/**
 * #2291: a healing spell outside a fight, with the sheet's Cast button or in words, through the real
 * generate route and a real database. Only the sign-in and the model are stubbed.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, mock, spyOn } from 'bun:test';
import { and, asc, eq, sql } from 'drizzle-orm';
import { Elysia } from 'elysia';

import {
  campaigns,
  characterSpellSlots,
  characters,
  characterStats,
  characterSubclasses,
  dialogueHistory,
  gameSessions,
  sessionCompanions,
  spellSlotUsageLog,
} from '../../../../../db/schema/index';
import { HEALING_QUESTION } from '../../../../../shared/test-fixtures/healing-question-2291';
import { SHEET_CASTS } from '../../../../../shared/test-fixtures/story-cast-2291';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db';

// Every request of this file comes from one address.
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

describeWithDb('#2291 a healing spell outside a fight heals', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const userId = testId('story-healing-2291');
  let campaignId = '';
  let characterId = '';
  let sessionId = '';
  let bramId = '';
  let modelFails = false;
  let reply: Record<string, unknown> = {};
  let asked: Array<{ prompt: string }> = [];
  let app: { handle: (request: Request) => Promise<Response> };
  const spies: Array<{ mockRestore: () => void }> = [];

  beforeAll(() => {
    app = real.createRequestPipelineApp().use(real.llmRoutes);
    spies.push(
      spyOn(real.auth, 'authenticateRequest').mockResolvedValue({
        user: { userId, email: 'user@example.test', plan: 'tester' },
        error: null,
      } as never),
      spyOn(real.LLMProviderService, 'generate').mockImplementation((async (request: {
        prompt: string;
      }) => {
        asked.push(request);
        return modelFails
          ? { text: '', error: 'provider down', status: 400, provider: 'openrouter', model: 't/m' }
          : {
              text: JSON.stringify({ ...ENVELOPE, ...reply }),
              provider: 'openrouter',
              model: 't/m',
              usage: { inputTokens: 1, outputTokens: 1 },
            };
      }) as never),
    );
  });

  beforeEach(async () => {
    modelFails = false;
    reply = {};
    asked = [];
    await db.execute(sql`DELETE FROM ai_usage WHERE user_id = ${userId}`);
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('story-cast') })
      .returning({ id: campaigns.id });
    [{ id: characterId }, { id: bramId }] = await db
      .insert(characters)
      .values([
        {
          userId,
          campaignId,
          name: 'Adda',
          class: 'Cleric',
          level: 5,
          cantrips: 'Sacred Flame',
          preparedSpells: 'Cure Wounds, Healing Word, Mass Healing Word, Prayer of Healing, Bless',
        },
        { userId, campaignId, name: 'Bram Stone', class: 'Fighter', level: 5 },
      ])
      .returning({ id: characters.id });
    await db.insert(characterStats).values(
      [characterId, bramId].map((id) => ({
        characterId: id,
        wisdom: 16,
        maxHitPoints: 60,
        currentHitPoints: 60,
        isConscious: true,
        vitalState: 'standing' as const,
      })),
    );
    await db.insert(characterSpellSlots).values([
      { characterId, spellLevel: 1, totalSlots: 4, usedSlots: 0 },
      { characterId, spellLevel: 2, totalSlots: 3, usedSlots: 0 },
      { characterId, spellLevel: 3, totalSlots: 2, usedSlots: 0 },
    ]);
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
  });
  afterEach(async () => {
    await db.delete(dialogueHistory).where(eq(dialogueHistory.sessionId, sessionId));
    await db.delete(spellSlotUsageLog).where(eq(spellSlotUsageLog.characterId, characterId));
    await db.delete(sessionCompanions).where(eq(sessionCompanions.sessionId, sessionId));
    await db.delete(gameSessions).where(eq(gameSessions.id, sessionId));
    await db.delete(characters).where(eq(characters.campaignId, campaignId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
  });
  afterAll(async () => {
    spies.forEach((spy) => spy.mockRestore());
    await closeRealDb();
  });

  const say = (message: string) =>
    db.insert(dialogueHistory).values({ sessionId, speakerType: 'player', message });

  /** The turn for the newest player message. A Retry is this same call again. */
  const answer = async (
    playerInput: string,
    inCombat = false,
  ): Promise<{ text: string; combatUtilityLine?: string }> => {
    const response = await app.handle(
      new Request('http://localhost/v1/llm/generate', {
        method: 'POST',
        headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
        body: JSON.stringify({
          prompt: `<player_input>\n${playerInput}\n</player_input>`,
          player_input: playerInput,
          sessionId,
          dmReply: { messageId: crypto.randomUUID(), inCombat },
          combatEntry: { sessionId, player: { name: 'Adda', initiativeModifier: 2 } },
          provider: 'openrouter',
          requestType: 'user',
        }),
      }),
    );
    expect(response.status).toBe(200);
    return (await response.json()) as { text: string; combatUtilityLine?: string };
  };
  const turn = async (playerInput: string, inCombat = false) => {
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

  const setHp = (
    id: string,
    currentHitPoints: number,
    vitalState: 'standing' | 'dying' | 'dead' = 'standing',
  ) =>
    db
      .update(characterStats)
      .set({ currentHitPoints, vitalState, isConscious: vitalState === 'standing' })
      .where(eq(characterStats.characterId, id));
  const hpOf = async (id: string): Promise<number> =>
    (
      await db
        .select({ hp: characterStats.currentHitPoints })
        .from(characterStats)
        .where(eq(characterStats.characterId, id))
    )[0].hp;
  const bramJoins = () =>
    db.insert(sessionCompanions).values({ sessionId, characterId: bramId, status: 'active' });
  /** The player is asked or told, the DM is not called, and nothing moved. */
  const expectAsks = async (playerInput: string, words: string) => {
    const before = [await hpOf(characterId), await hpOf(bramId), await usedSlots()];
    const [{ units: unitsBefore }] = await db.execute<{ units: number }>(
      sql`SELECT COALESCE(SUM(units), 0)::int AS units FROM ai_usage WHERE user_id = ${userId}`,
    );
    const answered = await turn(playerInput);
    expect(answered.combatUtilityLine).toContain(words);
    expect(asked).toHaveLength(0);
    expect(await engineLines()).toEqual([]);
    // The turn's unit is back: no model was asked.
    const [{ units }] = await db.execute<{ units: number }>(
      sql`SELECT COALESCE(SUM(units), 0)::int AS units FROM ai_usage WHERE user_id = ${userId}`,
    );
    expect(units - unitsBefore).toBe(0);
    expect([await hpOf(characterId), await hpOf(bramId), await usedSlots()]).toEqual(before);
  };

  it.each([
    ['typed on myself', 'I cast Cure Wounds on myself.'],
    ['typed on me', 'I cast Cure Wounds on me.'],
    ['the sheet button', SHEET_CASTS.cureWounds.playerInput],
  ])('%s: the hit points, one slot, one line, and the DM reads the fact', async (_n, words) => {
    await setHp(characterId, 3);
    reply = {
      roll_requests: [
        { type: 'damage', formula: '1d8+3', purpose: 'Cure Wounds healing' },
        { type: 'damage', formula: '1d8+3', purpose: 'Hit points restored' },
        { type: 'check', formula: '1d20', purpose: 'Perception', dc: 12 },
      ],
    };
    const { text } = await turn(words);
    const hp = await hpOf(characterId);
    expect(hp).toBeGreaterThanOrEqual(3 + 1 + 3);
    expect(hp).toBeLessThanOrEqual(3 + 8 + 3);
    expect(await usedSlots()).toEqual([1, 0, 0]);
    const line = `Cure Wounds: Adda regains ${hp - 3} hit points (1d8 + 3 = ${hp - 3}) and is now at ${hp} HP. 1st-level slot spent, 3 of 4 left.`;
    expect(await engineLines()).toEqual([line]);
    expect(asked).toHaveLength(1);
    expect(asked[0].prompt).toContain(
      `<healing_spell>The player cast a healing spell. The engine has already resolved it: ${line} Do NOT request a roll for it.`,
    );
    const envelope = JSON.parse(text);
    expect(envelope.engine_lines).toEqual([line]);
    // The engine rolled the healing. The other roll stays.
    expect(envelope.roll_requests.map((r: { purpose: string }) => r.purpose)).toEqual([
      'Perception',
    ]);
  });

  it('a companion, by the first name, with the slot that the player names', async () => {
    await bramJoins();
    await setHp(characterId, 10);
    await setHp(bramId, 0, 'dying');
    await turn('I cast Cure Wounds on Bram at 2nd level.');
    const hp = await hpOf(bramId);
    expect(hp).toBeGreaterThanOrEqual(5);
    expect(await hpOf(characterId)).toBe(10);
    expect(await usedSlots()).toEqual([0, 1, 0]);
    expect((await engineLines())[0]).toContain(
      `(2d8 + 3 = ${hp}) and is now at ${hp} HP. Bram Stone wakes up.`,
    );
  });

  it('the sheet button heals the only one who is hurt, and asks when two are', async () => {
    await bramJoins();
    await setHp(bramId, 20);
    await turn(SHEET_CASTS.cureWounds.playerInput);
    expect(await hpOf(bramId)).toBeGreaterThan(20);
    await db.delete(dialogueHistory).where(eq(dialogueHistory.sessionId, sessionId));
    asked = [];
    await setHp(characterId, 20);
    await expectAsks(
      SHEET_CASTS.cureWounds.playerInput,
      'Who gets Cure Wounds? Nothing is spent yet.',
    );
  });

  it.each([
    ['the sheet, Mass Healing Word', SHEET_CASTS.massHealingWord.playerInput, 2],
    ['words, Prayer of Healing', 'I cast Prayer of Healing on the party.', 1],
  ])('%s heals everybody who is hurt', async (_n, words, slotIndex) => {
    await bramJoins();
    await setHp(characterId, 20);
    await setHp(bramId, 20);
    await turn(words);
    expect(await hpOf(characterId)).toBeGreaterThan(20);
    expect(await hpOf(bramId)).toBeGreaterThan(20);
    expect((await usedSlots())[slotIndex]).toBe(1);
    expect(await engineLines()).toHaveLength(1);
  });

  it('a Life cleric 6: Disciple of Life and Blessed Healer count', async () => {
    await bramJoins();
    await db
      .insert(characterSubclasses)
      .values({ characterId, className: 'Cleric', subclassName: 'Life Domain', chosenAtLevel: 1 });
    await db.update(characters).set({ level: 6 }).where(eq(characters.id, characterId));
    await setHp(characterId, 20);
    await setHp(bramId, 20);
    await turn('I cast Cure Wounds on Bram Stone.');
    const [line] = await engineLines();
    expect(line).toContain('(+3 Disciple of Life)');
    expect(line).toContain('Adda regains 3 hit points (Blessed Healer) and is now at 23 HP.');
    expect(await hpOf(characterId)).toBe(23);
  });

  it.each([
    ['full health', 'I cast Cure Wounds on myself.', 'Adda is already at full health'],
    [
      'full health, the sheet',
      SHEET_CASTS.cureWounds.playerInput,
      'Nobody in your party is hurt. Nothing is spent yet.',
    ],
    ['a plan', 'I cast Cure Wounds on myself when I fall.', 'Who gets Cure Wounds?'],
    ['no target', 'I cast Cure Wounds.', 'Who gets Cure Wounds?'],
    ['two casts', 'I cast Cure Wounds on myself. I cast Bless.', 'Who gets Cure Wounds?'],
    ['a slot that is too low', 'I cast Mass Healing Word at 1st level.', 'needs a slot of level 3'],
  ])('%s: asks, and spends nothing', (_n, words, answer) => expectAsks(words, answer));

  it.each([
    ['dying', 'at 0 hit points'],
    ['dead', 'dead'],
  ] as const)('a hero who is %s does not cast', async (state, words) => {
    await bramJoins();
    await setHp(characterId, 0, state);
    await setHp(bramId, 20);
    for (const message of [
      'I cast Cure Wounds on myself.',
      'I cast Cure Wounds on Bram.',
      'I cast Cure Wounds on someone outside the party.',
      SHEET_CASTS.cureWounds.playerInput,
    ]) {
      await expectAsks(message, `Adda is ${words} and cannot cast a spell. Nothing was spent.`);
    }
  });

  /** The choices under a question, as the player reads and taps them. */
  const choicesOf = (line = ''): string[] =>
    [...line.matchAll(/^[A-Z]\. (.+)$/gm)].map(([, choice]) => choice);

  it('a question: the most hurt first, nothing is spent, and one tap heals', async () => {
    await bramJoins();
    await setHp(characterId, 50);
    await setHp(bramId, 20);
    const { combatUtilityLine } = await turn(HEALING_QUESTION.playerInput);
    expect(combatUtilityLine).toBe(HEALING_QUESTION.line);
    expect(choicesOf(combatUtilityLine)).toEqual([...HEALING_QUESTION.choices]);
    expect([asked.length, await usedSlots()]).toEqual([0, [0, 0, 0]]);
    await turn(HEALING_QUESTION.choices[0]);
    expect(await hpOf(bramId)).toBeGreaterThan(20);
    expect([asked.length, await usedSlots()]).toEqual([1, [0, 1, 0]]);
  });

  it('the choice for somebody else: the slot goes, and the DM tells the effect', async () => {
    await bramJoins();
    const { combatUtilityLine } = await turn('I cast Cure Wounds on the wounded villager.');
    const words = choicesOf(combatUtilityLine).at(-2)!;
    expect(words).toBe('I cast Cure Wounds on someone outside the party.');
    await say(words);
    await answer(words);
    await answer(words);
    expect(await usedSlots()).toEqual([1, 0, 0]);
    expect(await engineLines()).toEqual(['Cure Wounds: 1st-level slot spent, 3 of 4 left.']);
    // The DM reads the player's words, and no fact of the engine.
    expect(asked.map(({ prompt }) => prompt)).toEqual(
      Array(2).fill(`<player_input>\n${words}\n</player_input>`),
    );
    expect([await hpOf(characterId), await hpOf(bramId)]).toEqual([60, 60]);
  });

  it('the choice not to cast goes to the DM and costs nothing', async () => {
    const { combatUtilityLine } = await turn('I cast Cure Wounds.');
    await turn(choicesOf(combatUtilityLine).at(-1)!);
    expect([asked.length, await usedSlots()]).toEqual([1, [0, 0, 0]]);
    expect(await engineLines()).toEqual([]);
  });

  it('a dead companion is no choice, and a spell for many has one', async () => {
    await bramJoins();
    await setHp(bramId, 0, 'dead');
    const one = await turn('I cast Cure Wounds on him.');
    expect(one.combatUtilityLine).not.toContain('Bram');
    const many = await turn('I cast Mass Healing Word on the villagers.');
    expect(choicesOf(many.combatUtilityLine)).toEqual([
      'I cast Mass Healing Word on the party.',
      'I cast Mass Healing Word on someone outside the party.',
      'I do not cast it.',
    ]);
  });

  it('the choice for somebody else takes the slot that the player named, one time', async () => {
    const words = HEALING_QUESTION.choices[2];
    await say(words);
    await answer(words);
    await answer(words);
    expect(await usedSlots()).toEqual([0, 1, 0]);
    expect(await engineLines()).toEqual(['Cure Wounds: 2nd-level slot spent, 2 of 3 left.']);
  });

  it('no slot left, or none of the level: said in place of the question', async () => {
    await db
      .update(characterSpellSlots)
      .set({ usedSlots: 3 })
      .where(
        and(
          eq(characterSpellSlots.characterId, characterId),
          eq(characterSpellSlots.spellLevel, 2),
        ),
      );
    await expectAsks(HEALING_QUESTION.playerInput, 'no 2nd-level spell slots left.');
    await expectAsks(HEALING_QUESTION.choices[2], 'no 2nd-level spell slots left.');
    await db
      .update(characterSpellSlots)
      .set({ usedSlots: characterSpellSlots.totalSlots })
      .where(eq(characterSpellSlots.characterId, characterId));
    await expectAsks('I cast Cure Wounds on him.', 'no 1st-level spell slots left.');
  });

  it('a name with a full stop keeps the level', async () => {
    await bramJoins();
    await db.update(characters).set({ name: 'Dr. Voss' }).where(eq(characters.id, bramId));
    await setHp(bramId, 20);
    await turn('I cast Cure Wounds on Dr. Voss at 2nd level.');
    expect(await usedSlots()).toEqual([0, 1, 0]);
  });

  it('a creature of the story, with no slot left: refused', async () => {
    await db
      .update(characterSpellSlots)
      .set({ usedSlots: sql`${characterSpellSlots.totalSlots}` })
      .where(eq(characterSpellSlots.characterId, characterId));
    await expectAsks(
      'I cast Cure Wounds on someone outside the party.',
      "can't cast Cure Wounds: no 1st-level spell slots left.",
    );
  });

  it.each([
    'I open the door and cast Cure Wounds on Bram.',
    'I gently cast Cure Wounds on Bram.',
    'I cast Cure Wounds on Bram and tell him to rest.',
    'I cast Cure Wounds on Bram. Next we go to the inn.',
    'I use Cure Wounds on Bram.',
    'I cast Cure Wounds on my companion.',
    'I cast Prayer of Healing on Bram Stone.',
  ])('%s: Bram is healed, and the DM reads the whole message', async (words) => {
    await bramJoins();
    await setHp(characterId, 20);
    await setHp(bramId, 20);
    await turn(words);
    expect(await hpOf(bramId)).toBeGreaterThan(20);
    expect(await hpOf(characterId)).toBe(20);
    expect((await usedSlots()).reduce((sum, used) => sum + used)).toBe(1);
    expect(asked[0].prompt).toContain(`<player_input>\n${words}\n</player_input>`);
    expect(asked[0].prompt).toContain('<healing_spell>');
  });

  it.each([
    'Marta is hurt. I cast Cure Wounds on her.',
    'I cast Cure Wounds on Bram and Healing Word on myself.',
    'I cast Bless on Bram and Cure Wounds on myself.',
    'I nearly cast Cure Wounds on Bram.',
    "I cast Cure Wounds on the gash in Bram's side.",
  ])('%s: a question, also when only Bram is hurt', async (words) => {
    await bramJoins();
    await setHp(bramId, 20);
    await expectAsks(words, 'Nothing is spent yet.');
  });

  it('a spell of somebody else takes no slot of the hero', async () => {
    await setHp(characterId, 20);
    await turn('The priest casts Cure Wounds on me.');
    expect([await hpOf(characterId), await usedSlots()]).toEqual([20, [0, 0, 0]]);
    expect(await engineLines()).toEqual([]);
  });

  it('a dead companion is refused', async () => {
    await bramJoins();
    await setHp(bramId, 0, 'dead');
    await expectAsks('I cast Cure Wounds on Bram.', 'does not bring back the dead');
  });

  it('no slot left: refused before the DM is asked', async () => {
    await setHp(characterId, 3);
    await db
      .update(characterSpellSlots)
      .set({ usedSlots: sql`${characterSpellSlots.totalSlots}` })
      .where(eq(characterSpellSlots.characterId, characterId));
    await expectAsks('I cast Cure Wounds on myself.', 'slots left');
  });

  it('a Retry, a double send and a failed DM answer heal and pay one time', async () => {
    await setHp(characterId, 3);
    const words = 'I cast Cure Wounds on myself.';
    modelFails = true;
    await turn(words);
    modelFails = false;
    const hp = await hpOf(characterId);
    expect(hp).toBeGreaterThan(3);
    await Promise.all([answer(words), answer(words)]);
    expect(await hpOf(characterId)).toBe(hp);
    expect(await usedSlots()).toEqual([1, 0, 0]);
    const lines = await engineLines();
    expect(lines).toHaveLength(1);
    // Each DM request holds the same fact.
    expect(asked).toHaveLength(3);
    for (const { prompt } of asked) expect(prompt).toContain(lines[0]);
    // A new message is a new cast.
    await turn(words);
    expect(await usedSlots()).toEqual([2, 0, 0]);
  });

  it('two first requests at the same moment heal one time', async () => {
    await setHp(characterId, 3);
    const words = SHEET_CASTS.cureWounds.playerInput;
    await say(words);
    await Promise.all([answer(words), answer(words)]);
    expect(await usedSlots()).toEqual([1, 0, 0]);
    expect(await engineLines()).toHaveLength(1);
    expect(await hpOf(characterId)).toBeLessThanOrEqual(14);
  });

  it('a spell that is not prepared stays with the gate, which refuses it', async () => {
    await setHp(characterId, 3);
    await db
      .update(characters)
      .set({ preparedSpells: 'Bless' })
      .where(eq(characters.id, characterId));
    const { text } = await turn('I cast Cure Wounds on myself.');
    expect(text).toContain("can't use Cure Wounds");
    expect(await hpOf(characterId)).toBe(3);
    expect(await usedSlots()).toEqual([0, 0, 0]);
  });

  it.each([
    'I look for a healing herb.',
    'Can I cast Cure Wounds on myself?',
    'Adda says "I cast Cure Wounds on myself."',
    "I don't cast Cure Wounds.",
    'I heal the old man with a bandage.',
    'I heal myself.',
    'I ask the priest to cast Cure Wounds on me.',
    'I cast Bless.',
    'I open the door.',
  ])('%s: the DM request has no new byte, and nobody is healed', async (words) => {
    await setHp(characterId, 3);
    await turn(words);
    expect(asked.map(({ prompt }) => prompt)).toEqual([
      `<player_input>\n${words}\n</player_input>`,
    ]);
    expect(await hpOf(characterId)).toBe(3);
  });

  it('in a fight the engine owns the cast', async () => {
    await setHp(characterId, 3);
    await turn('I cast Cure Wounds on myself.', true);
    expect(await hpOf(characterId)).toBe(3);
    expect(await usedSlots()).toEqual([0, 0, 0]);
  });
});
