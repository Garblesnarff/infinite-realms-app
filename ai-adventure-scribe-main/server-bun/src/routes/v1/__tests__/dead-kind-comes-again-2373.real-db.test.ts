/**
 * #2373: a goblin dies, another goblin comes, and that fight is offered, fought and won. A dead
 * person stays dead (#2139). The real generate, declared-attack, enter and intent routes against a
 * real database; only sign-in, the usage count and the DM's words are stand-ins.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see services/__tests__/fixtures/real-db.ts.
 */
import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test';
import { and, asc, eq, sql } from 'drizzle-orm';

import {
  campaignChunks,
  campaigns,
  characters,
  characterSpellSlots,
  characterStats,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  dialogueHistory,
  gameSessions,
  memories,
  narrativeFacts,
  npcs,
  starterCampaigns,
  tacticalMaps,
} from '../../../../../db/schema/index';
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
process.env.RATE_LIMIT_LLM_IP_FREE = '10000';
process.env.RATE_LIMIT_LLM_USER_FREE = '10000';

const userId = testId('dead-kind-user');
let dmReply: Record<string, unknown> = {};

mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId, email: 'player@example.test', plan: 'free' },
    error: null,
  }),
}));
mock.module('../../../services/ai-usage-service.js', () => ({
  AIUsageService: {
    checkQuotaAndConsume: async () => ({
      allowed: true,
      remaining: 99,
      resetAt: new Date(Date.now() + 60_000),
    }),
    recordProviderUsage: async () => {},
    deleteUsageRows: async () => ({ deleted: 0 }),
  },
}));
mock.module('../../../services/llm-provider-service.js', () => ({
  LLMProviderService: {
    generate: async () => ({
      text: JSON.stringify(dmReply),
      provider: 'openrouter',
      model: 'test/model',
    }),
  },
}));

