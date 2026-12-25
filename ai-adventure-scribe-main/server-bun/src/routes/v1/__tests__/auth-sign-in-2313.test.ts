/**
 * #2313: a sign-in that fails ends on our own sign-in page, and only a session that is over at
 * WorkOS answers the refresh with 401.
 *
 * The routes, the request pipeline and the WorkOS SDK are real. Only the network is stubbed: the
 * SDK builds its own errors from the HTTP answers below.
 */
import { afterAll, beforeEach, describe, expect, it, mock } from 'bun:test';

import {
  REFRESH_SESSION_OVER_REPLY,
  REFRESH_UNAVAILABLE_REPLY,
} from '../../../../../shared/test-fixtures/auth-refresh-replies';

const APP = 'https://app.example.test';
const savedEnv = { ...process.env };
Object.assign(process.env, {
  CORS_ORIGIN: `${APP},https://other.example.test`,
  NODE_ENV: 'test',
  WORKOS_API_KEY: 'test-workos-api-key',
  WORKOS_CLIENT_ID: 'test-client',
});

let answerWorkOS: (signal?: AbortSignal | null) => Promise<Response>;
let workosBodies: Array<Record<string, unknown>> = [];
const logged: unknown[] = [];

const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  if (!String(url).includes('/user_management/authenticate')) {
    throw new Error(`test bug: unexpected request to ${String(url)}`);
  }
  workosBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
  return answerWorkOS(init?.signal);
}) as typeof fetch;

const log = (...args: unknown[]): void => void logged.push(args);
mock.module('../../../lib/logger.js', () => ({
  logger: { debug: log, info: log, warn: log, error: log },
}));
mock.module('../../../lib/drizzle.js', () => ({
  db: {
    query: { users: { findFirst: async () => null } },
    insert: () => ({ values: () => ({ onConflictDoUpdate: async () => undefined }) }),
  },
}));
mock.module('../../../services/account-relink.js', () => ({
  relinkWorkosAccountIfNeeded: async () => undefined,
}));

const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
const { authRoutes } = await import('../auth.js');
const app = createRequestPipelineApp().use(authRoutes);

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const signedIn = async (): Promise<Response> =>
  json(200, {
    user: { object: 'user', id: 'user_1', email: 'a@example.test', email_verified: true },
    access_token: 'workos-access',
    refresh_token: 'workos-refresh',
  });

beforeEach(() => {
  answerWorkOS = signedIn;
  workosBodies = [];
  logged.length = 0;
});

afterAll(() => {
  globalThis.fetch = realFetch;
  process.env = savedEnv;
});

async function startSignIn(
  returnTo = '/app/account',
): Promise<{ state: string; cookie: string; setCookie: string }> {
  const res = await app.handle(
    new Request(`http://localhost/v1/auth/login?returnTo=${encodeURIComponent(returnTo)}`),
  );
  const setCookie = res.headers.get('set-cookie')!;
  return {
    state: new URL(res.headers.get('location')!).searchParams.get('state')!,
    cookie: setCookie.split(';')[0],
    setCookie,
  };
}

async function callback(
  query: Record<string, string>,
  cookie?: string,
): Promise<{ status: number; location: URL; setCookie: string | null }> {
  const res = await app.handle(
    new Request(`http://localhost/v1/auth/callback?${new URLSearchParams(query)}`, {
      headers: cookie ? { cookie } : {},
    }),
  );
  return {
    status: res.status,
    location: new URL(res.headers.get('location') ?? 'https://no-redirect.example.test'),
    setCookie: res.headers.get('set-cookie'),
  };
}

const signInPage = (error: string, returnTo?: string): string => {
  const params = new URLSearchParams({ error, ...(returnTo ? { returnTo } : {}) });
  return `${APP}/auth/sign-in?${params}`;
};

