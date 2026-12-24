/**
 * #2234: a line that the server writes inside a generate request stands before the story of that
 * turn, as it was saved. Real: the generate route, each writer, the message route and the database.
 * Stubbed: the sign-in and the model. The story names the player's row, as the client does in a
 * fight, because it names its row before it asks.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, spyOn } from 'bun:test';
import { asc, eq, inArray } from 'drizzle-orm';

import {
  campaigns,
  characterEquipment,
  characters,
  characterStats,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  dialogueHistory,
  gameSessions,
} from '../../../../../db/schema/index';
import { inDialogueOrder } from '../../../../../shared/dialogue-order';
import { lateStoryWireBody } from '../../../../../shared/test-fixtures/late-story-2234';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db';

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
  ...(await import('../session-messages')),
  ...(await import('../../../services/combat/npc-engine-row')),
  ...(await import('../../../services/combat/combat-encounter-service')),
  ...(await import('../../../services/combat/combat-entry-gate-deps')),
}));

describeWithDb('#2234 the lines of a turn stand before its story', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const userId = testId('turn-lines-2234');
  const HERO = 'Dulce';
  let campaignId = '';
  let characterId = '';
  let sessionId = '';
  let app: { handle: (request: Request) => Promise<Response> };
  const spies: Array<{ mockRestore: () => void }> = [];
  const inspirationMode = process.env.LLM_INSPIRATION_GRANT;
  let reply: Record<string, unknown> = {};

  beforeAll(() => {
    process.env.LLM_INSPIRATION_GRANT = 'on';
    app = real.createRequestPipelineApp().use(real.llmRoutes).use(real.sessionMessageRoutes);
    spies.push(
      spyOn(real.auth, 'authenticateRequest').mockResolvedValue({
        user: { userId, email: 'user@example.test', plan: 'tester' },
        error: null,
      } as never),
      spyOn(real.LLMProviderService, 'generate').mockImplementation((async () => ({
        text: JSON.stringify({
          text: 'The story of the turn.',
          options: [],
          narration_segments: [],
          roll_requests: [],
          combat_transition: 'none',
          combatants: [],
          combat_actions: [],
          map_actions: [],
          handout_actions: [],
          scene_spec: null,
          ...reply,
        }),
        provider: 'openrouter',
        model: 't/m',
        usage: { inputTokens: 1, outputTokens: 1 },
      })) as never),
    );
  });

  beforeEach(async () => {
    reply = {};
    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('turn-lines') })
      .returning({ id: campaigns.id });
    [{ id: characterId }] = await db
      .insert(characters)
      .values({ userId, campaignId, name: HERO, class: 'Fighter', level: 1, goldPieces: 4 })
      .returning({ id: characters.id });
    await db.insert(characterStats).values({
      characterId,
      maxHitPoints: 12,
      currentHitPoints: 12,
      isConscious: true,
      vitalState: 'standing',
    });
    await db.insert(characterEquipment).values([
      { characterId, itemName: 'Dagger', itemType: 'weapon', equipped: false },
      { characterId, itemName: 'Quarterstaff', itemType: 'weapon', equipped: true },
    ]);
    [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
  });
  afterEach(async () => {
    await db.delete(dialogueHistory).where(eq(dialogueHistory.sessionId, sessionId));
    await db.delete(gameSessions).where(eq(gameSessions.id, sessionId));
    await db.delete(characters).where(eq(characters.id, characterId));
    await db.delete(campaigns).where(inArray(campaigns.id, [campaignId]));
  });
  afterAll(async () => {
    spies.forEach((spy) => spy.mockRestore());
    if (inspirationMode === undefined) delete process.env.LLM_INSPIRATION_GRANT;
    else process.env.LLM_INSPIRATION_GRANT = inspirationMode;
    await closeRealDb();
  });

  const post = async (path: string, body: unknown): Promise<Response> => {
    const response = await app.handle(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    expect(response.status).toBe(200);
    return response;
  };
  const save = (body: unknown) => post(`/v1/sessions/${sessionId}/messages`, body);
  const says = async (message: string): Promise<string> => {
    const id = crypto.randomUUID();
    await save({ id, speaker_type: 'player', message });
    return id;
  };
  const ask = async (words: string, inCombat: boolean): Promise<string> => {
    const messageId = crypto.randomUUID();
    await post('/v1/llm/generate', {
      prompt: `<player_input>\n${words}\n</player_input>`,
      player_input: words,
      sessionId,
      temperature: 0.9,
      maxTokens: 8192,
      requestType: 'user',
      dmReply: { messageId, inCombat, narrationGated: false },
      ...(inCombat
        ? {}
        : {
            combatEntry: { sessionId, player: { characterId, name: HERO, initiativeModifier: 0 } },
          }),
    });
    return messageId;
  };
  const saveStory = (id: string, tellsThroughRowId: string) =>
    save({
      ...lateStoryWireBody,
      id,
      message: 'The story of the turn.',
      timestamp: new Date().toISOString(),
      context: { ...lateStoryWireBody.context, tellsThroughRowId },
    });
  type Row = { id: string; message: string; speaker_type: string; sequence_number: number };
  const read = async (): Promise<string[]> => {
    const response = await app.handle(
      new Request(`http://localhost/v1/sessions/${sessionId}/messages?limit=50`, {
        headers: { authorization: 'Bearer t' },
      }),
    );
    const { messages } = (await response.json()) as { messages: Row[] };
    // The tab sorts the same rows with the same key.
    const ofTab = messages.map((row) => ({
      ...row,
      sender: row.speaker_type,
      sequenceNumber: row.sequence_number,
    }));
    expect(inDialogueOrder(ofTab).map((row) => row.id)).toEqual(messages.map((row) => row.id));
    return messages.map((row) => row.message);
  };
  /** Main's order: the order of the saves. */
  const saveOrder = async (): Promise<string[]> => {
    const rows = await db
      .select({ message: dialogueHistory.message })
      .from(dialogueHistory)
      .where(eq(dialogueHistory.sessionId, sessionId))
      .orderBy(asc(dialogueHistory.sequenceNumber));
    return rows.map((row) => row.message);
  };

  const seatFight = async () => {
    const [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const seated = await db
      .insert(combatParticipants)
      .values(
        [
          { encounterId, characterId, name: HERO, participantType: 'player', turnOrder: 0 },
          { encounterId, name: 'Ape', participantType: 'monster', turnOrder: 1 },
        ].map((row) => ({ ...row, initiative: 10, maxHp: 12 })),
      )
      .returning({ id: combatParticipants.id });
    await db
      .insert(combatParticipantStatus)
      .values(seated.map(({ id }) => ({ participantId: id, currentHp: 12, maxHp: 12 })));
    return encounterId;
  };

  const DRAW = 'I draw my dagger and strike at the ape.';
  const EQUIP = `⚙️ Engine: ${HERO} equips the Dagger.`;
  const STORY = 'The story of the turn.';

  it('a fight turn: player, equip, story', async () => {
    await seatFight();
    const player = await says(DRAW);
    await saveStory(await ask(DRAW, true), player);
    expect(await read()).toEqual([DRAW, EQUIP, STORY]);
    expect(await saveOrder()).toEqual([DRAW, EQUIP, STORY]);
  });

  it('a fight turn whose story is late: the equip stays above it, the strike goes below', async () => {
    const encounterId = await seatFight();
    const player = await says(DRAW);
    const story = await ask(DRAW, true);
    const state = await real.CombatEncounterService.getCombatState(encounterId, userId);
    await real.writeEngineLineRow(state, 'late-strike', 'The ape strikes.', userId);
    await saveStory(story, player);
    expect(await read()).toEqual([DRAW, EQUIP, STORY, 'The ape strikes.']);
  });

  it.each<[string, string, Record<string, unknown>, string]>([
    [
      'story XP',
      'I reach the stair.',
      { xp_award: { amount: 50, reason: 'the stair' } },
      'Story XP',
    ],
    ['a rest', 'I take a short rest.', { rest: { type: 'short' } }, 'rest'],
    ['story damage', 'I step on it.', { damage: { amount: 3, source: 'a trap' } }, 'story damage'],
    ['inspiration', 'I spare him.', { inspiration_grant: { character_name: HERO } }, 'Inspiration'],
    [
      'a paid price',
      'I pay.',
      { items: [{ name: 'gold pieces', quantity: 2, change: 'lose' }] },
      'Gold',
    ],
    [
      'a refused price',
      'I pay.',
      { items: [{ name: 'gold pieces', quantity: 9, change: 'lose' }] },
      'Not enough gold',
    ],
    ['an equip', 'I draw my dagger.', {}, 'equips the Dagger'],
  ])(
    '%s that the server writes in the request stands as it was saved',
    async (_n, words, extra, line) => {
      reply = extra;
      const player = await says(words);
      await saveStory(await ask(words, false), player);
      const rows = await read();
      expect(rows).toEqual([words, expect.stringContaining(line), STORY]);
      expect(rows).toEqual(await saveOrder());
    },
  );

  it('a price that was written before the engine row of its turn stays there', async () => {
    const encounterId = await seatFight();
    reply = { items: [{ name: 'gold pieces', quantity: 2, change: 'lose' }] };
    await says('I pay and hit.');
    const story = await ask('I pay and hit.', false);
    await db.delete(dialogueHistory).where(eq(dialogueHistory.id, story));
    const state = await real.CombatEncounterService.getCombatState(encounterId, userId);
    const [hit] = await real.writeEngineLineRow(state, 'own-hit', 'The hit.', userId);
    await saveStory(story, hit.id);
    const rows = await read();
    expect(rows).toEqual(['I pay and hit.', expect.stringContaining('Gold'), 'The hit.', STORY]);
    expect(rows).toEqual(await saveOrder());
  });

  it('a story that opened the fight stands above the seating line', async () => {
    const player = await says('I attack.');
    await real.combatEntryGateDeps.persistSessionMessage({
      sessionId,
      userId,
      speakerType: 'system',
      message: 'The seats.',
    });
    await saveStory(crypto.randomUUID(), player);
    expect(await read()).toEqual(['I attack.', STORY, 'The seats.']);
  });
});
