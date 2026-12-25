/**
 * #2336 items 6, 8 and the story line of 9: a rest says what happened. The real turn route and the
 * real rest route on the real database; only the model's answer is a stand-in.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, mock } from 'bun:test';
import { and, eq, inArray } from 'drizzle-orm';

import {
  campaigns,
  characterConditions,
  characterHitDice,
  characters,
  characterStats,
  conditionsLibrary,
  dialogueHistory,
  gameSessions,
} from '../../../../../db/schema/index';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

if (hasRealDb) {
  process.env.DATABASE_URL ??= process.env.TEST_DATABASE_URL;
  process.env.CORS_ORIGIN ??= 'http://localhost:5173';
  process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';
  process.env.PORT ??= '8888';
  process.env.OPENROUTER_API_KEY = 'test-openrouter-key';
  process.env.RATE_LIMIT_LLM_IP_FREE = '10000';
  process.env.RATE_LIMIT_LLM_USER_FREE = '10000';
}

mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => {
    const userId = request.headers.get('x-who');
    return userId
      ? { user: { userId, email: 'x@example.test', plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' };
  },
}));

let reply: Record<string, unknown> = {};
const realFetch = globalThis.fetch;
const answer = async (input: string | URL | Request): Promise<Response> => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.includes('openrouter') || url.includes('embedding')) {
    return new Response('{}', { status: 500 });
  }
  const content = JSON.stringify({
    narration_segments: [],
    roll_requests: [],
    options: [],
    combat_actions: [],
    combatants: [],
    map_actions: [],
    handout_actions: [],
    scene_spec: null,
    combat_transition: 'none',
    text: 'The night is quiet.',
    ...reply,
  });
  return Response.json({
    choices: [{ message: { content } }],
    usage: { prompt_tokens: 1, completion_tokens: 1 },
  });
};

const app = await importWithRealDb(async () => {
  const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
  const { llmRoutes } = await import('../llm.js');
  const { restRoutes } = await import('../rest.js');
  return createRequestPipelineApp().use(llmRoutes).use(restRoutes);
});

const MINUTE = 60_000;

describeWithDb('rests that say what happened (#2336)', () => {
  let db: ReturnType<typeof realDb>;
  const madeCampaigns: string[] = [];
  const madeHeroes: string[] = [];

  beforeAll(() => {
    db = realDb();
    globalThis.fetch = answer as typeof fetch;
  });
  afterAll(async () => {
    globalThis.fetch = realFetch;
    if (madeCampaigns.length)
      await db.delete(campaigns).where(inArray(campaigns.id, madeCampaigns));
    if (madeHeroes.length) await db.delete(characters).where(inArray(characters.id, madeHeroes));
    await closeRealDb();
  });

  type World = { userId: string; heroId: string; campaignId: string; sessionId: string };

  const story = async (
    world: Omit<World, 'sessionId'>,
    options: { status?: string; begun?: boolean; playedAt?: Date } = {},
  ): Promise<string> => {
    const { status = 'active', begun = true, playedAt = new Date() } = options;
    const [session] = await db
      .insert(gameSessions)
      .values({
        campaignId: world.campaignId,
        characterId: world.heroId,
        status,
        updatedAt: playedAt,
      })
      .returning({ id: gameSessions.id });
    if (begun) {
      await db.insert(dialogueHistory).values({
        sessionId: session.id,
        speakerType: 'dm',
        message: 'You stand in the goblin den.',
        createdAt: new Date(Date.now() - 10 * MINUTE),
      });
    }
    return session.id;
  };

  const hero = async (hp = 3): Promise<Omit<World, 'sessionId'>> => {
    const userId = testId('2336-rest');
    const [campaign] = await db
      .insert(campaigns)
      .values({ userId, name: testId('2336-camp') })
      .returning({ id: campaigns.id });
    madeCampaigns.push(campaign.id);
    const [row] = await db
      .insert(characters)
      .values({ userId, campaignId: campaign.id, name: 'Mara', class: 'Fighter', level: 1 })
      .returning({ id: characters.id });
    madeHeroes.push(row.id);
    await db.insert(characterStats).values({
      characterId: row.id,
      maxHitPoints: 12,
      currentHitPoints: hp,
      constitution: 14,
      isConscious: hp > 0,
      vitalState: hp > 0 ? 'standing' : 'dying',
    });
    await db.insert(characterHitDice).values({
      characterId: row.id,
      className: 'Fighter',
      dieType: 'd10',
      totalDice: 1,
      usedDice: 0,
    });
    return { userId, heroId: row.id, campaignId: campaign.id };
  };
  const world = async (hp = 3): Promise<World> => {
    const made = await hero(hp);
    return { ...made, sessionId: await story(made) };
  };

  const hp = async (w: { heroId: string }): Promise<number> => {
    const [row] = await db
      .select({ hp: characterStats.currentHitPoints })
      .from(characterStats)
      .where(eq(characterStats.characterId, w.heroId));
    return row.hp;
  };
  const lines = async (sessionId: string): Promise<string[]> =>
    (
      await db
        .select({ message: dialogueHistory.message })
        .from(dialogueHistory)
        .where(
          and(eq(dialogueHistory.sessionId, sessionId), eq(dialogueHistory.speakerType, 'system')),
        )
        .orderBy(dialogueHistory.createdAt)
    ).map((row) => row.message.replace('⚙️ Engine: ', ''));

  const post = (path: string, who: string, body: unknown): Promise<Response> =>
    Promise.resolve(
      app.handle(
        new Request(`http://localhost${path}`, {
          method: 'POST',
          headers: { 'x-who': who, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      ),
    );
  const tell = async (w: World, text: string, inCombat = false): Promise<void> => {
    const response = await post('/v1/llm/generate', w.userId, {
      prompt: text,
      sessionId: w.sessionId,
      player_input: text,
      dmReply: { messageId: randomUUID(), inCombat, narrationGated: false },
      ...(inCombat
        ? {}
        : {
            combatEntry: {
              sessionId: w.sessionId,
              player: { characterId: w.heroId, name: 'Mara', initiativeModifier: 1 },
            },
          }),
    });
    expect(response.status).toBe(200);
  };
  const say = async (
    w: World,
    text: string,
    answered: Record<string, unknown> = {},
    inCombat = false,
  ): Promise<void> => {
    reply = answered;
    await db
      .insert(dialogueHistory)
      .values({ sessionId: w.sessionId, speakerType: 'player', message: text });
    await tell(w, text, inCombat);
  };

  const condition = async (
    w: { heroId: string },
    name: string,
    minutes: number | null,
    leftMinutes = minutes,
  ): Promise<void> => {
    await db
      .insert(conditionsLibrary)
      .values({ name, description: name, mechanicalEffects: name })
      .onConflictDoNothing({ target: conditionsLibrary.name });
    const [library] = await db
      .select({ id: conditionsLibrary.id })
      .from(conditionsLibrary)
      .where(eq(conditionsLibrary.name, name));
    await db.insert(characterConditions).values({
      characterId: w.heroId,
      conditionId: library.id,
      durationType: minutes === null ? 'permanent' : 'minutes',
      durationValue: minutes,
      expiresAt: leftMinutes === null ? null : new Date(Date.now() + leftMinutes * MINUTE),
      isActive: true,
    });
  };
  const active = async (w: { heroId: string }): Promise<string[]> =>
    (
      await db
        .select({ name: conditionsLibrary.name })
        .from(characterConditions)
        .innerJoin(conditionsLibrary, eq(conditionsLibrary.id, characterConditions.conditionId))
        .where(
          and(
            eq(characterConditions.characterId, w.heroId),
            eq(characterConditions.isActive, true),
          ),
        )
    )
      .map((row) => row.name)
      .sort();

  describe('typed', () => {
    it.each([
      'Long rest.',
      'I want to take a long rest.',
      'I sleep until morning.',
      'I go to bed.',
      'I take a long rest in the tavern, no guards tonight.',
    ])('a long rest with no `rest` from the DM: %s', async (text) => {
      const w = await world();
      await say(w, text);
      expect(await hp(w)).toBe(12);
      expect(await lines(w.sessionId)).toEqual(['Long rest — 9 HP restored.']);
    });

    it('"I rest." is a short rest, and a long one when the DM says so', async () => {
      const short = await world();
      await say(short, 'I rest.');
      expect((await lines(short.sessionId))[0]).toStartWith('Short rest — Hit Dice: d10 rolled');
      const long = await world();
      await say(long, 'I rest.', { rest: { type: 'long' } });
      expect(await lines(long.sessionId)).toEqual(['Long rest — 9 HP restored.']);
    });

    it.each([
      'I tell him to rest',
      'I take the rest of the gold',
      "I don't want to rest",
      'I will take a long rest after I kill the troll.',
      "I'd like to take a long rest, but first I search the room.",
      'I will go to bed early tomorrow',
    ])('no rest and no line: %s', async (text) => {
      const w = await world();
      await say(w, text);
      expect(await hp(w)).toBe(3);
      expect(await lines(w.sessionId)).toEqual([]);
    });
  });

  describe('a typed rest that is not given says so, one time', () => {
    const roll = { type: 'check', formula: '1d20', purpose: 'Survival', dc: 12, skill: 'survival' };

    it('the DM asks for a roll', async () => {
      const w = await world();
      await say(w, 'I take a long rest.', { roll_requests: [roll] });
      await tell(w, 'I take a long rest.');
      expect(await hp(w)).toBe(3);
      expect(await lines(w.sessionId)).toEqual(['No rest yet. The roll comes first.']);
    });

    it('a fight runs', async () => {
      const w = await world();
      await say(w, 'I sleep until morning.', {}, true);
      await tell(w, 'I sleep until morning.', true);
      expect(await hp(w)).toBe(3);
      expect(await lines(w.sessionId)).toEqual([
        'You cannot rest in a fight. You did not get a rest.',
      ]);
    });

    it('the reply opens a fight', async () => {
      const w = await world();
      await say(w, 'I go to bed.', {
        text: 'A goblin bursts in and swings at you!',
        combat_transition: 'start',
        combatants: [{ name: 'Goblin', monster_id: 'goblin', count: 1 }],
        scene_spec: {
          environment: 'cave',
          size: 'small',
          enemyPlacement: 'guarding',
          sceneDescription: 'A goblin den.',
        },
      });
      expect(await hp(w)).toBe(3);
      expect(await lines(w.sessionId)).toEqual([
        'You did not get a rest. A fight is about to start.',
      ]);
    });

    it('the hero is at 0 hit points', async () => {
      const w = await world(0);
      await say(w, 'I take a long rest.');
      expect(await lines(w.sessionId)).toEqual([
        'You did not get a rest. Cannot take a long rest while dying.',
      ]);
    });
  });

  describe('timed conditions', () => {
    it('a long rest ends those of 8 hours or less, and says so', async () => {
      const w = await world();
      await condition(w, 'Poisoned', 60);
      await condition(w, 'Frightened', 480);
      await condition(w, 'Blinded', 481);
      await condition(w, 'Charmed', null);
      await say(w, 'Long rest.');
      expect(await active(w)).toEqual(['Blinded', 'Charmed']);
      expect(await lines(w.sessionId)).toEqual([
        'Long rest — 9 HP restored, Frightened and Poisoned ended.',
      ]);
    });

    it('one that the DM gives in the reply of the rest stays on', async () => {
      const w = await world();
      await condition(w, 'Poisoned', 60);
      await condition(w, 'Prone', 60, -5);
      await say(w, 'Long rest.', {
        text: 'You wake with a bitter taste. The wine was poisoned.',
        conditions: [
          { name: 'poisoned', change: 'apply', duration_minutes: 60 },
          { name: 'prone', change: 'apply', duration_minutes: 1 },
        ],
      });
      expect(await active(w)).toEqual(['Poisoned', 'Prone']);
      expect(await hp(w)).toBe(12);
    });

    it('a short rest ends none', async () => {
      const w = await world();
      await condition(w, 'Poisoned', 60);
      await say(w, 'Short rest.');
      expect(await active(w)).toEqual(['Poisoned']);
    });

    it('one that ran out while the player was away is said on the next turn, one time', async () => {
      const w = await world();
      await condition(w, 'Poisoned', 60, -23 * 60);
      await condition(w, 'Charmed', null);
      await say(w, 'I look around.');
      await say(w, 'I go on.');
      expect(await active(w)).toEqual(['Charmed']);
      expect(await lines(w.sessionId)).toEqual(['Poisoned ended. The time ran out.']);
    });

    it('an old one that is on again from a newer cause did not end', async () => {
      const w = await world();
      await condition(w, 'Poisoned', 60, -5);
      await condition(w, 'Poisoned', 60);
      await say(w, 'I look around.');
      expect(await active(w)).toEqual(['Poisoned']);
      expect(await lines(w.sessionId)).toEqual([]);
    });
  });

  describe('the button on the sheet', () => {
    const rest = (w: { heroId: string }, who: string, type: string, body = {}): Promise<Response> =>
      post(`/v1/rest/characters/${w.heroId}/${type}`, who, body);

    it('writes the line in the running story that was played last', async () => {
      const made = await hero();
      const older = await story(made, { playedAt: new Date(Date.now() - 60 * MINUTE) });
      const newer = await story(made);
      await condition(made, 'Poisoned', 60);
      expect((await rest(made, made.userId, 'long')).status).toBe(200);
      expect(await lines(newer)).toEqual(['Long rest — 9 HP restored, Poisoned ended.']);
      expect(await lines(older)).toEqual([]);
      expect((await rest(made, made.userId, 'short', { sessionId: older })).status).toBe(200);
      expect(await lines(older)).toEqual([
        'Short rest — no hit dice spent. Hit dice: 1 of 1 remaining.',
      ]);
    });

    it('two presses at one moment are one line', async () => {
      const w = await world();
      const both = await Promise.all([rest(w, w.userId, 'long'), rest(w, w.userId, 'long')]);
      expect(both.map((response) => response.status)).toEqual([200, 200]);
      expect(await lines(w.sessionId)).toHaveLength(1);
    });

    it('shows the hit dice of a short rest', async () => {
      const w = await world();
      expect((await rest(w, w.userId, 'short', { hitDiceToSpend: 1 })).status).toBe(200);
      expect((await lines(w.sessionId))[0]).toMatch(
        /^Short rest — Hit Dice: d10 rolled \d+ \(\+\d+ HP\)\. \d+ HP restored\. Hit dice: 0 of 1 remaining\.$/,
      );
    });

    it('writes nothing before the opening scene, in an ended story, or for a refused rest', async () => {
      const made = await hero();
      const fresh = await story(made, { begun: false });
      const ended = await story(made, { status: 'completed' });
      expect((await rest(made, made.userId, 'long', { sessionId: fresh })).status).toBe(200);
      expect(await hp(made)).toBe(12);
      expect((await rest(made, made.userId, 'long')).status).toBe(200);
      expect(await lines(fresh)).toEqual([]);
      expect(await lines(ended)).toEqual([]);

      const w = await world(0);
      expect((await rest(w, w.userId, 'long')).status).toBe(422);
      expect((await rest(w, testId('2336-stranger'), 'long')).status).toBe(404);
      expect(await lines(w.sessionId)).toEqual([]);
    });
  });
});
