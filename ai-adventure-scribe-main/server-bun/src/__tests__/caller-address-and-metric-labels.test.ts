/**
 * The real app: which address a limit counts, what the metrics are labelled with, and that the API
 * documentation page is a development page.
 */
import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'bun:test';
import { Elysia } from 'elysia';

process.env.DATABASE_URL ??= 'postgres://boot-smoke:boot-smoke@127.0.0.1:1/boot_smoke';
process.env.WORKOS_API_KEY ??= 'test-dummy-key';
process.env.WORKOS_CLIENT_ID ??= 'test-dummy-client-id';
process.env.PORT ??= '3100';
process.env.CORS_ORIGIN ??= 'http://localhost:3100';
process.env.SUPABASE_URL ??= 'http://127.0.0.1:1';
process.env.SUPABASE_ANON_KEY ??= 'test-dummy-anon';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'test-dummy-service';
process.env.RESEND_API_KEY ??= 'test-dummy-resend';

const { createApp } = await import('../app.js');
const app = createApp();

/** Runs `body` with these settings, then puts the old ones back. */
const withEnv = async (values: Record<string, string>, body: () => Promise<void>) => {
  const before = Object.keys(values).map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, values);
  try {
    await body();
  } finally {
    for (const [key, value] of before)
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  }
};

const get = (path: string, headers: Record<string, string> = {}, on = app): Promise<Response> =>
  on.handle(new Request(`http://localhost${path}`, { headers }));
const signIn = (path: string, headers: Record<string, string>): Promise<Response> =>
  app.handle(
    new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ email: 'a@example.test', username: 'a', password: randomUUID() }),
    }),
  );

