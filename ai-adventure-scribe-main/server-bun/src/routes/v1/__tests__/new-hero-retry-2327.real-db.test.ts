/**
 * #2327: a create request that comes two times with the same hero id makes one hero. Through the
 * real route and a real database; only the sign-in is replaced.
 */
import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';

import { characters, characterStats } from '../../../../../db/schema/index';
import { NEW_HERO_BODY } from '../../../../../shared/test-fixtures/new-hero-retry-2327';
import {
  closeRealDb,
  describeWithDb,
  grantLegendPlan,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db';

process.env.PORT ??= '8893';
process.env.CORS_ORIGIN ??= 'http://localhost:8891';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';

const real = await importWithRealDb(async () => ({
  auth: await import('../../../lib/auth'),
  ...(await import('../../../http-pipeline')),
  ...(await import('../characters')),
}));

describeWithDb('#2327 a lost answer does not make a second hero', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const owner = testId('retry-2327');
  const other = testId('retry-2327-other');
  let app: { handle: (request: Request) => Promise<Response> };
  let auth: { mockRestore: () => void };

  beforeAll(async () => {
    app = real.createRequestPipelineApp().use(real.charactersRoutes);
    auth = spyOn(real.auth, 'authenticateRequest').mockImplementation((async (
      request: Request,
    ) => ({
      user: {
        userId: request.headers.get('authorization')?.replace('Bearer ', ''),
        email: 'user@example.test',
        plan: 'tester',
      },
      error: null,
    })) as never);
    await grantLegendPlan(owner);
    await grantLegendPlan(other);
  });
  afterAll(async () => {
    auth.mockRestore();
    await db.delete(characters).where(inArray(characters.userId, [owner, other]));
    await closeRealDb();
  });

  const create = async (body: unknown, userId = owner) => {
    const response = await app.handle(
      new Request('http://localhost/v1/characters', {
        method: 'POST',
        headers: { authorization: `Bearer ${userId}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    const json = (await response.json()) as Record<string, unknown>;
    return { status: response.status, json };
  };
  const heroesOf = (userId: string) =>
    db.select({ id: characters.id }).from(characters).where(eq(characters.userId, userId));

  it('the second try gets the hero of the first one', async () => {
    const hero_id = crypto.randomUUID();
    const first = await create({ hero_id, ...NEW_HERO_BODY });
    expect([first.status, first.json.id, first.json.already_saved]).toEqual([
      201,
      hero_id,
      undefined,
    ]);
    const second = await create({ hero_id, ...NEW_HERO_BODY, class: 'Rogue' });
    expect(second).toMatchObject({
      status: 200,
      json: { id: hero_id, already_saved: true, name: NEW_HERO_BODY.name, class: 'Fighter' },
    });
    expect(await heroesOf(owner)).toEqual([{ id: hero_id }]);
    expect(
      await db.select().from(characterStats).where(eq(characterStats.characterId, hero_id)),
    ).toHaveLength(1);
  });

  it('two tries at the same time make one hero', async () => {
    const before = (await heroesOf(owner)).length;
    const hero_id = crypto.randomUUID();
    const tries = await Promise.all(
      Array.from({ length: 4 }, () => create({ hero_id, ...NEW_HERO_BODY })),
    );
    expect(tries.map((answer) => answer.json.id)).toEqual(Array(4).fill(hero_id));
    expect(tries.filter((answer) => answer.status === 201)).toHaveLength(1);
    expect(await heroesOf(owner)).toHaveLength(before + 1);
  });

  it('another player with the same id gets nothing of the hero', async () => {
    const hero_id = crypto.randomUUID();
    await create({ hero_id, ...NEW_HERO_BODY });
    const answer = await create({ hero_id, ...NEW_HERO_BODY, name: 'Thief' }, other);
    expect(answer.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(answer.json)).not.toContain(NEW_HERO_BODY.name);
    expect(await heroesOf(other)).toEqual([]);
  });

  it('with no id, as before, each request makes a hero; a bad id is refused', async () => {
    const before = (await heroesOf(owner)).length;
    await create(NEW_HERO_BODY);
    await create(NEW_HERO_BODY);
    expect(await heroesOf(owner)).toHaveLength(before + 2);
    expect((await create({ hero_id: 'mine', ...NEW_HERO_BODY })).status).toBe(422);
  });
});
