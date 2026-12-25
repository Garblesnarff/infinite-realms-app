/**
 * #2136 item 2: "you pay 10 gp" was logged as applied and took nothing; found gold became an
 * item row; a 100 gp reward was refused with every other item in the reply.
 *
 * Real: the story-item writer that /v1/llm/generate calls, the engine chat line, the character
 * GET route and the database. Stubbed: auth and the logger. No provider is called.
 * Requires TEST_DATABASE_URL or DATABASE_URL — see fixtures/real-db.ts.
 */
import { afterAll, expect, it, mock } from 'bun:test';
import { and, asc, eq } from 'drizzle-orm';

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
  characterEquipment,
  characters,
  dialogueHistory,
  gameSessions,
  inventoryItems,
  storyItemEvents,
} from '../../../../db/schema/index';

import type { StoryItemChange } from '../dm/story-items.js';

const stub = () => ({
  info: mock(() => {}),
  warn: mock(() => {}),
  error: mock(() => {}),
  debug: mock(() => {}),
  child: () => stub(),
});
mock.module('../../lib/logger.js', () => ({
  logger: stub(),
  combatLogger: stub(),
  spellLogger: stub(),
  progressionLogger: stub(),
  errorLogSerializers: {},
}));

const userId = testId('story-gold-user');
mock.module('../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) =>
    request.headers.get('authorization') === 'Bearer owner'
      ? { user: { userId, email: 'story-gold@example.test', plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' },
}));

if (hasRealDb) {
  process.env.PORT ??= '3100';
  process.env.CORS_ORIGIN ??= 'http://localhost:3100';
  process.env.WORKOS_API_KEY ??= 'test-dummy-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-dummy-client-id';
}

const { applyStoryItems, applyStoryItemsOnce } = await importWithRealDb(
  () => import('../dm/story-items.js'),
);
const { ensureGoldNotices } = await importWithRealDb(() => import('../dm/story-gold.js'));
const pipeline = await importWithRealDb(async () => {
  const { createRequestPipelineApp } = await import('../../http-pipeline.js');
  const { charactersRoutes } = await import('../../routes/v1/characters.js');
  return createRequestPipelineApp().use(charactersRoutes);
});

const lose = (name: string, quantity = 1): StoryItemChange => ({ name, quantity, change: 'lose' });
const gain = (name: string, quantity = 1): StoryItemChange => ({ name, quantity, change: 'gain' });

