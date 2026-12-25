/**
 * #1832: the client posts /v1/billing/create-checkout-session. A second
 * /v1/billing prefix on the child plugin 404s that path.
 * #1831: an account that already has Legend (stored as pro) must not open
 * another Stripe Checkout. A free account still gets a session.
 * Stripe is stubbed. No live Stripe call.
 *
 * The body is the one use-account-billing sends: { priceId }.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL (see fixtures/real-db.ts).
 */
import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import postgres from 'postgres';

import {
  describeWithDb,
  grantLegendPlan,
  hasRealDb,
  importWithRealDb,
  realDbUrl,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

const PRICE_ID = 'price_test_legend';
const calls = { checkout: 0, customer: 0 };

class StripeMock {
  webhooks = {
    constructEventAsync: async () => ({ id: 'evt_unused', type: 'noop', data: { object: {} } }),
  };
  subscriptions = {
    retrieve: async () => ({ items: { data: [{ price: { id: PRICE_ID } }] } }),
    list: async () => ({ data: [] }),
  };
  customers = {
    retrieve: async (id: string) => ({ id }),
    create: async () => {
      calls.customer += 1;
      return { id: 'cus_new' };
    },
  };
  checkout = {
    sessions: {
      create: async () => {
        calls.checkout += 1;
        const created = Math.floor(Date.now() / 1000);
        return { id: 'cs_test', url: 'https://stripe.test/checkout', created };
      },
      list: async () => ({ data: [] }),
    },
  };
  charges = { retrieve: async () => ({}) };
  disputes = { retrieve: async () => ({}) };
  invoices = { retrieve: async () => ({}) };
  billingPortal = { sessions: { create: async () => ({ url: 'https://stripe.test/portal' }) } };
}

type Log = {
  info: () => void;
  warn: () => void;
  error: () => void;
  debug: () => void;
  child: () => Log;
};
const stub = (): Log => ({
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
  child: () => stub(),
});

let freeUserId = '';
let legendUserId = '';

mock.module('stripe', () => ({ default: StripeMock }));
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => {
    if (request.headers.get('authorization') !== 'Bearer test-token') {
      return { user: null, error: 'Unauthorized' };
    }
    const who = request.headers.get('x-test-user');
    const userId = who === 'legend' ? legendUserId : freeUserId;
    return {
      user: { userId, email: `${userId}@fixture.test`, plan: who === 'legend' ? 'pro' : 'free' },
      error: null,
    };
  },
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
  process.env.STRIPE_SECRET_KEY ??= 'sk_test_stub';
  process.env.STRIPE_WEBHOOK_SECRET ??= 'whsec_test_stub';
  process.env.STRIPE_PRICE_ID ??= PRICE_ID;
  process.env.APP_ORIGIN ??= 'http://localhost:5173';
}

let client: ReturnType<typeof postgres> | null = null;
const sql = (
  ...args: Parameters<ReturnType<typeof postgres>>
): ReturnType<ReturnType<typeof postgres>> => {
  client ??= postgres(realDbUrl, { max: 1, connect_timeout: 10, onnotice: () => {} });
  return client(...args);
};

const pipeline = await importWithRealDb(async () => {
  const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
  const { billingRoutes } = await import('../billing.js');
  return createRequestPipelineApp().use(billingRoutes);
});

if (!hasRealDb) {
  console.warn(
    '[billing-already-legend-checkout] SKIPPED: set TEST_DATABASE_URL to a scratch Postgres to run these.',
  );
}

function checkoutRequest(who: 'free' | 'legend'): Request {
  return new Request('http://localhost/v1/billing/create-checkout-session', {
    method: 'POST',
    headers: {
      authorization: 'Bearer test-token',
      'content-type': 'application/json',
      'x-test-user': who,
    },
    body: JSON.stringify({ priceId: PRICE_ID }),
  });
}

describeWithDb('checkout at the client path (#1832, #1831)', () => {
  beforeAll(async () => {
    freeUserId = testId('checkout-free');
    legendUserId = testId('checkout-legend');
    await sql`INSERT INTO users (id, email, plan) VALUES (${freeUserId}, ${`${freeUserId}@fixture.test`}, 'free')`;
    await grantLegendPlan(legendUserId);
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    await sql`DELETE FROM users WHERE id IN (${freeUserId}, ${legendUserId})`.catch(() => {});
    await client?.end({ timeout: 5 });
    client = null;
  });

  test('a request with no token is 401 and Stripe is not called', async () => {
    const res = await pipeline.handle(
      new Request('http://localhost/v1/billing/create-checkout-session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ priceId: PRICE_ID }),
      }),
    );
    expect(res.status).toBe(401);
    expect(calls.checkout).toBe(0);
    expect(calls.customer).toBe(0);
  });

  test('a Legend account gets 409 and Stripe is not called', async () => {
    const res = await pipeline.handle(checkoutRequest('legend'));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'You are already on Legend',
      code: 'ALREADY_LEGEND',
    });
    expect(calls.checkout).toBe(0);
    expect(calls.customer).toBe(0);
  });

  test('a free account still gets a checkout session', async () => {
    const res = await pipeline.handle(checkoutRequest('free'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 'cs_test', url: 'https://stripe.test/checkout' });
    expect(calls.checkout).toBe(1);
    expect(calls.customer).toBe(1);
  });
});