const { createRequestPipelineApp } = await importWithRealDb(
  () => import('../../../http-pipeline.js'),
);
const { llmRoutes } = await importWithRealDb(() => import('../llm.js'));
const { combatRoutes } = await importWithRealDb(() => import('../combat/index.js'));
const { resetPendingCombatEntries } = await importWithRealDb(
  () => import('../../../services/combat/pending-combat-entry.js'),
);
const { concludeEncounter } = await importWithRealDb(
  () => import('../../../services/combat/combat-ending.js'),
);

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describeWithDb('a dead kind of creature can come again, a dead person cannot (#2373)', () => {
  const app = hasRealDb
    ? createRequestPipelineApp().use(llmRoutes).use(combatRoutes)
    : (null as never);
  const starterId = testId('dead-kind-story');
  let campaignId = '';
  let characterId = '';
  let sessionId = '';
  const player = () => ({
    characterId,
    name: 'Adda',
    initiativeModifier: 60,
    hpCurrent: 30,
    hpMax: 30,
  });

  const post = async (path: string, body: unknown): Promise<Json> => {
    const response = await app.handle(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    const json = (await response.json()) as Json;
    expect(response.ok, `${response.status} ${JSON.stringify(json)}`).toBe(true);
    return json;
  };

  /** The names of the fight that the DM's reply offers. */
  const dmStarts = async (name: string, text: string, playerInput = 'I go on.') => {
    await resetPendingCombatEntries();
    dmReply = {
      text,
      narration_segments: [],
      roll_requests: [],
      combat_transition: 'start',
      scene_spec: { environment: 'cave', size: 'medium', sceneDescription: 'A low cave.' },
      map_actions: [],
      handout_actions: [],
      combatants: [{ name, count: 1 }],
      combat_actions: [],
    };
    const { text: reply } = await post('/v1/llm/generate', {
      prompt: 'Continue the scene.',
      player_input: playerInput,
      sessionId,
      combatEntry: { sessionId, player: player() },
    });
    const pending = (JSON.parse(reply) as Json).combat_entry_pending;
    return pending?.combatants.map((combatant: Json) => combatant.name) ?? null;
  };

  const declares = (playerInput: string, recentNarration?: string) =>
    post(`/v1/combat/sessions/${sessionId}/declared-attack`, {
      playerInput,
      player: player(),
      ...(recentNarration ? { recentNarration } : {}),
    });

  /** Confirms the offer and wins with one spell that cannot miss. */
  const fightAndWin = async (name: string): Promise<string> => {
    await post(`/v1/combat/sessions/${sessionId}/enter`, {
      fromPending: true,
      player: player(),
      playerInitiativeRoll: 20,
    });
    const db = realDb();
    const [encounter] = await db
      .select({ id: combatEncounters.id })
      .from(combatEncounters)
      .where(and(eq(combatEncounters.sessionId, sessionId), eq(combatEncounters.status, 'active')));
    const seats = await db
      .select({ id: combatParticipants.id, name: combatParticipants.name })
      .from(combatParticipants)
      .where(eq(combatParticipants.encounterId, encounter.id));
    const foe = seats.find((seat) => seat.name === name)!;
    const hero = seats.find((seat) => seat.name !== name)!;
    await db
      .update(combatParticipantStatus)
      .set({ currentHp: 1 })
      .where(eq(combatParticipantStatus.participantId, foe.id));
    const cast = await post(`/v1/combat/${encounter.id}/intent`, {
      source: 'dm',
      intent: {
        type: 'spell',
        actorId: hero.id,
        targetIds: [foe.id],
        spellId: 'magic-missile',
        spellName: 'Magic Missile',
        slotLevel: 1,
      },
      origin: 'action_bar',
    });
    expect(cast.result.results[0].targetIsDead).toBe(true);
    const [ended] = await db
      .select({ status: combatEncounters.status, reason: combatEncounters.endedReason })
      .from(combatEncounters)
      .where(eq(combatEncounters.id, encounter.id));
    expect(ended).toEqual({ status: 'completed', reason: 'last_hostile_defeated' });
    return encounter.id;
  };

  /** A death that the engine wrote down in an earlier fight, through the real ending. */
  const hasDied = async (name: string) => {
    const db = realDb();
    const [{ id }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const [seat] = await db
      .insert(combatParticipants)
      .values({
        encounterId: id,
        name,
        participantType: 'monster',
        turnOrder: 0,
        initiative: 1,
        maxHp: 7,
      })
      .returning({ id: combatParticipants.id });
    await db
      .insert(combatParticipantStatus)
      .values({ participantId: seat.id, currentHp: 0, maxHp: 7, isConscious: false });
    await concludeEncounter(id, sessionId, userId, 'last_hostile_defeated');
  };

  beforeAll(async () => {
    if (!hasRealDb) return;
    const db = realDb();
    await db.insert(starterCampaigns).values({
      id: starterId,
      slug: starterId,
      title: 'Dead kinds',
      genre: ['fantasy'],
      tone: ['dark'],
      difficulty: 'easy',
      premise: 'A test story.',
      overview: 'A test story.',
    } as never);
    // Plain SQL: a scratch database without pgvector has no embedding column.
    for (const [name, type] of [
      ['Dutch Pellam', 'npc_tier1'],
      ['Registry Runner', 'npc_tier2'],
      ['Rust Angler', 'monster'],
    ])
      await db.execute(sql`INSERT INTO campaign_chunks (campaign_id, chunk_type, entity_name, content, source_file)
        VALUES (${starterId}, ${type}, ${name}, ${name}, 'campaign-bible.md')`);
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('dead-kind-camp') })
      .returning({ id: campaigns.id });
    [{ id: characterId }] = await db
      .insert(characters)
      .values({
        userId,
        campaignId,
        name: 'Adda',
        class: 'Wizard',
        level: 5,
        preparedSpells: 'Magic Missile',
      })
      .returning({ id: characters.id });
    await db.insert(characterStats).values({
      characterId,
      intelligence: 16,
      currentHitPoints: 30,
      maxHitPoints: 30,
      armorClass: 12,
      speed: 30,
    });
    await db
      .insert(characterSpellSlots)
      .values({ characterId, spellLevel: 1, totalSlots: 4, usedSlots: 0 });
  });

  beforeEach(async () => {
    await resetPendingCombatEntries();
    const db = realDb();
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({
        campaignId,
        characterId,
        starterCampaignId: starterId,
        sessionNumber: 1,
        status: 'active',
      })
      .returning({ id: gameSessions.id });
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    const db = realDb();
    for (const { id } of await db
      .select({ id: gameSessions.id })
      .from(gameSessions)
      .where(eq(gameSessions.campaignId, campaignId))) {
      await db.delete(tacticalMaps).where(eq(tacticalMaps.sessionId, id));
      await db.delete(gameSessions).where(eq(gameSessions.id, id));
    }
    await db.delete(characters).where(eq(characters.id, characterId));
    await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    await db.delete(campaignChunks).where(eq(campaignChunks.campaignId, starterId));
    await db.delete(starterCampaigns).where(eq(starterCampaigns.id, starterId));
    await closeRealDb();
  });

  /** What the wins have given so far: the hero's XP and the lines that say so. */
  const gains = async () => {
    const db = realDb();
    const [{ xp }] = await db
      .select({ xp: characters.experiencePoints })
      .from(characters)
      .where(eq(characters.id, characterId));
    const awards = await db
      .select({ xp: combatEncounters.experienceAwarded })
      .from(combatEncounters)
      .where(eq(combatEncounters.sessionId, sessionId));
    const lines = await db
      .select({ message: dialogueHistory.message })
      .from(dialogueHistory)
      .where(
        and(eq(dialogueHistory.sessionId, sessionId), eq(dialogueHistory.speakerType, 'system')),
      );
    return {
      xp: xp ?? 0,
      awards: awards.map((award) => award.xp),
      victories: lines.filter(({ message }) => /\bXP\b/.test(message)).length,
    };
  };

  test('a goblin dies, a goblin comes again: two wins, two deaths, XP once for each', async () => {
    const before = await gains();
    expect(await dmStarts('Goblin', 'A goblin drops from the ledge.')).toEqual(['Goblin']);
    const first = await fightAndWin('Goblin');
    const afterOne = await gains();
    const goblinXp = afterOne.xp - before.xp;
    expect(goblinXp).toBeGreaterThan(0);
    expect(afterOne).toMatchObject({ awards: [goblinXp], victories: 1 });

    expect(await dmStarts('Goblin', 'Another goblin steps over the first.')).toEqual(['Goblin']);
    const second = await fightAndWin('Goblin');
    expect(await gains()).toEqual({
      xp: before.xp + 2 * goblinXp,
      awards: [goblinXp, goblinXp],
      victories: 2,
    });

    const facts = await realDb()
      .select({ value: narrativeFacts.value })
      .from(narrativeFacts)
      .where(and(eq(narrativeFacts.sessionId, sessionId), eq(narrativeFacts.predicate, 'status')))
      .orderBy(asc(narrativeFacts.createdAt));
    expect(facts.map((fact) => fact.value)).toEqual([
      { state: 'dead', encounterId: first },
      { state: 'dead', encounterId: second },
    ]);
    const endings = await realDb()
      .select({ content: memories.content })
      .from(memories)
      .where(and(eq(memories.sessionId, sessionId), eq(memories.type, 'plot_point')));
    expect(endings.filter(({ content }) => content.includes('Goblin died.'))).toHaveLength(2);
  });

  test('the player can attack the new goblin, and not the body', async () => {
    await hasDied('Goblin');

    const fresh = 'A second goblin climbs out of the pit and bares its teeth.';
    const offer = await declares('I attack the goblin with my dagger!', fresh);
    expect(offer.pending?.combatants).toMatchObject([{ name: 'Goblin' }]);
    expect(
      (await declares('I cast Magic Missile at it!', fresh)).pending?.combatants,
    ).toMatchObject([{ name: 'Goblin' }]);
    const both = 'The goblin is dead, but another goblin steps out.';
    expect((await declares('I attack the goblin', both)).pending?.combatants).toMatchObject([
      { name: 'Goblin' },
    ]);
    // No refusal line: the turn goes on to the DM.
    expect(await declares('I kick the dead goblin.', fresh)).toEqual({ pending: null });
    expect(await declares("I stab the goblin's corpse.")).toEqual({ pending: null });
    expect(await declares('I attack the goblin.', 'The dead goblin lies in the mud.')).toEqual({
      pending: null,
    });
  });

  test('an untargeted spell of the player does not cost the new goblin its fight', async () => {
    await hasDied('Goblin');
    expect(await dmStarts('Goblin', 'Another goblin charges.', 'I cast Magic Missile.')).toEqual([
      'Goblin',
    ]);
  });

  test.each([
    ['Knife Cook', 'A second knife cook swings a cleaver.'],
    ['Rust Angler', 'The Rust Angler rises again from the water.'],
    ['Chrono-Hound', 'Two hounds slip out of the clock.'],
    ['Registry Runner', 'Another Registry Runner blocks the door.'],
    ['Hollow Warden', 'Something hollow stands in the arch.'],
  ])('%s can come again', async (name, text) => {
    await hasDied(name);
    expect(await dmStarts(name, text)).toEqual([name]);
  });

  test.each([
    ['Captain Hale', 'The rain falls.'],
    ['Dutch Pellam', 'The duelist raises a pistol.'],
    ['Mara Vell', 'Mara Vell smiles and draws her knife.'],
    ['Registry Runner', 'The runner is back at the desk.'],
    ['Jory', 'The rain falls. Then Jory draws a knife.'],
    ['Tobias', 'Tobias is on his feet again.'],
    ['Anna Smith', 'Behind you, Anna Smith draws a knife.'],
    ['Tom Baker', 'You turn, and Tom Baker lunges.'],
    ['John Hunter', 'John Hunter lifts his bow.'],
  ])('%s stays dead, by the words of the DM and of the player', async (name, text) => {
    await hasDied(name);
    expect(await dmStarts(name, text)).toBeNull();
    expect(await declares(`I attack ${name}`, 'The rain falls.')).toEqual({
      pending: null,
      refusal: { reason: 'dead', name },
    });
  });

  test("the cast of the player's own campaign, and the story so far, know a person", async () => {
    await hasDied('Anna Smith');
    await hasDied('Tom Baker');
    const db = realDb();
    await db.insert(npcs).values({ campaignId, name: 'Anna Smith' });
    await db.insert(dialogueHistory).values({
      sessionId,
      speakerType: 'dm',
      message: 'By the oven, Tom Baker wipes his hands and looks at you.',
    });
    // Neither name is in the words of this turn.
    expect(await dmStarts('Anna Smith', 'They square up.')).toBeNull();
    expect(await dmStarts('Tom Baker', 'They square up.')).toBeNull();
    expect(await declares('i attack tom baker')).toMatchObject({ refusal: { name: 'Tom Baker' } });
  });
});