describe('the address of the caller', () => {
  const routes = ['/v1/auth/password-login', '/v1/blog-admin/login'];
  const tries = async (path: string, headersOf: (i: number) => Record<string, string>) => {
    const statuses: number[] = [];
    for (let i = 0; i < 30; i += 1) statuses.push((await signIn(path, headersOf(i))).status);
    return statuses.filter((status) => status === 429).length;
  };

  for (const [n, path] of routes.entries()) {
    it(`${path}: the limit counts X-Real-IP, whatever else the caller sends`, () =>
      withEnv({ TRUST_PROXY_HEADERS: 'true' }, async () => {
        const refused = await tries(path, (i) => ({
          'x-real-ip': `198.51.100.${n}`,
          'x-forwarded-for': `203.0.113.${i}, 198.51.100.${n}`,
        }));
        expect(refused).toBeGreaterThan(0);
      }));

    it(`${path}: without X-Real-IP it counts the last X-Forwarded-For entry`, () =>
      withEnv({ TRUST_PROXY_HEADERS: 'true' }, async () => {
        const refused = await tries(path, (i) => ({
          'x-forwarded-for': `203.0.113.${i}, 198.51.100.${n + 10}`,
        }));
        expect(refused).toBeGreaterThan(0);
        // Another caller is not held back by it.
        const other = await signIn(path, { 'x-forwarded-for': `198.51.100.${n + 20}` });
        expect(other.status).not.toBe(429);
      }));

    it(`${path}: the devices of one IPv6 home are one caller`, () =>
      withEnv({ TRUST_PROXY_HEADERS: 'true' }, async () => {
        const refused = await tries(path, (i) => ({
          'x-real-ip': `2001:db8:${n}:7:${i.toString(16)}::${i + 1}`,
        }));
        expect(refused).toBeGreaterThan(0);
        const neighbour = await signIn(path, { 'x-real-ip': `2001:db8:${n}:8::1` });
        expect(neighbour.status).not.toBe(429);
      }));

    it(`${path}: with no trusted proxy, no header picks the count`, () =>
      withEnv({ TRUST_PROXY_HEADERS: 'false' }, async () => {
        const refused = await tries(path, (i) => ({
          'x-real-ip': `203.0.113.${i}`,
          'x-forwarded-for': `203.0.113.${i}`,
        }));
        expect(refused).toBeGreaterThan(0);
      }));
  }

  it('names the visitor, not the Cloudflare server that all visitors share', () =>
    withEnv({ TRUST_PROXY_HEADERS: 'true' }, async () => {
      const { clientIp } = await import('../lib/client-ip.js');
      const of = (headers: Record<string, string>) =>
        clientIp(new Request('http://localhost/', { headers }));
      for (const edge of ['172.68.10.20', '104.23.1.1', '2400:cb00:1055::7']) {
        const viaCloudflare = {
          'x-real-ip': edge,
          'x-forwarded-for': `203.0.113.9, 198.51.100.7, ${edge}`,
        };
        expect(of({ ...viaCloudflare, 'cf-connecting-ip': '198.51.100.7' })).toBe('198.51.100.7');
        expect(of(viaCloudflare)).toBe('198.51.100.7');
        expect(of({ 'x-forwarded-for': `198.51.100.8, ${edge}` })).toBe('198.51.100.8');
      }
      // A caller that goes round Cloudflare names itself in vain.
      expect(
        of({
          'x-real-ip': '198.51.100.66',
          'cf-connecting-ip': '203.0.113.1',
          'x-forwarded-for': '203.0.113.2, 172.68.10.20, 198.51.100.66',
        }),
      ).toBe('198.51.100.66');
      for (const odd of ['', 'not an address', '172.68.10.20.5']) {
        expect(of({ 'x-real-ip': odd })).toBe(odd || null);
      }
      expect(of({})).toBeNull();
    }));

  const written: Array<[string, string[], string]> = [
    [
      'one address, written in each way',
      [
        '2001:db8:0:7::1',
        '2001:DB8:0:7::1',
        '2001:0db8:0000:0007:0000:0000:0000:0001',
        '2001:db8::7:0:0:0:1',
        '2001:db8:0:7::0.0.0.1',
        '2001:db8:0:7::1%eth0',
      ],
      '2001:db8:0:7::/64',
    ],
    ['another device of that home', ['2001:db8:0:7:ffff:ffff:ffff:ffff'], '2001:db8:0:7::/64'],
    ['the next home', ['2001:db8:0:8::1'], '2001:db8:0:8::/64'],
    ['a network that ends in zeros', ['2001:db8::1', '2001:db8:0:0:1::'], '2001:db8:0:0::/64'],
    ['this machine', ['::1', '::'], '0:0:0:0::/64'],
    [
      'IPv4, also in IPv6 form',
      ['198.51.100.7', '::ffff:198.51.100.7', '::FFFF:c633:6407', '0:0:0:0:0:ffff:198.51.100.7'],
      '198.51.100.7',
    ],
    [
      'IPv4 bytes in a normal IPv6 address',
      ['2001:db8:0:9::ffff:198.51.100.7'],
      '2001:db8:0:9::/64',
    ],
  ];
  for (const [name, forms, counted] of written) {
    it(`counts ${name} as ${counted}`, async () => {
      const { callerName } = await import('../lib/client-ip.js');
      expect(forms.map(callerName)).toEqual(forms.map(() => counted));
    });
  }

  it('text that is no address is counted as it is written', async () => {
    const { callerName } = await import('../lib/client-ip.js');
    const odd = [
      '',
      'unknown',
      'a%b',
      '%',
      '1::2::3',
      '2001:db8',
      '12345::1',
      '198.51.100.7:80',
      '[::1]',
      '::ffff:999.1.1.1',
      ':'.repeat(5000),
    ];
    expect(odd.map(callerName)).toEqual(odd);
  });

  it('counts the IPv6 visitor that Cloudflare names, and an address list still reads one address', () =>
    withEnv({ TRUST_PROXY_HEADERS: 'true', METRICS_ALLOWLIST: '2001:db8:0:7::1' }, async () => {
      const { countedCaller } = await import('../lib/client-ip.js');
      const viaCloudflare = {
        'x-real-ip': '2400:cb00:1055::7',
        'cf-connecting-ip': '2001:db8:0:7::5',
      };
      const of = (headers: Record<string, string>) =>
        countedCaller(new Request('http://localhost/', { headers }));
      expect(of(viaCloudflare)).toBe('2001:db8:0:7::/64');
      expect(of({ 'x-real-ip': '2001:db8:0:9::5', 'cf-connecting-ip': '2001:db8:0:7::5' })).toBe(
        '2001:db8:0:9::/64',
      );
      expect(of({})).toBeNull();
      expect((await get('/metrics', { 'x-real-ip': '2001:db8:0:7::1' })).status).toBe(200);
      expect((await get('/metrics', { 'x-real-ip': '2001:db8:0:7::2' })).status).toBe(403);
    }));

  it('the metrics address list reads the same address', () =>
    withEnv({ TRUST_PROXY_HEADERS: 'true', METRICS_ALLOWLIST: '10.0.0.7' }, async () => {
      const statusFor = async (headers: Record<string, string>) =>
        (await get('/metrics', headers)).status;
      expect(await statusFor({ 'x-real-ip': '10.0.0.7' })).toBe(200);
      expect(await statusFor({ 'x-forwarded-for': '10.0.0.7, 198.51.100.1' })).toBe(403);
      expect(await statusFor({ 'x-real-ip': '198.51.100.1', 'x-forwarded-for': '10.0.0.7' })).toBe(
        403,
      );
    }));
});

describe('metric labels', () => {
  it('carry the pattern of the route, and no path of a caller', async () => {
    const id = '7b0f4d9e-5a43-4f0e-9f38-0d6b7f0c1a11';
    const { createRequestPipelineApp } = await import('../http-pipeline.js');
    const things = createRequestPipelineApp().use(
      new Elysia({ prefix: '/v1/things' }).get('/:id', () => 'a thing'),
    );
    await things.handle(new Request(`http://localhost/v1/things/${id}`));
    for (let i = 0; i < 20; i += 1) {
      await get(`/no-such-page-${i}`);
      await app.handle(
        new Request(`http://localhost/no-such-page-${i}`, {
          method: 'OPTIONS',
          headers: { origin: 'http://localhost:3100', 'access-control-request-method': 'GET' },
        }),
      );
    }
    await get('/health');
    const text = await (await get('/metrics')).text();
    expect(text).toContain('route="/health"');
    expect(text).toContain('route="/v1/things/:id"');
    expect(text).not.toContain(id);
    expect(text).not.toContain('no-such-page');
  });
});

describe('the API documentation page', () => {
  it('exists in development and not in production', async () => {
    expect((await get('/swagger/json')).status).toBe(200);
    await withEnv({ NODE_ENV: 'production' }, async () => {
      const production = createApp();
      expect((await get('/swagger', {}, production)).status).toBe(404);
      expect((await get('/swagger/json', {}, production)).status).toBe(404);
      expect((await get('/health', {}, production)).status).toBe(200);
    });
  });
});