describe('GET /v1/auth/callback sends every failure to our sign-in page (#2313)', () => {
  it('gives the person 30 minutes', async () => {
    expect((await startSignIn()).setCookie).toContain('Max-Age=1800');
  });

  it('a sign-in older than the state cookie', async () => {
    const { state } = await startSignIn();

    const res = await callback({ code: 'c', state });

    expect(res.status).toBe(302);
    expect(res.location.href).toBe(signInPage('sign_in_expired', '/app/account'));
    expect(workosBodies).toHaveLength(0);
  });

  it('an older tab: it is refused, and the newer tab still finishes', async () => {
    const older = await startSignIn();
    const newer = await startSignIn('/app/characters');

    const first = await callback({ code: 'c', state: older.state }, newer.cookie);
    expect(first.status).toBe(302);
    expect(first.location.href).toBe(signInPage('sign_in_replaced', '/app/account'));
    // The cookie belongs to the newer tab, so it stays.
    expect(first.setCookie).toBeNull();
    expect(workosBodies).toHaveLength(0);

    const second = await callback({ code: 'c2', state: newer.state }, newer.cookie);
    expect(second.location.pathname).toBe('/auth/callback');
    expect(second.location.searchParams.get('returnTo')).toBe('/app/characters');
  });

  it('WorkOS sends the person back with an error and no code', async () => {
    const { state, cookie } = await startSignIn();

    const res = await callback(
      { error: 'access_denied', error_description: 'Call 555 to unlock', state },
      cookie,
    );

    expect(res.status).toBe(302);
    // The text from the address bar is not passed on.
    expect(res.location.href).toBe(signInPage('sign_in_not_finished', '/app/account'));
    expect(res.setCookie).toContain('Max-Age=0');
  });

  it('a destination that is too long for the cookie is dropped, not the sign-in', async () => {
    const { state, cookie, setCookie } = await startSignIn(`/app/${'x'.repeat(5000)}`);
    // Browsers keep no cookie above this size.
    expect(setCookie.length).toBeLessThanOrEqual(4096);

    const res = await callback({ code: 'c', state }, cookie);

    expect(res.location.pathname).toBe('/auth/callback');
    expect(res.location.searchParams.get('returnTo')).toBeNull();
  });

  it('a long destination that fits is kept', async () => {
    const returnTo = `/app/${'x'.repeat(2500)}`;
    const { state, cookie } = await startSignIn(returnTo);

    const res = await callback({ code: 'c', state }, cookie);

    expect(res.location.searchParams.get('returnTo')).toBe(returnTo);
  });

  it('logs the code and the status of a refusal, not the answer', async () => {
    const { state, cookie } = await startSignIn();
    answerWorkOS = async () =>
      json(403, {
        code: 'email_verification_required',
        message: 'x',
        email: 'private@example.test',
        pending_authentication_token: 'do-not-log',
      });

    await callback({ code: 'c', state }, cookie);

    // The shape that the real logger prints: an Error with its own fields.
    const lines = logged.map((args) =>
      JSON.stringify(args, (_key, value: unknown) =>
        value instanceof Error ? { ...value, message: value.message } : value,
      ),
    );
    const line = lines.find((text) => text.includes('OAuth callback error'));
    expect(line).toContain('email_verification_required');
    expect(line).toContain('403');
    expect(line).not.toContain('private@example.test');
    expect(line).not.toContain('do-not-log');
  });

  it('a code that WorkOS refuses', async () => {
    const { state, cookie } = await startSignIn();
    answerWorkOS = async () => json(400, { error: 'invalid_grant', error_description: 'used' });

    const res = await callback({ code: 'used', state }, cookie);

    expect(res.status).toBe(302);
    expect(res.location.href).toBe(signInPage('auth_failed', '/app/account'));
  });

  it('a state works once: the callback that uses it also clears it', async () => {
    const { state, cookie } = await startSignIn();
    const first = await callback({ code: 'c', state }, cookie);
    expect(first.location.pathname).toBe('/auth/callback');
    expect(first.setCookie).toContain('ir_oauth_state=;');
    expect(first.setCookie).toContain('Max-Age=0');

    const again = await callback({ code: 'c', state });
    expect(again.location.href).toBe(signInPage('sign_in_expired', '/app/account'));
    expect(workosBodies).toHaveLength(1);
  });

  it.each([
    'https://evil.example/x',
    '//evil.example/x',
    '/.//evil.example/x',
    'javascript:alert(1)',
    '',
  ])('a forged state cannot send the person to %p', async (returnTo) => {
    const state = Buffer.from(JSON.stringify({ nonce: 'x', returnTo })).toString('base64url');

    const res = await callback({ code: 'c', state });

    expect(res.location.href).toBe(signInPage('sign_in_expired'));
  });

  it.each([{ state: 'not base64 json' }, { state: 'x'.repeat(5000) }, {}])(
    'a broken state still ends on the sign-in page: %p',
    async (query) => {
      const res = await callback({ code: 'c', ...query } as Record<string, string>);

      expect(res.location.href).toBe(signInPage('sign_in_expired'));
    },
  );

  it('does not log the cookie header', async () => {
    const { state } = await startSignIn();
    await callback({ code: 'c', state }, 'ir_oauth_state=other; private=do-not-log');

    expect(JSON.stringify(logged)).toContain('OAuth state validation failed');
    expect(JSON.stringify(logged)).not.toContain('do-not-log');
  });
});

