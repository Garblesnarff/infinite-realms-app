/**
 * #2336 items 10 and 7, on the real routes and the real database: the campaign list says when each
 * campaign was last played, and the recap of a long story reads its end.
 */
import { afterAll, beforeAll, expect, it, mock, spyOn } from 'bun:test';
import { inArray } from 'drizzle-orm';

import {
  campaigns,
  characters,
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
}

const ownerId = testId('2336-owner');
const strangerId = testId('2336-stranger');
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => {
    const userId = { owner: ownerId, stranger: strangerId }[request.headers.get('x-who') ?? ''];
    return userId
      ? { user: { userId, email: 'x@example.test', plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' };
  },
}));

const app = await importWithRealDb(async () => {
  const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
  const { campaignsRoutes } = await import('../campaigns.js');
  return createRequestPipelineApp().use(campaignsRoutes);
});
const { chronicleGenerator } = await importWithRealDb(
  () => import('../../../services/chronicle-generator.js'),
);
const { LLMProviderService } = await importWithRealDb(
  () => import('../../../services/llm-provider-service.js'),
);
const { AIUsageService } = await importWithRealDb(
  () => import('../../../services/ai-usage-service.js'),
);

const at = (day: number): Date => new Date(Date.UTC(2026, 10, day, 12));

describeWithDb('day two (#2336)', () => {
  let db: ReturnType<typeof realDb>;
  const made: string[] = [];

  const campaign = async (name: string, day: number, userId = ownerId): Promise<string> => {
    const [row] = await db
      .insert(campaigns)
      .values({ userId, name, createdAt: at(day) })
      .returning({ id: campaigns.id });
    made.push(row!.id);
    return row!.id;
  };
  const session = async (
    campaignId: string,
    start: number,
    last: number | null,
    status = 'active',
  ) => {
    const [row] = await db
      .insert(gameSessions)
      .values({
        campaignId,
        status,
        sessionNumber: 1,
        startTime: at(start),
        updatedAt: last === null ? null : at(last),
      })
      .returning({ id: gameSessions.id });
    return row!.id;
  };
  const list = async (who: string): Promise<Array<Record<string, unknown>>> => {
    const response = await app.handle(
      new Request('http://localhost/v1/campaigns', { headers: { 'x-who': who } }),
    );
    expect(response.status).toBe(200);
    return (await response.json()) as Array<Record<string, unknown>>;
  };

  beforeAll(() => {
    db = realDb();
  });

  afterAll(async () => {
    if (made.length) await db.delete(campaigns).where(inArray(campaigns.id, made));
    await closeRealDb();
  });

  it('the list says when each campaign was last played, and keeps its order', async () => {
    const played = await campaign('Played', 1);
    await session(played, 2, 5, 'completed');
    await session(played, 6, 20);
    await session(played, 7, null);
    const never = await campaign('Never played', 3);
    const opened = await campaign('Opened', 2);
    await session(opened, 9, null);
    const foreign = await campaign('Foreign', 4, strangerId);
    await session(foreign, 5, 25);

    const rows = await list('owner');
    expect(rows.map((row) => row.id)).toEqual([never, opened, played]);
    expect(rows.map((row) => row.last_played_at)).toEqual([
      null,
      at(9).toISOString(),
      at(20).toISOString(),
    ]);
    expect((await list('stranger')).map((row) => row.id)).toEqual([foreign]);
  });

  const recapOf = async (rows: number): Promise<number[]> => {
    const campaignId = await campaign(`Long ${rows}`, 1);
    const [hero] = await db
      .insert(characters)
      .values({ userId: ownerId, campaignId, name: 'Lana' })
      .returning({ id: characters.id });
    const sessionId = await session(campaignId, 1, 2);
    if (rows)
      await db.insert(dialogueHistory).values(
        Array.from({ length: rows }, (_, index) => ({
          sessionId,
          speakerId: hero!.id,
          speakerType: index % 2 ? 'dm' : 'player',
          message: `Row ${index + 1}.`,
          sequenceNumber: index + 1,
          // Two rows share one time, as rows of one write do.
          createdAt: new Date(at(1).getTime() + Math.floor(index / 2) * 60_000),
        })),
      );
    const quota = spyOn(AIUsageService, 'checkQuotaAndConsume').mockResolvedValue({
      allowed: true,
    } as never);
    let prompt = '';
    const model = spyOn(LLMProviderService, 'generate').mockImplementation((async (input: {
      prompt: string;
    }) => {
      prompt = input.prompt;
      return { text: '{"summaryText":"s","previouslyOn":"p"}' };
    }) as never);
    try {
      await chronicleGenerator.generateFreeChronicle(sessionId, ownerId);
    } finally {
      quota.mockRestore();
      model.mockRestore();
    }
    return [...prompt.matchAll(/Row (\d+)\./g)].map((match) => Number(match[1]));
  };

  it('the recap of a long story has its first 5 and its newest rows, once and in order', async () => {
    const read = await recapOf(440);
    expect(read.slice(0, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(read.slice(-10)).toEqual([431, 432, 433, 434, 435, 436, 437, 438, 439, 440]);
    // Between them only rows of the newest 400.
    expect(read.slice(5).every((row) => row > 40)).toBe(true);
    expect(read).toEqual([...new Set(read)].sort((a, b) => a - b));
  });

  it('a story of 402 rows has no row twice, and a short one is read whole', async () => {
    const read = await recapOf(402);
    expect(read.slice(0, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(read).toEqual([...new Set(read)].sort((a, b) => a - b));
    expect(await recapOf(3)).toEqual([1, 2, 3]);
    expect(await recapOf(0)).toEqual([]);
  });
});
