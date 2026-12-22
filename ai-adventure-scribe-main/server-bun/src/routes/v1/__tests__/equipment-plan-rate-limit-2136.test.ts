/**
 * #2136: the equipment read refused a paid player at the free limit.
 *
 * `planRateLimit` ran before `requireAuth` on these routes, so it saw no user: every caller got
 * the free per-IP limit (60 a minute), and that IP bucket is shared with the session, combat and
 * encounter routes. During a fight the sheet then lost its gear while `/v1/characters/:id`,
 * which has no such limit, still answered.
 */
import { describe, expect, it, mock } from 'bun:test';

Object.assign(process.env, {
  DATABASE_URL: 'postgres://localhost:5432/test',
  NODE_ENV: 'test',
  TRUST_PROXY_HEADERS: 'true',
});

const testLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => testLogger,
};
mock.module('../../../lib/logger.js', () => ({
  logger: testLogger,
  combatLogger: testLogger,
  spellLogger: testLogger,
  progressionLogger: testLogger,
  errorLogSerializers: {},
  default: testLogger,
}));
// The token is `<plan>:<user id>`.
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => {
    const token = (request.headers.get('authorization') || '').replace(/^Bearer /, '');
    if (!token) return { user: null, error: 'Unauthorized' };
    const [plan, userId] = token.split(':');
    return { user: { userId, email: `${userId}@example.test`, plan }, error: null };
  },
}));
const sql = (strings: TemplateStringsArray): unknown => {
  const text = strings.join('?');
  if (text.includes('FROM public.characters')) {
    return [{ user_id: 'paid-player', owner_id: 'free-player' }];
  }
  if (text.includes('WHERE character_id')) return [{ id: 'row-1', item_name: 'greataxe' }];
  return [];
};
mock.module('../../../lib/db.js', () => ({ sql }));

const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
const { issue1784DataRoutes } = await import('../issue-1784-data.js');
const app = createRequestPipelineApp().use(issue1784DataRoutes);

const FREE_LIMIT = 60;

const readEquipment = (token: string | null, clientIp: string): Promise<Response> =>
  app.handle(
    new Request('http://localhost/v1/characters/character-1/equipment', {
      headers: {
        'x-forwarded-for': clientIp,
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    }),
  );

describe('equipment reads use the limit of the player plan (#2136)', () => {
  it('a paid player still gets the axe after the free limit', async () => {
    for (let i = 0; i <= FREE_LIMIT; i += 1) {
      const res = await readEquipment('pro:paid-player', '10.21.36.1');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual([{ id: 'row-1', item_name: 'greataxe' }]);
    }
  });

  it('a free player is still limited, by the per-user bucket too', async () => {
    for (let i = 0; i < FREE_LIMIT; i += 1) {
      expect((await readEquipment('free:free-player', `10.21.37.${i}`)).status).toBe(200);
    }
    const refused = await readEquipment('free:free-player', '10.21.38.1');
    expect(refused.status).toBe(429);
    const body = (await refused.json()) as { error: { details: { scope: string } } };
    expect(body.error.details.scope).toBe('user');
  });

  it('a request with no sign-in is still refused with 401', async () => {
    expect((await readEquipment(null, '10.21.39.1')).status).toBe(401);
  });
});