describeWithDb('story gold moves the purse (#2136)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const campaignIds: string[] = [];
  const characterIds: string[] = [];

  async function hero(goldPieces: number): Promise<{ characterId: string; sessionId: string }> {
    const [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: 'Story gold' })
      .returning({ id: campaigns.id });
    campaignIds.push(campaignId);
    const [{ id: characterId }] = await db
      .insert(characters)
      .values({ userId, campaignId, name: 'Dulce', level: 1, class: 'Fighter', goldPieces })
      .returning({ id: characters.id });
    characterIds.push(characterId);
    const [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId })
      .returning({ id: gameSessions.id });
    await playerSays(sessionId);
    return { characterId, sessionId };
  }

  const playerSays = (sessionId: string) =>
    db.insert(dialogueHistory).values({ sessionId, speakerType: 'player', message: 'I pay.' });

  const purse = async (characterId: string): Promise<number | null> => {
    const [row] = await db
      .select({ gold: characters.goldPieces })
      .from(characters)
      .where(eq(characters.id, characterId));
    return row.gold;
  };
  const itemNames = async (characterId: string): Promise<string[]> => {
    const rows = await db
      .select({ name: inventoryItems.name })
      .from(inventoryItems)
      .where(eq(inventoryItems.characterId, characterId));
    const sheet = await db
      .select({ name: characterEquipment.itemName })
      .from(characterEquipment)
      .where(eq(characterEquipment.characterId, characterId));
    return [...rows, ...sheet].map((row) => row.name).sort();
  };
  const engineLines = async (sessionId: string): Promise<string[]> => {
    const rows = await db
      .select({ message: dialogueHistory.message })
      .from(dialogueHistory)
      .where(
        and(eq(dialogueHistory.sessionId, sessionId), eq(dialogueHistory.speakerType, 'system')),
      )
      .orderBy(asc(dialogueHistory.sequenceNumber));
    return rows.map((row) => row.message);
  };

  afterAll(async () => {
    for (const id of characterIds) {
      await db.delete(storyItemEvents).where(eq(storyItemEvents.characterId, id));
      await db.delete(gameSessions).where(eq(gameSessions.characterId, id));
      await db.delete(characters).where(eq(characters.id, id));
    }
    for (const id of campaignIds) await db.delete(campaigns).where(eq(campaigns.id, id));
    await closeRealDb();
  });

  // The four rows of the report on #2136, each with a purse of 50.
  it.each([
    ['a payment', [lose('gold pieces', 10)], 40, ['⚙️ Engine: Gold — −10 gp. 40 gp left.']],
    ['a reward', [gain('gold pieces', 15)], 65, ['⚙️ Engine: Gold — +15 gp. You have 65 gp.']],
    ['the amount in the name', [gain('10 gp')], 60, ['⚙️ Engine: Gold — +10 gp. You have 60 gp.']],
    [
      'a sale and a payment in one reply',
      [lose('gold pieces', 60), gain('gold pieces', 15)],
      5,
      ['⚙️ Engine: Gold — +15 gp. You have 65 gp.', '⚙️ Engine: Gold — −60 gp. 5 gp left.'],
    ],
    [
      'the name "gold (gp)"',
      [gain('gold (gp)', 5)],
      55,
      ['⚙️ Engine: Gold — +5 gp. You have 55 gp.'],
    ],
    [
      'the largest quest reward',
      [gain('gold pieces', 10_000)],
      10_050,
      ['⚙️ Engine: Gold — +10,000 gp. You have 10,050 gp.'],
    ],
    [
      'a fortune, cut to the cap,',
      [gain('gold pieces', 9_000), gain('5,000,000,000 gp')],
      10_050,
      ['⚙️ Engine: Gold — +10,000 gp (the most one reply can give). You have 10,050 gp.'],
    ],
    ['100 gp of back pay', [gain('gp', 100)], 150, ['⚙️ Engine: Gold — +100 gp. You have 150 gp.']],
  ] as Array<[string, StoryItemChange[], number, string[]]>)(
    '%s moves the purse, makes no item, and says so once',
    async (_case, items, expected, lines) => {
      const { characterId, sessionId } = await hero(50);

      expect(await applyStoryItems({ userId, sessionId, items })).toBe('applied');

      expect(await purse(characterId)).toBe(expected);
      expect(await itemNames(characterId)).toEqual([]);
      expect((await engineLines(sessionId)).sort()).toEqual([...lines].sort());
    },
  );

  it('refuses a payment larger than the purse: nothing moves, one line, also on Retry', async () => {
    const { characterId, sessionId } = await hero(4);
    const items = [lose('gold pieces', 10)];

    await applyStoryItems({ userId, sessionId, items });
    // Gold that arrives before the Retry must not make the old payment go through.
    await db.update(characters).set({ goldPieces: 30 }).where(eq(characters.id, characterId));
    expect(await applyStoryItems({ userId, sessionId, items })).toBe('already_applied');

    expect(await purse(characterId)).toBe(30);
    expect(await engineLines(sessionId)).toEqual([
      '⚙️ Engine: Gold — Not enough gold: 10 gp needed, you have 4 gp. No gold was paid and no item changed hands.',
    ]);
  });

  it('a paid line moves up with its reply when that is saved after the next turn (#2234)', async () => {
    const { sessionId } = await hero(50);
    const { SessionMessageService } = await importWithRealDb(
      () => import('../session/session-message-service.js'),
    );
    const { messages: before } = await SessionMessageService.getRecentMessages(sessionId, userId);
    const replyId = crypto.randomUUID();
    await playerSays(sessionId);
    await applyStoryItems({
      userId,
      sessionId,
      dialogueId: replyId,
      items: [lose('gold pieces', 10)],
    });
    await SessionMessageService.addMessage(
      {
        id: replyId,
        sessionId,
        speakerType: 'dm',
        message: 'The late story.',
        context: { tellsThroughRowId: before[0].id },
      },
      userId,
    );
    const { messages } = await SessionMessageService.getRecentMessages(sessionId, userId);
    expect(messages.map((row) => row.message)).toEqual([
      'I pay.',
      '⚙️ Engine: Gold — −10 gp. 40 gp left.',
      'The late story.',
      'I pay.',
    ]);
  });

  it('a deal the hero cannot pay for moves no item in or out, also on Retry (#2166 probe)', async () => {
    const { characterId, sessionId } = await hero(4);
    await applyStoryItems({ userId, sessionId, items: [gain('Dagger')] });
    const owned = await itemNames(characterId);
    await playerSays(sessionId);
    const deal = [lose('gold pieces', 10), lose('Dagger'), gain('Rope')];

    expect(await applyStoryItems({ userId, sessionId, items: deal })).toBe('applied');
    await db.update(characters).set({ goldPieces: 30 }).where(eq(characters.id, characterId));
    expect(await applyStoryItems({ userId, sessionId, items: deal })).toBe('already_applied');

    expect(await itemNames(characterId)).toEqual(owned);
    expect(await purse(characterId)).toBe(30);
    expect(await engineLines(sessionId)).toEqual([
      '⚙️ Engine: Gold — Not enough gold: 10 gp needed, you have 4 gp. No gold was paid and no item changed hands.',
    ]);

    // The next message is a new deal, and this one is paid.
    await playerSays(sessionId);
    await applyStoryItems({ userId, sessionId, items: [lose('gold pieces', 10), gain('Rope')] });
    expect(await purse(characterId)).toBe(20);
    expect((await itemNames(characterId)).length).toBe(owned.length + 2);
  });

  it('a cut gain is paid once and says once that it was cut, also on Retry', async () => {
    const { characterId, sessionId } = await hero(0);
    const items = [gain('gold pieces', 1_000_000)];
    expect(await applyStoryItems({ userId, sessionId, items })).toBe('applied');
    expect(await applyStoryItems({ userId, sessionId, items })).toBe('already_applied');
    expect(await purse(characterId)).toBe(10_000);
    expect(await engineLines(sessionId)).toHaveLength(1);
  });

  it('pays once when two calls for one message overlap, and again on the next message', async () => {
    const { characterId, sessionId } = await hero(50);
    const pay = () => applyStoryItems({ userId, sessionId, items: [lose('gold', 10)] });

    expect((await Promise.all([pay(), pay()])).sort()).toEqual(['already_applied', 'applied']);
    expect(await purse(characterId)).toBe(40);
    expect(await engineLines(sessionId)).toHaveLength(1);

    await playerSays(sessionId);
    expect(await pay()).toBe('applied');
    expect(await purse(characterId)).toBe(30);
    expect(await engineLines(sessionId)).toHaveLength(2);
  });

  it('keeps the other items of the reply, and leaves silver and gold objects as items', async () => {
    const { characterId, sessionId } = await hero(50);

    await applyStoryItems({
      userId,
      sessionId,
      items: [
        lose('gold pieces', 10),
        gain('Rope'),
        gain('gold ring'),
        gain('pouch with 15 gp'),
        gain('silver pieces', 20),
      ],
    });

    expect(await purse(characterId)).toBe(40);
    expect(new Set(await itemNames(characterId)).size).toBe(4);
    expect(await itemNames(characterId)).toContain('gold ring');
  });

  it('still refuses more than 99 of a thing', async () => {
    const { characterId, sessionId } = await hero(50);
    expect(await applyStoryItems({ userId, sessionId, items: [gain('Torch', 100)] })).toBe(
      'invalid_items',
    );
    expect(await itemNames(characterId)).toEqual([]);
  });

  it('a line that could not be saved is posted by the next call', async () => {
    const { characterId, sessionId } = await hero(50);
    const [message] = await db
      .select({ createdAt: dialogueHistory.createdAt })
      .from(dialogueHistory)
      .where(eq(dialogueHistory.sessionId, sessionId));
    const turn = { characterId, sessionId, playerMessageAt: message.createdAt as Date };
    await applyStoryItemsOnce({ ...turn, items: [lose('gold pieces', 10)] });
    await ensureGoldNotices({ ...turn, userId, purse: 40 }, async () => {
      throw new Error('chat is down');
    });
    expect(await engineLines(sessionId)).toEqual([]);

    await applyStoryItems({ userId, sessionId, items: [lose('gold pieces', 10)] });

    expect(await engineLines(sessionId)).toEqual(['⚙️ Engine: Gold — −10 gp. 40 gp left.']);
    expect(await purse(characterId)).toBe(40);
  });

  it('never moves the purse of a hero of another user', async () => {
    const { characterId, sessionId } = await hero(50);
    expect(
      await applyStoryItems({
        userId: testId('stranger'),
        sessionId,
        items: [lose('gold pieces', 10)],
      }),
    ).toBe('no_character');
    expect(await purse(characterId)).toBe(50);
  });

  it('the character GET that the session sheet reloads carries the new purse', async () => {
    const { characterId, sessionId } = await hero(50);
    await applyStoryItems({ userId, sessionId, items: [lose('gold pieces', 10)] });

    const res = await (
      await pipeline
    ).handle(
      new Request(`http://localhost/v1/characters/${characterId}`, {
        headers: { authorization: 'Bearer owner' },
      }),
    );

    expect(res.status).toBe(200);
    expect(((await res.json()) as { gold_pieces: number }).gold_pieces).toBe(40);
  });
});
