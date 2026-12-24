import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DM_ROLL_REPLY_TURNS } from '../../../../shared/test-fixtures/dm-roll-reply-saves';

import { clearSessionEnded, loadCachedSession, persistSession } from '@/services/auth/TokenService';
import { userDataApi } from '@/services/user-data-api';

vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/lib/auth-gate', () => ({ waitForAuth: vi.fn().mockResolvedValue(undefined) }));

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

/**
 * #1113: the real client chain (user-data API, rest client, TokenService) against a server that
 * checks the token before the handler runs. The body is the shared fixture that
 * `session-messages-dm-roll-reply.test.ts` posts through the real route schema (#2280).
 */
describe('a POST that meets an expired access token (#1113)', () => {
  const handled: unknown[] = [];
  const refused: unknown[] = [];
  const refreshBodies: unknown[] = [];

  beforeEach(() => {
    handled.length = 0;
    refused.length = 0;
    refreshBodies.length = 0;
    clearSessionEnded();
    window.localStorage.clear();
    window.sessionStorage.clear();
    persistSession({ access_token: 'old-access', refresh_token: 'old-refresh' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        const body: unknown = JSON.parse(String(init.body));
        if (String(url).endsWith('/v1/auth/refresh')) {
          refreshBodies.push(body);
          return json(200, { accessToken: 'new-access', refreshToken: 'new-refresh' });
        }
        if (!String(url).endsWith('/v1/sessions/session-1/messages') || init.method !== 'POST')
          return json(404, {});
        if (new Headers(init.headers).get('Authorization') !== 'Bearer new-access') {
          refused.push(body);
          return json(401, { error: 'Unauthorized' });
        }
        handled.push(body);
        return json(200, { ok: true });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(DM_ROLL_REPLY_TURNS)(
    'reaches the handler one time with its whole body: $name',
    async ({ wireBody }) => {
      await userDataApi.saveSessionMessages('session-1', wireBody as never);

      expect(refused).toEqual([wireBody]);
      expect(refreshBodies).toEqual([{ refreshToken: 'old-refresh' }]);
      expect(handled).toEqual([wireBody]);
      expect(loadCachedSession()).toEqual({
        access_token: 'new-access',
        refresh_token: 'new-refresh',
      });
    },
  );

  it('two POSTs that expire together share one refresh and reach the handler once each', async () => {
    const [first, second] = DM_ROLL_REPLY_TURNS.map((turn) => turn.wireBody);
    await Promise.all([
      userDataApi.saveSessionMessages('session-1', first as never),
      userDataApi.saveSessionMessages('session-1', second as never),
    ]);

    expect(refreshBodies).toHaveLength(1);
    expect(handled).toHaveLength(2);
    expect(handled).toEqual(expect.arrayContaining([first, second]));
  });
});
