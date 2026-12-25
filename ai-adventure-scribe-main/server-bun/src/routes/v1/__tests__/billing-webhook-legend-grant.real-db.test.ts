/**
 * #1103: checkout.session.completed grants Legend (stored as pro) through
 * the real billing route and a real users row. The same Stripe event id a second
 * time is a no-op: one processed_stripe_events row, one plan write.
 *
 * Stripe is stubbed. No live Stripe call.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL (see fixtures/real-db.ts).
 */
import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import postgres from 'postgres';

import {
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDbUrl,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

const PRICE_ID = 'price_test_legend';
const calls = { retrieve: 0 };

class StripeMock {
  webhooks = {
    constructEventAsync: async () => checkoutEvent,
  };
  subscriptions = {
    list: async () => ({ data: [] }),
    retrieve: async (id: string) => {
      calls.retrieve += 1;
      return {
        id,
        status: 'active',
        items: { data: [{ price: { id: PRICE_ID } }] },
      };
    },
  };
  customers = { create: async () => ({ id: 'cus_unused' }) };
  checkout = {
    sessions: { create: async () => ({ id: 'cs_unused', url: 'https://stripe.test/c' }) },
  };
  charges = { retrieve: async () => ({}) };
  disputes = { retrieve: async () => ({}) };
  invoices = { retrieve: async () => ({}) };
  billingPortal = { sessions: { create: async () => ({ url: 'https://stripe.test/p' }) } };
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

mock.module('stripe', () => ({ default: StripeMock }));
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
}

const userId = testId('legend-grant');
const eventId = testId('evt-legend');
const checkoutEvent = {
  id: eventId,
  type: 'checkout.session.completed',
  data: {
    object: {
      id: 'cs_legend_1',
      metadata: { userId },
      customer: 'cus_legend_1',
      subscription: 'sub_legend_1',
      customer_details: { email: `${userId}@fixture.test` },
      amount_total: 1500,
      currency: 'usd',
    },
  },
};

let client: ReturnType<typeof postgres> | null = null;
const sql = <T extends readonly (object | undefined)[] = readonly (object | undefined)[]>(
  ...args: Parameters<ReturnType<typeof postgres>>
): Promise<T> => {
  client ??= postgres(realDbUrl, { max: 1, connect_timeout: 10, onnotice: () => {} });
  return client(...args) as unknown as Promise<T>;
};

const pipeline = await importWithRealDb(async () => {
  const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
  const { billingRoutes } = await import('../billing.js');
  return createRequestPipelineApp().use(billingRoutes);
});

if (!hasRealDb) {
  console.warn(
    '[billing-webhook-legend-grant] SKIPPED: set TEST_DATABASE_URL to a scratch Postgres to run these.',
  );
}

function webhookRequest(): Request {
  return new Request('http://localhost/v1/billing/webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'stripe-signature': 't=1,v1=stub',
    },
    body: JSON.stringify({ id: eventId }),
  });
}

describeWithDb('webhook grants Legend once (#1103)', () => {
  beforeAll(async () => {
    await sql`DELETE FROM processed_stripe_events WHERE event_id = ${eventId}`;
    await sql`DELETE FROM users WHERE id = ${userId}`;
    await sql`INSERT INTO users (id, email, plan) VALUES (${userId}, ${`${userId}@fixture.test`}, 'free')`;
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    await sql`DELETE FROM processed_stripe_events WHERE event_id = ${eventId}`.catch(() => {});
    await sql`DELETE FROM users WHERE id = ${userId}`.catch(() => {});
    await client?.end({ timeout: 5 });
    client = null;
  });

  test('the same checkout.session.completed event grants pro once', async () => {
    type PlanRow = { plan: string; updated_at: Date | string };
    const first = await pipeline.handle(webhookRequest());
    const afterFirst = await sql<
      PlanRow[]
    >`SELECT plan, updated_at FROM users WHERE id = ${userId}`;
    const second = await pipeline.handle(webhookRequest());
    const afterSecond = await sql<
      PlanRow[]
    >`SELECT plan, updated_at FROM users WHERE id = ${userId}`;
    const events =
      await sql`SELECT event_id FROM processed_stripe_events WHERE event_id = ${eventId}`;

    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ received: true });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ received: true, duplicate: true });
    const stamp = (value: Date | string | undefined): string =>
      value instanceof Date ? value.toISOString() : String(value);
    expect(afterFirst[0]?.plan).toBe('pro');
    expect(afterSecond[0]?.plan).toBe('pro');
    // Date#toString drops milliseconds, so two writes in one second would look equal.
    expect(stamp(afterSecond[0]?.updated_at)).toBe(stamp(afterFirst[0]?.updated_at));
    expect(events).toHaveLength(1);
    expect(calls.retrieve).toBe(1);
  });
});
