/**
 * #2312: the paying path before the first stranger pays. Real routes, a real
 * database, and events signed and checked by the real Stripe library. The Stripe
 * network calls are a small in-memory account (`stripeAccount`). No live call.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL (see fixtures/real-db.ts).
 */
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import postgres from 'postgres';
import RealStripe from 'stripe';

import {
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDbUrl,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

const PRICE_ID = 'price_test_legend';
const WEBHOOK_SECRET = 'whsec_mocked';

type Sub = {
  id: string;
  customer: string;
  status: string;
  items: { data: { price: { id: string } }[] };
  cancel_at?: number | null;
  latest_invoice?: { payment_intent: { status: string } | null } | null;
};
type Session = { id: string; url: string; created: number; customer: string; status: string };

/** What Stripe holds right now. Tests change it; the routes read it through the stub. */
const stripeAccount = {
  customers: [] as Record<string, unknown>[],
  sessions: [] as Session[],
  subscriptions: new Map<string, Sub>(),
  invoices: new Map<string, { id: string; customer: string; subscription: string | null }>(),
  down: false,
  /** Runs inside every subscription read, before the answer. */
  onSubscriptionRead: async (): Promise<void> => {},
};
const answer = async <T>(value: T): Promise<T> => {
  if (stripeAccount.down) throw new Error('Stripe is not reachable');
  return value;
};

const realStripe = new RealStripe('stripe-key-mocked', { apiVersion: '2024-06-20' });
class StripeMock {
  webhooks = realStripe.webhooks;
  customers = {
    create: async (params: Record<string, unknown>) => {
      await Bun.sleep(20);
      stripeAccount.customers.push(params);
      return answer({ id: `cus_${testId('new')}` });
    },
  };
  checkout = {
    sessions: {
      list: async (params: { customer: string; status: string }) =>
        answer({
          data: stripeAccount.sessions.filter(
            (s) => s.customer === params.customer && s.status === params.status,
          ),
        }),
      create: async (params: { customer: string }) => {
        const id = `cs_${testId('session')}`;
        const session: Session = {
          id,
          url: `https://stripe.test/${id}`,
          created: Math.floor(Date.now() / 1000),
          customer: params.customer,
          status: 'open',
        };
        stripeAccount.sessions.push(session);
        return answer(session);
      },
    },
  };
  subscriptions = {
    retrieve: async (id: string) => {
      const found = structuredClone(stripeAccount.subscriptions.get(id));
      await stripeAccount.onSubscriptionRead();
      if (!found) throw new Error(`No such subscription: ${id}`);
      return answer(found);
    },
    // Like Stripe with no status filter: everything that is not canceled.
    list: async (params: { customer: string }) =>
      answer({
        data: [...stripeAccount.subscriptions.values()].filter(
          (s) => s.customer === params.customer && s.status !== 'canceled',
        ),
      }),
  };
  invoices = { retrieve: async (id: string) => answer(stripeAccount.invoices.get(id)) };
  billingPortal = {
    sessions: { create: async () => answer({ url: 'https://stripe.test/portal' }) },
  };
}

type LogEntry = { level: string; msg?: string; alert?: boolean };
const logs: LogEntry[] = [];
type Log = Record<'info' | 'warn' | 'error' | 'debug', (entry: unknown) => void> & {
  child: () => Log;
};
const log = (): Log => {
  const write = (level: string) => (entry: unknown) => {
    logs.push({ level, ...(typeof entry === 'object' ? (entry as object) : {}) });
  };
  return {
    info: write('info'),
    warn: write('warn'),
    error: write('error'),
    debug: () => {},
    child: () => log(),
  };
};
const alarms = (): (string | undefined)[] =>
  logs.filter((entry) => entry.level === 'error' && entry.alert).map((entry) => entry.msg);

mock.module('stripe', () => ({ default: StripeMock }));
mock.module('../../../lib/auth.js', () => ({
  // WorkOS access tokens carry no email claim, so the token user has none.
  authenticateRequest: async (request: Request) => {
    const userId = request.headers.get('x-test-user');
    return userId
      ? { user: { userId, email: undefined, plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' };
  },
}));
mock.module('../../../lib/logger.js', () => ({
  logger: log(),
  combatLogger: log(),
  spellLogger: log(),
  progressionLogger: log(),
  errorLogSerializers: {},
  default: log(),
}));

if (hasRealDb) {
  process.env.DATABASE_URL ??= realDbUrl;
  process.env.CORS_ORIGIN ??= 'http://localhost:5173';
  process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';
  process.env.PORT ??= '8888';
  process.env.STRIPE_SECRET_KEY ??= 'stripe-key-mocked';
  process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.STRIPE_PRICE_ID = PRICE_ID;
  process.env.APP_ORIGIN ??= 'http://localhost:5173';
}

const sql = postgres(realDbUrl || 'postgres://unused', { max: 2, onnotice: () => {} });
const pipeline = await importWithRealDb(async () => {
  const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
  const { billingRoutes } = await import('../billing.js');
  return createRequestPipelineApp().use(billingRoutes);
});

const userIds: string[] = [];
const eventIds: string[] = [];

type Stored = { plan?: string; cus?: string | null; sub?: string | null; status?: string | null };
async function addUser(stored: Stored = {}): Promise<{ id: string; cus: string }> {
  const id = testId('payer');
  userIds.push(id);
  const cus = stored.cus === undefined ? `cus_${id}` : stored.cus;
  await sql`
    INSERT INTO users (id, email, plan, stripe_customer_id, stripe_subscription_id, subscription_status)
    VALUES (${id}, ${`${id}@fixture.test`}, ${stored.plan ?? 'free'}, ${cus}, ${stored.sub ?? null},
      ${stored.status ?? null})
  `;
  return { id, cus: cus ?? '' };
}
async function row(id: string): Promise<Stored> {
  const rows = await sql<Stored[]>`
    SELECT plan, stripe_customer_id AS cus, stripe_subscription_id AS sub, subscription_status AS status
    FROM users WHERE id = ${id}
  `;
  return { ...rows[0] };
}

/** Puts a subscription in the Stripe account and returns the object an event would carry. */
function subscribe(customer: string, status: string, extra: Partial<Sub> = {}): Sub {
  const sub: Sub = {
    id: `sub_${testId('s')}`,
    customer,
    status,
    items: { data: [{ price: { id: PRICE_ID } }] },
    ...extra,
  };
  stripeAccount.subscriptions.set(sub.id, sub);
  return structuredClone(sub);
}
const paidSession = (userId: string, sub: Sub): object => ({
  id: `cs_${testId('paid')}`,
  metadata: { userId },
  customer: sub.customer,
  subscription: sub.id,
  payment_status: 'paid',
});

type Reply = { status: number; body: Record<string, unknown> };
async function send(request: Request): Promise<Reply> {
  const response = await pipeline.handle(request);
  return { status: response.status, body: await response.json() };
}
/** Delivers one event with a signature the real Stripe library made. */
async function deliver(type: string, object: object, id = `evt_${testId('e')}`): Promise<Reply> {
  eventIds.push(id);
  const payload = JSON.stringify({ id, object: 'event', type, data: { object } });
  const signature = await realStripe.webhooks.generateTestHeaderStringAsync({
    payload,
    secret: WEBHOOK_SECRET,
  });
  return send(
    new Request('http://localhost/v1/billing/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': signature },
      body: payload,
    }),
  );
}
const asUser = (userId: string, path: string, body?: object): Promise<Reply> =>
  send(
    new Request(`http://localhost/v1/billing/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-test-user': userId, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  );
const upgrade = (userId: string): Promise<Reply> =>
  asUser(userId, 'create-checkout-session', { priceId: PRICE_ID });

describeWithDb('billing before the first stranger pays (#2312)', () => {
  beforeEach(() => {
    logs.length = 0;
    stripeAccount.customers.length = 0;
    stripeAccount.sessions.length = 0;
    stripeAccount.down = false;
    stripeAccount.onSubscriptionRead = async () => {};
  });

  afterAll(async () => {
    await sql`DELETE FROM users WHERE id = ANY(${userIds})`;
    await sql`DELETE FROM processed_stripe_events WHERE event_id = ANY(${eventIds})`;
    await sql.end({ timeout: 5 });
  });

  test('item 1: the new Stripe customer gets the email of the users row', async () => {
    const { id } = await addUser({ cus: null });

    expect((await upgrade(id)).status).toBe(200);

    expect(stripeAccount.customers).toEqual([
      { email: `${id}@fixture.test`, metadata: { userId: id } },
    ]);
  });

  test('item 1: with no email on the row the field is left out, never sent empty', async () => {
    const { id } = await addUser({ cus: null });
    await sql`UPDATE users SET email = '' WHERE id = ${id}`;

    expect((await upgrade(id)).status).toBe(200);

    expect(stripeAccount.customers).toEqual([{ metadata: { userId: id } }]);
  });

  test('item 6: an account with no users row cannot start a Checkout', async () => {
    const reply = await upgrade(testId('ghost'));

    expect(reply.status).toBe(409);
    expect(reply.body.code).toBe('ACCOUNT_NOT_READY');
    expect(stripeAccount.customers).toEqual([]);
    expect(stripeAccount.sessions).toEqual([]);
  });

  test('item 6: a payment with no users row raises the alarm, and the retry gives Legend', async () => {
    const id = testId('ghost');
    const sub = subscribe(`cus_${id}`, 'active');
    const session = paidSession(id, sub);
    const eventId = `evt_${testId('ghost')}`;

    expect((await deliver('checkout.session.completed', session, eventId)).status).toBe(500);
    expect(alarms()).toEqual(['STRIPE_PAID_CUSTOMER_UNRESOLVED']);
    expect(logs.some((entry) => entry.msg === 'SUBSCRIPTION_ACTIVATED')).toBe(false);

    userIds.push(id);
    await sql`INSERT INTO users (id, email, plan) VALUES (${id}, ${`${id}@fixture.test`}, 'free')`;
    expect((await deliver('checkout.session.completed', session, eventId)).status).toBe(200);
    expect(await row(id)).toEqual({
      plan: 'pro',
      cus: sub.customer,
      sub: sub.id,
      status: 'active',
    });
  });

  test('item 7: the event is marked done only when its write is done', async () => {
    const { id, cus } = await addUser();
    const sub = subscribe(cus, 'active');
    const eventId = `evt_${testId('claim')}`;
    const claims = (): Promise<unknown[]> =>
      sql`SELECT event_id FROM processed_stripe_events WHERE event_id = ${eventId}`.then(
        Array.from,
      );
    // What a process that dies here would leave behind, as every other connection sees it.
    let leftBehind: unknown[] | undefined;
    stripeAccount.onSubscriptionRead = async () => {
      leftBehind = await claims();
    };

    expect(
      (await deliver('checkout.session.completed', paidSession(id, sub), eventId)).status,
    ).toBe(200);

    expect(leftBehind).toEqual([]);
    expect(await claims()).toHaveLength(1);
    expect((await row(id)).plan).toBe('pro');
  });

  test('item 7: two deliveries at once write once', async () => {
    const { id, cus } = await addUser();
    const session = paidSession(id, subscribe(cus, 'active'));
    const eventId = `evt_${testId('twice')}`;
    let reads = 0;
    stripeAccount.onSubscriptionRead = async () => {
      reads += 1;
      await Bun.sleep(50);
    };

    const replies = await Promise.all([
      deliver('checkout.session.completed', session, eventId),
      deliver('checkout.session.completed', session, eventId),
    ]);

    expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
    expect(replies.filter((reply) => reply.body.duplicate)).toHaveLength(1);
    expect(reads).toBe(1);
    expect((await row(id)).plan).toBe('pro');
  });

  test('item 7: two deliveries at once, the first fails: the second does the work', async () => {
    const { id, cus } = await addUser();
    const session = paidSession(id, subscribe(cus, 'active'));
    const eventId = `evt_${testId('fails')}`;
    let reads = 0;
    stripeAccount.onSubscriptionRead = async () => {
      reads += 1;
      await Bun.sleep(50);
      if (reads === 1) throw new Error('Stripe is not reachable');
    };

    const replies = await Promise.all([
      deliver('checkout.session.completed', session, eventId),
      deliver('checkout.session.completed', session, eventId),
    ]);

    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 500]);
    expect((await row(id)).plan).toBe('pro');
  });
});
