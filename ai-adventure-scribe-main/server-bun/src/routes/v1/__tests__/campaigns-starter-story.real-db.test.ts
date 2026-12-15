/**
 * #1974: a player's copy of a starter campaign shows the template's current story.
 *
 * "Play as" (resolveOrCreateStarterCampaign, src/services/starter-campaign-bootstrap.ts) posts
 * the template premise once as the new campaign's description. A copy made before a re-ingest
 * kept the old 500-character cut ("…Inspired by The Descent, D..."), and every in-app surface
 * read it from GET /v1/campaigns. The routes now return the template premise for a campaign
 * that has a starter session; a player-made campaign keeps its own description.
 */
import { afterAll, beforeAll, expect, it, mock } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';

import { campaigns, gameSessions, starterCampaigns } from '../../../../../db/schema/index';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.ts';

const stub = () => ({
  info: mock(() => {}),
  warn: mock(() => {}),
  error: mock(() => {}),
  debug: mock(() => {}),
  child: () => stub(),
});

let authUserId = '';

mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId: authUserId, email: 'user@example.test', plan: 'free' },
    error: null,
  }),
}));
mock.module('../../../lib/logger.js', () => ({
  logger: stub(),
  combatLogger: stub(),
  spellLogger: stub(),
  progressionLogger: stub(),
  errorLogSerializers: {},
  default: stub(),
}));

if (hasRealDb && !process.env.DATABASE_URL && process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}
if (hasRealDb) {
  process.env.CORS_ORIGIN ??= 'http://localhost:5173';
  process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';
  process.env.PORT ??= '8888';
}

/** The premise as the pre-#2011 ingest stored it: the first 497 characters and "...". */
const OLD_PREMISE =
  `${'The expedition went down into the cave and the rope gave way behind them, so the only way out is through. '.repeat(6)}Inspired by The Descent, D`.slice(
    -497,
  );
const OLD_COPY = `${OLD_PREMISE}...`;
const NEW_PREMISE =
  'The expedition went down into the cave and the rope gave way behind them. The only way out is through.';

describeWithDb('#1974 GET /v1/campaigns: a starter copy reads the template story', () => {
  let app: { handle: (request: Request) => Promise<Response> };
  const starterId = testId('starter-1974-story');
  const owner = testId('user-1974-story');
  const stranger = testId('stranger-1974-story');
  const campaignIds: string[] = [];
  let starterCopy = '';
  let playerMade = '';

  const call = (path: string, as: string, init?: RequestInit): Promise<Response> => {
    authUserId = as;
    return app.handle(
      new Request(`http://localhost/v1/campaigns${path}`, {
        ...init,
        headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
      }),
    );
  };

  beforeAll(async () => {
    const modules = await importWithRealDb(async () => ({
      ...(await import('../../../http-pipeline.ts')),
      ...(await import('../campaigns.ts')),
    }));
    app = modules.createRequestPipelineApp().use(modules.campaignsRoutes);

    expect(OLD_COPY).toHaveLength(500);
    expect(OLD_COPY.endsWith('Inspired by The Descent, D...')).toBe(true);

    const db = realDb();
    // The template after the re-ingest: the film line is gone.
    await db.insert(starterCampaigns).values({
      id: starterId,
      slug: starterId,
      title: `Abyssal Descent ${starterId}`,
      genre: ['horror'],
      tone: ['claustrophobic'],
      difficulty: 'hard',
      premise: NEW_PREMISE,
    });

    // The body resolveOrCreateStarterCampaign posts (name, description = premise, genre, tone,
    // difficulty_level, campaign_length, status, background_image), with the old premise.
    const created = await call('', owner, {
      method: 'POST',
      body: JSON.stringify({
        name: `Abyssal Descent ${starterId}`,
        description: OLD_COPY,
        genre: 'horror',
        tone: 'claustrophobic',
        difficulty_level: 'hard',
        campaign_length: 'full',
        status: 'active',
        background_image: null,
      }),
    });
    expect(created.status).toBe(201);
    starterCopy = ((await created.json()) as { id: string }).id;
    campaignIds.push(starterCopy);
    await db.insert(gameSessions).values({
      campaignId: starterCopy,
      starterCampaignId: starterId,
      status: 'active',
    });

    const own = await call('', owner, {
      method: 'POST',
      body: JSON.stringify({ name: `My own ${starterId}`, description: 'A tale I wrote.' }),
    });
    expect(own.status).toBe(201);
    playerMade = ((await own.json()) as { id: string }).id;
    campaignIds.push(playerMade);
    await db.insert(gameSessions).values({ campaignId: playerMade, status: 'active' });
  });

  afterAll(async () => {
    const db = realDb();
    if (campaignIds.length > 0) {
      await db.delete(gameSessions).where(inArray(gameSessions.campaignId, campaignIds));
      await db.delete(campaigns).where(inArray(campaigns.id, campaignIds));
    }
    await db.delete(starterCampaigns).where(eq(starterCampaigns.id, starterId));
    await closeRealDb();
  });

  it('GET /:id returns the template premise for the starter copy, not the stored cut', async () => {
    const response = await call(`/${starterCopy}`, owner);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { description: string };
    expect(body.description).toBe(NEW_PREMISE);
    expect(body.description).not.toContain('Inspired by');

    // The stored copy is not rewritten: this is a read rule, not a data change.
    const [row] = await realDb()
      .select({ description: campaigns.description })
      .from(campaigns)
      .where(eq(campaigns.id, starterCopy));
    expect(row.description).toBe(OLD_COPY);
  });

  it('GET / returns the template premise for the copy and the own text for a player-made campaign', async () => {
    const response = await call('', owner);
    expect(response.status).toBe(200);
    const rows = (await response.json()) as Array<{ id: string; description: string | null }>;
    const byId = new Map(rows.map((row) => [row.id, row.description]));
    expect(byId.get(starterCopy)).toBe(NEW_PREMISE);
    expect(byId.get(playerMade)).toBe('A tale I wrote.');
  });

  it('PUT /:id answers with the template premise too', async () => {
    const response = await call(`/${starterCopy}`, owner, {
      method: 'PUT',
      body: JSON.stringify({ status: 'active' }),
    });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { description: string }).description).toBe(NEW_PREMISE);
  });

  it('another user still gets 404 for the copy', async () => {
    const response = await call(`/${starterCopy}`, stranger);
    expect(response.status).toBe(404);
  });
});