describe('POST /v1/auth/refresh tells an ended session from a fault (#2313)', () => {
  const refresh = async (): Promise<{ status: number; body: unknown }> => {
    const res = await app.handle(
      new Request('http://localhost/v1/auth/refresh', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: 'r' }),
      }),
    );
    return { status: res.status, body: await res.json() };
  };

  it.each([
    ['invalid_grant', { error: 'invalid_grant', error_description: 'Session has already ended.' }],
    ['sso_required', { error: 'sso_required', error_description: 'x' }],
    ['mfa_enrollment', { code: 'mfa_enrollment', message: 'x' }],
    ['organization_selection_required', { code: 'organization_selection_required', message: 'x' }],
  ])('401: %s', async (_name, body) => {
    answerWorkOS = async () => json(400, body);

    expect(await refresh()).toEqual(REFRESH_SESSION_OVER_REPLY);
  });

  it.each<[string, () => Promise<Response>]>([
    ['429', async () => json(429, { message: 'Too many requests' })],
    ['500', async () => json(500, { message: 'Internal' })],
    ['503', async () => json(503, { error: 'service_unavailable' })],
    ['a 502 page that is not JSON', async () => new Response('<h1>502</h1>', { status: 502 })],
    [
      'a timeout',
      async () => {
        throw new DOMException('aborted', 'AbortError');
      },
    ],
    [
      'a network fault',
      async () => {
        throw new TypeError('fetch failed');
      },
    ],
    ['our own key is refused', async () => json(401, { message: 'Unauthorized' })],
    ['invalid_client', async () => json(400, { error: 'invalid_client' })],
    // The words in a description decide nothing.
    ['a 500 that mentions it', async () => json(500, { message: 'invalid_grant store is down' })],
  ])('503: %s', async (_name, answer) => {
    answerWorkOS = answer;

    expect(await refresh()).toEqual(REFRESH_UNAVAILABLE_REPLY);
  });

  it('503 when WorkOS never answers, before the 15 s that the browser waits', async () => {
    const realSetTimeout = globalThis.setTimeout;
    const waits: number[] = [];
    globalThis.setTimeout = ((run: () => void, ms = 0) => {
      waits.push(ms);
      return realSetTimeout(run, 0);
    }) as typeof setTimeout;
    answerWorkOS = (signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('', 'AbortError')));
      });

    try {
      expect(await refresh()).toEqual(REFRESH_UNAVAILABLE_REPLY);
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
    expect(waits.length).toBeGreaterThan(0);
    expect(Math.max(...waits)).toBeLessThan(15_000);
  });

  it('200 with the new pair when WorkOS is well again', async () => {
    expect(await refresh()).toEqual({
      status: 200,
      body: { accessToken: 'workos-access', refreshToken: 'workos-refresh' },
    });
  });
});
