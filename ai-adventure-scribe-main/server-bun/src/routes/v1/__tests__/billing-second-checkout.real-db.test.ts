/**
 * #1836: reuse an open Checkout from the last 30 minutes, and refuse a second
 * one while a subscription is still on the books. Stripe is stubbed. Body: { priceId }.
 */
import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test';
import postgres from 'postgres';

import {
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDbUrl,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

const PRICE_ID = 'price_test_legend';
const REUSE_SECONDS = 30 * 60;

type OpenSession = {
  id: string;
  url: string;
  created: number;
  customer: string;
  status: string;
};

const pastDueSubscription = {
  id: 'sub_past_due',
  status: 'past_due',
  items: { data: [{ price: { id: PRICE_ID } }] },
};

const calls = { checkout: 0, customer: 0, list: 0 };
const openSessions: OpenSession[] = [];

class StripeMock {
  customers = {
    retrieve: async (id: string) => ({ id }),
    create: async () => {
      calls.customer += 1;
      return { id: 'cus_new' };
    },
  };
  subscriptions = {
    list: async (params: { customer: string }) => ({
      data: params.customer === `cus_${ids['past-due']}` ? [pastDueSubscription] : [],
    }),
  };
  checkout = {
    sessions: {
      // Ignores Stripe's status filter on purpose, so a complete session in the
      // list proves the route checks session.status itself.
      list: async (params: { customer?: string }) => {
        calls.list += 1;
        return { data: openSessions.filter((session) => session.customer === params.customer) };
      },
      expire: async (id: string) => {
        const session = openSessions.find((one) => one.id === id);
        if (session) session.status = 'expired';
      },
      create: async (params: { customer: string }) => {
        calls.checkout += 1;
        const session: OpenSession = {
          id: `cs_${calls.checkout}`,
          url: `https://stripe.test/cs_${calls.checkout}`,
          created: Math.floor(Date.now() / 1000),
          customer: params.customer,
          status: 'open',
        };
        openSessions.push(session);
        return session;
      },
    },
  };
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

const ids: Record<string, string> = {};

mock.module('stripe', () => ({ default: StripeMock }));
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => {
    if (request.headers.get('authorization') !== 'Bearer test-token') {
      return { user: null, error: 'Unauthorized' };
    }
    const who = request.headers.get('x-test-user') || '';
    const userId = ids[who];
    if (!userId) return { user: null, error: 'Unauthorized' };
    return { user: { userId, email: `${userId}@fixture.test`, plan: 'free' }, error: null };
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
    '[billing-second-checkout] SKIPPED: set TEST_DATABASE_URL to a scratch Postgres to run these.',
  );
}

function checkoutRequest(who: string): Request {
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

async function insertUser(
  who: string,
  status: string | null,
  subscriptionId: string | null,
): Promise<void> {
  const userId = testId(`checkout-${who}`);
  ids[who] = userId;
  const customerId = `cus_${userId}`;
  await sql`
    INSERT INTO users (id, email, plan, stripe_customer_id, stripe_subscription_id, subscription_status)
    VALUES (${userId}, ${`${userId}@fixture.test`}, 'free', ${customerId}, ${subscriptionId}, ${status})
  `;
}

describeWithDb('a second Checkout is refused or reused (#1836)', () => {
  beforeAll(async () => {
    await insertUser('past-due', 'past_due', 'sub_past_due');
    await insertUser('canceled', 'canceled', 'sub_canceled');
    await insertUser('refunded', 'refunded', 'sub_refunded');
    await insertUser('pending', null, null);
    await insertUser('stale', null, null);
    await insertUser('done', null, null);
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    await sql`
      DELETE FROM users WHERE id IN (
        ${ids['past-due']}, ${ids.canceled}, ${ids.refunded}, ${ids.pending}, ${ids.stale},
        ${ids.done}
      )
    `.catch(() => {});
    await client?.end({ timeout: 5 });
    client = null;
  });

  beforeEach(() => {
    calls.checkout = calls.customer = calls.list = 0;
    openSessions.splice(0, openSessions.length);
  });

  test('a past_due subscription gets 409 and no Checkout is asked for', async () => {
    const res = await pipeline.handle(checkoutRequest('past-due'));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'Your last payment did not go through. Update it in the billing portal.',
      code: 'PAYMENT_PAST_DUE',
    });
    expect(calls.checkout).toBe(0);
    // The open pages are read before the subscriptions are.
    expect(calls.list).toBe(1);
    expect(calls.customer).toBe(0);
  });

  test('a canceled subscription can start Checkout', async () => {
    const res = await pipeline.handle(checkoutRequest('canceled'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 'cs_1', url: 'https://stripe.test/cs_1' });
    expect(calls.checkout).toBe(1);
    // Before the new page, and again after it.
    expect(calls.list).toBe(2);
  });

  test('a refunded subscription can start Checkout', async () => {
    const res = await pipeline.handle(checkoutRequest('refunded'));
    expect(res.status).toBe(200);
    expect(calls.checkout).toBe(1);
  });

  test('a second click within 30 minutes reuses the open Checkout', async () => {
    const first = await pipeline.handle(checkoutRequest('pending'));
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ id: 'cs_1', url: 'https://stripe.test/cs_1' });

    const second = await pipeline.handle(checkoutRequest('pending'));
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ id: 'cs_1', url: 'https://stripe.test/cs_1' });
    expect(calls.checkout).toBe(1);
    expect(calls.list).toBe(3);
    expect(calls.customer).toBe(0);
  });

  test('an open Checkout older than 30 minutes starts a new one', async () => {
    openSessions.push({
      id: 'cs_old',
      url: 'https://stripe.test/cs_old',
      created: Math.floor(Date.now() / 1000) - REUSE_SECONDS - 60,
      customer: `cus_${ids.stale}`,
      status: 'open',
    });

    const res = await pipeline.handle(checkoutRequest('stale'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 'cs_1', url: 'https://stripe.test/cs_1' });
    expect(calls.checkout).toBe(1);
  });

  test('a completed Checkout is not reused', async () => {
    openSessions.push({
      id: 'cs_done',
      url: 'https://stripe.test/cs_done',
      created: Math.floor(Date.now() / 1000),
      customer: `cus_${ids.done}`,
      status: 'complete',
    });

    const res = await pipeline.handle(checkoutRequest('done'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 'cs_1', url: 'https://stripe.test/cs_1' });
    expect(calls.checkout).toBe(1);
  });
});
