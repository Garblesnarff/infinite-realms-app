/**
 * #1974: a PUT that writes `description` on a starter copy is refused (422) with a reason.
 *
 * The story of a starter copy is the template's premise. A description stored on the copy would
 * be saved and then not shown, so the route refuses it. Other fields still save, and a
 * player-made campaign still takes a description.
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

const TEMPLATE_PREMISE =
  'The expedition went down into the cave and the rope gave way behind them.';
const STORED_COPY = 'A copy made before the template changed.';

describeWithDb('#1974 PUT /v1/campaigns/:id: description on a starter copy', () => {
  let app: { handle: (request: Request) => Promise<Response> };
  const starterId = testId('starter-1974-write');
  const owner = testId('user-1974-write');
  const stranger = testId('stranger-1974-write');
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
  const storedDescription = async (id: string): Promise<string | null> => {
    const [row] = await realDb()
      .select({ description: campaigns.description })
      .from(campaigns)
      .where(eq(campaigns.id, id));
    return row.description;
  };

  beforeAll(async () => {
    const modules = await importWithRealDb(async () => ({
      ...(await import('../../../http-pipeline.ts')),
      ...(await import('../campaigns.ts')),
    }));
    app = modules.createRequestPipelineApp().use(modules.campaignsRoutes);

    const db = realDb();
    await db.insert(starterCampaigns).values({
      id: starterId,
      slug: starterId,
      title: `Abyssal Descent ${starterId}`,
      genre: ['horror'],
      tone: ['claustrophobic'],
      difficulty: 'hard',
      premise: TEMPLATE_PREMISE,
    });

    // The body resolveOrCreateStarterCampaign posts, then the session that marks the copy.
    const created = await call('', owner, {
      method: 'POST',
      body: JSON.stringify({
        name: `Abyssal Descent ${starterId}`,
        description: STORED_COPY,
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

  it('refuses a description write on a starter copy with 422 and a reason, and stores nothing', async () => {
    const response = await call(`/${starterCopy}`, owner, {
      method: 'PUT',
      body: JSON.stringify({ description: 'My own story text.' }),
    });
    expect(response.status).toBe(422);
    const refusal = (await response.json()) as { error: string; code: string };
    expect(refusal.error).toContain('comes from its template');
    expect(refusal.code).toBe('BUSINESS_LOGIC_ERROR');
    expect(await storedDescription(starterCopy)).toBe(STORED_COPY);
  });

  it('still saves other fields on a starter copy', async () => {
    const response = await call(`/${starterCopy}`, owner, {
      method: 'PUT',
      body: JSON.stringify({ status: 'paused' }),
    });
    expect(response.status).toBe(200);
    expect(await storedDescription(starterCopy)).toBe(STORED_COPY);
  });

  it('still saves a description on a player-made campaign', async () => {
    const response = await call(`/${playerMade}`, owner, {
      method: 'PUT',
      body: JSON.stringify({ description: 'A better tale.' }),
    });
    expect(response.status).toBe(200);
    expect(await storedDescription(playerMade)).toBe('A better tale.');
  });

  it('a campaign with no session yet is not a copy: reads show its text and a write is allowed', async () => {
    // The window in starter-copy.ts: "Play as" has created the campaign, the game has no session.
    const created = await call('', owner, {
      method: 'POST',
      body: JSON.stringify({ name: `No session yet ${starterId}`, description: STORED_COPY }),
    });
    expect(created.status).toBe(201);
    const id = ((await created.json()) as { id: string }).id;
    campaignIds.push(id);

    const read = await call(`/${id}`, owner);
    expect(((await read.json()) as { description: string }).description).toBe(STORED_COPY);
    const write = await call(`/${id}`, owner, {
      method: 'PUT',
      body: JSON.stringify({ description: 'Written before the session exists.' }),
    });
    expect(write.status).toBe(200);
    expect(await storedDescription(id)).toBe('Written before the session exists.');
  });

  it('a copy whose template row is gone is still a copy: a description write is refused, the read shows the stored text', async () => {
    // starter_campaign_id is text with no foreign key, so the template row can be gone.
    const created = await call('', owner, {
      method: 'POST',
      body: JSON.stringify({ name: `Missing template ${starterId}`, description: STORED_COPY }),
    });
    const id = ((await created.json()) as { id: string }).id;
    campaignIds.push(id);
    await realDb()
      .insert(gameSessions)
      .values({
        campaignId: id,
        starterCampaignId: testId('no-such-template-1974'),
        status: 'active',
      });

    const write = await call(`/${id}`, owner, {
      method: 'PUT',
      body: JSON.stringify({ description: 'Written after the template went.' }),
    });
    expect(write.status).toBe(422);
    expect(await storedDescription(id)).toBe(STORED_COPY);

    // No template row to show, so the read keeps the stored text.
    const read = await call(`/${id}`, owner);
    expect(((await read.json()) as { description: string }).description).toBe(STORED_COPY);
  });

  it('another user gets 404, not the 422 reason, for the copy', async () => {
    const response = await call(`/${starterCopy}`, stranger, {
      method: 'PUT',
      body: JSON.stringify({ description: 'x' }),
    });
    expect(response.status).toBe(404);
  });
});
