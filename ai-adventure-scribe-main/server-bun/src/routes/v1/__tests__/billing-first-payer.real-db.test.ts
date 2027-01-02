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
  current_period_start?: number;
  cancel_at?: number | null;
  ended_at?: number | null;
  latest_invoice?: { payment_intent: { status: string } | null } | null;
};
type Session = {
  id: string;
  url: string;
  created: number;
  customer: string;
  status: string;
  expiresAt?: number;
};

/** What Stripe holds right now. Tests change it; the routes read it through the stub. */
const stripeAccount = {
  customers: [] as Record<string, unknown>[],
  sessions: [] as Session[],
  subscriptions: new Map<string, Sub>(),
  invoices: new Map<string, { id: string; customer: string; subscription: string | null }>(),
  missing: new Set<string>(),
  keys: new Map<string, string>(),
  charges: new Map<string, object>(),
  disputes: new Map<string, object>(),
  down: false,
  /** Runs inside every subscription read, before the answer. */
  onSubscriptionRead: async (): Promise<void> => {},
  /** Runs before a Checkout page is made. */
  onPageMade: async (): Promise<void> => {},
  /** Runs after a dispute was read, before the answer. */
  onDisputeRead: async (): Promise<void> => {},
  /** Runs after the subscriptions were listed, before the answer. */
  onList: async (): Promise<void> => {},
};
const answer = async <T>(value: T): Promise<T> => {
  if (stripeAccount.down) throw new Error('Stripe is not reachable');
  return value;
};

const realStripe = new RealStripe('stripe-key-mocked', { apiVersion: '2024-06-20' });
class StripeMock {
  webhooks = realStripe.webhooks;
  customers = {
    retrieve: async (id: string) => {
      if (!stripeAccount.missing.has(id)) return answer({ id });
      throw Object.assign(new Error(`No such customer: ${id}`), { code: 'resource_missing' });
    },
    // Like Stripe: a used idempotency key gets the first reply again.
    create: async (params: Record<string, unknown>, options: { idempotencyKey: string }) => {
      const id = stripeAccount.keys.get(options.idempotencyKey) ?? `cus_${testId('new')}`;
      if (!stripeAccount.keys.has(options.idempotencyKey)) stripeAccount.customers.push(params);
      stripeAccount.keys.set(options.idempotencyKey, id);
      await Bun.sleep(20);
      return answer({ id });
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
      retrieve: async (id: string) => answer(stripeAccount.sessions.find((s) => s.id === id)),
      // Like Stripe: only an open page can be closed.
      expire: async (id: string) => {
        const session = stripeAccount.sessions.find((s) => s.id === id);
        if (session?.status !== 'open') throw new Error('The page is not open');
        session.status = 'expired';
        return answer(session);
      },
      create: async (params: { customer: string; expires_at?: number }) => {
        await stripeAccount.onPageMade();
        const id = `cs_${testId('session')}`;
        const session: Session = {
          id,
          url: `https://stripe.test/${id}`,
          created: Math.floor(Date.now() / 1000),
          customer: params.customer,
          status: 'open',
          expiresAt: params.expires_at,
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
    cancel: async (id: string) => {
      const sub = stripeAccount.subscriptions.get(id);
      if (sub) sub.status = 'canceled';
      return answer(sub);
    },
    // Like Stripe with no status filter: everything that is not canceled.
    list: async (params: { customer: string; status?: string }) => {
      const data = [...stripeAccount.subscriptions.values()]
        .filter((s) => s.customer === params.customer)
        .filter((s) => (s.status === 'canceled') === (params.status === 'canceled'))
        .map((s) => structuredClone(s));
      await stripeAccount.onList();
      return answer({ data });
    },
  };
  invoices = { retrieve: async (id: string) => answer(stripeAccount.invoices.get(id)) };
  charges = { retrieve: async (id: string) => answer(stripeAccount.charges.get(id)) };
  disputes = {
    retrieve: async (id: string) => {
      const found = structuredClone(stripeAccount.disputes.get(id));
      await stripeAccount.onDisputeRead();
      return answer(found);
    },
  };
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
  process.env.PGPOOL_MAX = '3';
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
    current_period_start: Math.floor(Date.now() / 1000),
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
/** A charge for the first period of the subscription, as charge.* events name it. */
function chargeOf(sub: Sub, refunded: boolean): { id: string } {
  const invoice = { id: `in_${testId('i')}`, customer: sub.customer, subscription: sub.id };
  stripeAccount.invoices.set(invoice.id, invoice);
  const charge = { id: `ch_${testId('c')}`, customer: sub.customer, invoice: invoice.id, refunded };
  stripeAccount.charges.set(charge.id, charge);
  return charge;
}
function failedInvoice(sub: Sub): object {
  const invoice = { id: `in_${testId('i')}`, customer: sub.customer, subscription: sub.id };
  stripeAccount.invoices.set(invoice.id, invoice);
  return invoice;
}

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
    stripeAccount.onPageMade = async () => {};
    stripeAccount.onDisputeRead = async () => {};
    stripeAccount.onList = async () => {};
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
    stripeAccount.onSubscriptionRead = () => Bun.sleep(50);

    const replies = await Promise.all([
      deliver('checkout.session.completed', session, eventId),
      deliver('checkout.session.completed', session, eventId),
    ]);

    expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
    expect(replies.filter((reply) => reply.body.duplicate)).toHaveLength(1);
    expect((await row(id)).plan).toBe('pro');
  });

  test('item 7: two deliveries at once, the first fails: the second does the work', async () => {
    const { id, cus } = await addUser();
    const session = paidSession(id, subscribe(cus, 'active'));
    const eventId = `evt_${testId('fails')}`;
    let reads = 0;
    stripeAccount.onSubscriptionRead = async () => {
      reads += 1;
      const isFirst = reads === 1;
      await Bun.sleep(isFirst ? 20 : 50);
      if (isFirst) throw new Error('Stripe is not reachable');
    };

    const replies = await Promise.all([
      deliver('checkout.session.completed', session, eventId),
      deliver('checkout.session.completed', session, eventId),
    ]);

    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 500]);
    expect((await row(id)).plan).toBe('pro');
  });

  test('item 6: a renewal for a customer with no users row raises the alarm too', async () => {
    const paid = subscribe(`cus_${testId('nobody')}`, 'active');
    const other = subscribe(`cus_${testId('nobody')}`, 'active', {
      items: { data: [{ price: { id: 'price_of_another_product' } }] },
    });

    expect((await deliver('customer.subscription.updated', paid)).status).toBe(500);
    expect(alarms()).toEqual(['STRIPE_PAID_CUSTOMER_UNRESOLVED']);
    expect((await deliver('customer.subscription.updated', other)).status).toBe(200);
    expect(alarms()).toHaveLength(1);
  });

  test('item 8: an old "incomplete" that arrives after the payment does not remove Legend', async () => {
    const { id, cus } = await addUser();
    const old = subscribe(cus, 'incomplete');
    const sub = subscribe(cus, 'active', { id: old.id });
    await deliver('checkout.session.completed', paidSession(id, sub));

    await deliver('customer.subscription.updated', old);

    expect(await row(id)).toEqual({ plan: 'pro', cus, sub: sub.id, status: 'active' });
  });

  test('item 8: an old "active" that arrives after the card failed keeps past_due status (#2312)', async () => {
    const old = subscribe('', 'active');
    const { id, cus } = await addUser({ plan: 'pro', sub: old.id, status: 'past_due' });
    subscribe(cus, 'past_due', { id: old.id });

    await deliver('customer.subscription.updated', { ...old, customer: cus });

    expect(await row(id)).toEqual({ plan: 'pro', cus, sub: old.id, status: 'past_due' });
  });

  test('item 8: a payment_failed that arrives after the payment leaves "active"', async () => {
    const { id, cus } = await addUser();
    const sub = subscribe(cus, 'active');
    await deliver('checkout.session.completed', paidSession(id, sub));

    await deliver('invoice.payment_failed', failedInvoice(sub));

    expect(await row(id)).toEqual({ plan: 'pro', cus, sub: sub.id, status: 'active' });
  });

  test('item 8: a failed renewal keeps Legend while Stripe retries, and loses it when Stripe gives up (#2312)', async () => {
    // Path A: Stripe retries (past_due -> keeps Legend), then recovers (active).
    const { id, cus } = await addUser();
    const sub = subscribe(cus, 'active');
    await deliver('checkout.session.completed', paidSession(id, sub));

    const failed = subscribe(cus, 'past_due', { id: sub.id });
    await deliver('invoice.payment_failed', failedInvoice(failed));
    await deliver('customer.subscription.updated', failed);
    expect(await row(id)).toEqual({ plan: 'pro', cus, sub: sub.id, status: 'past_due' });

    await deliver('customer.subscription.updated', subscribe(cus, 'active', { id: sub.id }));
    expect(await row(id)).toEqual({ plan: 'pro', cus, sub: sub.id, status: 'active' });

    // Path B: Stripe gives up via status "unpaid" -> loses Legend.
    const unpaid = subscribe(cus, 'unpaid', { id: sub.id });
    await deliver('customer.subscription.updated', unpaid);
    expect(await row(id)).toEqual({ plan: 'free', cus, sub: sub.id, status: 'unpaid' });

    // Path C: Stripe gives up by canceling the subscription (customer.subscription.deleted) -> loses Legend.
    const second = await addUser();
    const sub2 = subscribe(second.cus, 'active');
    await deliver('checkout.session.completed', paidSession(second.id, sub2));
    const failed2 = subscribe(second.cus, 'past_due', { id: sub2.id });
    await deliver('invoice.payment_failed', failedInvoice(failed2));
    expect(await row(second.id)).toEqual({
      plan: 'pro',
      cus: second.cus,
      sub: sub2.id,
      status: 'past_due',
    });
    const canceled2 = subscribe(second.cus, 'canceled', { id: sub2.id });
    await deliver('customer.subscription.deleted', canceled2);
    expect(await row(second.id)).toEqual({
      plan: 'free',
      cus: second.cus,
      sub: null,
      status: 'canceled',
    });
  });

  test('item 8: a past_due subscription keeps Legend at day 20 and reads as free at day 22 (#2312)', async () => {
    const { resolveUserPlanStrict } = await import('../../../lib/user-plan.js');
    const DAY_SEC = 24 * 60 * 60;
    const nowSec = Math.floor(Date.now() / 1000);

    // Day 20 from current_period_start -> still within 21-day grace (keeps Legend).
    const day20User = await addUser();
    const day20Sub = subscribe(day20User.cus, 'past_due', {
      current_period_start: nowSec - 20 * DAY_SEC,
    });
    await deliver('customer.subscription.updated', day20Sub);
    expect(await row(day20User.id)).toEqual({
      plan: 'pro',
      cus: day20User.cus,
      sub: day20Sub.id,
      status: 'past_due',
    });
    expect(await resolveUserPlanStrict(day20User.id)).toBe('pro');
    const day20Res = await pipeline!.handle(
      new Request('http://localhost/v1/billing/subscription', {
        headers: { 'x-test-user': day20User.id },
      }),
    );
    expect(day20Res.status).toBe(200);
    expect(await day20Res.json()).toMatchObject({
      plan: 'pro',
      status: 'past_due',
      subscriptionId: day20Sub.id,
    });

    // Day 22 with NO further webhook (Stripe left subscription past_due after retries ended):
    // server clock still drops effective plan to free while status remains past_due.
    const day22Start = new Date((nowSec - 22 * DAY_SEC) * 1000);
    await sql`
      UPDATE users SET subscription_period_start = ${day22Start} WHERE id = ${day20User.id}
    `;
    expect(await resolveUserPlanStrict(day20User.id)).toBe('free');
    const day22NoWebhookRes = await pipeline!.handle(
      new Request('http://localhost/v1/billing/subscription', {
        headers: { 'x-test-user': day20User.id },
      }),
    );
    expect(day22NoWebhookRes.status).toBe(200);
    expect(await day22NoWebhookRes.json()).toMatchObject({
      plan: 'free',
      status: 'past_due',
      subscriptionId: day20Sub.id,
    });

    // Day 22 when a webhook arrives -> writes plan = 'free' directly with status = 'past_due'.
    const day22User = await addUser();
    const day22Sub = subscribe(day22User.cus, 'past_due', {
      current_period_start: nowSec - 22 * DAY_SEC,
    });
    await deliver('customer.subscription.updated', day22Sub);
    expect(await row(day22User.id)).toEqual({
      plan: 'free',
      cus: day22User.cus,
      sub: day22Sub.id,
      status: 'past_due',
    });
    expect(await resolveUserPlanStrict(day22User.id)).toBe('free');
  });

  test('item 8: Stripe is not reachable: the plan stays as it is, and the retry is asked for', async () => {
    const sub = subscribe('', 'active');
    const paid = await addUser({ plan: 'pro', sub: sub.id, status: 'active' });
    const free = await addUser();
    stripeAccount.down = true;

    const replies = [
      await deliver('customer.subscription.updated', { ...sub, customer: paid.cus }),
      await deliver('invoice.payment_failed', failedInvoice({ ...sub, customer: paid.cus })),
      await deliver('checkout.session.completed', paidSession(free.id, sub)),
    ];

    expect(replies.map((reply) => reply.status)).toEqual([500, 500, 500]);
    expect((await row(paid.id)).plan).toBe('pro');
    expect((await row(paid.id)).status).toBe('active');
    expect((await row(free.id)).plan).toBe('free');
  });

  test('item 8: a late checkout event for a subscription that is over gives nothing', async () => {
    const { id, cus } = await addUser();
    const over = subscribe(cus, 'canceled');

    expect((await deliver('checkout.session.completed', paidSession(id, over))).status).toBe(200);

    expect((await row(id)).plan).toBe('free');
  });

  test('item 8: an old "active" that arrives after a refund does not give Legend back', async () => {
    const { id, cus } = await addUser({ status: 'refunded' });
    const old = subscribe(cus, 'active');
    subscribe(cus, 'canceled', { id: old.id });

    await deliver('customer.subscription.updated', old);

    expect(await row(id)).toEqual({ plan: 'free', cus, sub: null, status: 'refunded' });
  });

  test('item 8: updated before completed keeps the subscription id for a refund', async () => {
    const { id, cus } = await addUser();
    const sub = subscribe(cus, 'active');

    await deliver('customer.subscription.updated', sub);

    expect(await row(id)).toEqual({ plan: 'pro', cus, sub: sub.id, status: 'active' });
  });

  test('item 3: paid, webhook late, Upgrade again: no second Checkout, and the row gets Legend', async () => {
    const { id } = await addUser({ cus: null });
    await upgrade(id);
    const customer = stripeAccount.sessions[0].customer;
    stripeAccount.sessions[0].status = 'complete';
    subscribe(customer, 'past_due');
    const sub = subscribe(customer, 'active');

    const second = await upgrade(id);

    expect(second).toEqual({
      status: 409,
      body: { error: 'You are already on Legend', code: 'ALREADY_LEGEND' },
    });
    expect(stripeAccount.sessions).toHaveLength(1);
    const legend = { plan: 'pro', cus: customer, sub: sub.id, status: 'active' };
    expect(await row(id)).toEqual(legend);

    await deliver('checkout.session.completed', paidSession(id, sub));
    expect(await row(id)).toEqual(legend);
  });

  test('item 3: what Stripe holds decides if a new Checkout may start', async () => {
    const payment = (status: string): Partial<Sub> => ({
      latest_invoice: { payment_intent: { status } },
    });
    const cases: [string, Partial<Sub>, number, string | undefined, string | null][] = [
      ['trialing', {}, 409, 'ALREADY_LEGEND', 'trialing'],
      ['past_due', {}, 409, 'PAYMENT_PAST_DUE', 'past_due'],
      ['unpaid', {}, 409, 'PAYMENT_PAST_DUE', 'unpaid'],
      ['incomplete', payment('processing'), 409, 'PAYMENT_PROCESSING', null],
      ['incomplete', payment('requires_action'), 200, undefined, null],
      ['incomplete', payment('requires_payment_method'), 200, undefined, null],
      ['incomplete', { latest_invoice: null }, 200, undefined, null],
      ['incomplete_expired', {}, 200, undefined, null],
      ['canceled', {}, 200, undefined, null],
    ];
    for (const [status, extra, http, code, stored] of cases) {
      const { id, cus } = await addUser();
      const sub = subscribe(cus, status, extra);

      const reply = await upgrade(id);

      expect([status, extra, reply.status, reply.body.code]).toEqual([status, extra, http, code]);
      // Active and past_due keep Legend while Stripe retries; unpaid and everything else is free (#2312).
      const expectedPlan = status === 'past_due' ? 'pro' : 'free';
      expect(await row(id)).toEqual({
        plan: expectedPlan,
        cus,
        sub: stored && sub.id,
        status: stored,
      });
    }
  });

  test('item 3: Stripe is not reachable: no Checkout, and the row stays as it is', async () => {
    const { id, cus } = await addUser({ status: 'canceled' });
    subscribe(cus, 'active');
    stripeAccount.down = true;

    expect((await upgrade(id)).status).toBe(500);

    expect(stripeAccount.sessions).toEqual([]);
    expect(await row(id)).toEqual({ plan: 'free', cus, sub: null, status: 'canceled' });
  });

  test('item 3: a first payment that expired does not block a new Checkout', async () => {
    const { id } = await addUser({ sub: 'sub_expired', status: 'incomplete_expired' });

    expect((await upgrade(id)).status).toBe(200);
  });

  test('item 3: with two paid subscriptions, the end of one leaves Legend on', async () => {
    const { id, cus } = await addUser();
    const first = subscribe(cus, 'active');
    const second = subscribe(cus, 'active');
    await deliver('checkout.session.completed', paidSession(id, first));
    await deliver('checkout.session.completed', paidSession(id, second));
    expect(await row(id)).toEqual({ plan: 'pro', cus, sub: first.id, status: 'active' });

    // The one the row holds stops: the row moves on to the other one that is paid.
    await deliver('customer.subscription.updated', subscribe(cus, 'past_due', { id: first.id }));
    const legend = { plan: 'pro', cus, sub: second.id, status: 'active' };
    expect(await row(id)).toEqual(legend);
    await deliver('customer.subscription.deleted', subscribe(cus, 'canceled', { id: first.id }));
    expect(await row(id)).toEqual(legend);

    await deliver('customer.subscription.deleted', subscribe(cus, 'canceled', { id: second.id }));
    expect(await row(id)).toEqual({ plan: 'free', cus, sub: null, status: 'canceled' });
  });

  test('item 3: an "active" that was read before the end does not land after it', async () => {
    const { id, cus } = await addUser();
    const sub = subscribe(cus, 'active');
    await deliver('checkout.session.completed', paidSession(id, sub));
    // The slow read holds the old answer; the end of the subscription arrives in the meantime.
    let ended: Promise<Reply> | undefined;
    stripeAccount.onSubscriptionRead = async () => {
      ended ??= deliver(
        'customer.subscription.deleted',
        subscribe(cus, 'canceled', { id: sub.id }),
      );
      await Bun.sleep(100);
    };

    await deliver('customer.subscription.updated', sub);
    await ended;

    expect(await row(id)).toEqual({ plan: 'free', cus, sub: null, status: 'canceled' });
  });

  test('after the end the account page gets the date of the last end (#2393)', async () => {
    const cus = `cus_${testId('ended')}`;
    const end = (year: number): number => Date.UTC(year, 0, 25) / 1000;
    subscribe(cus, 'canceled', { ended_at: end(2027) });
    subscribe(cus, 'canceled', { ended_at: end(2026) });
    const { id } = await addUser({ cus, status: 'canceled' });

    const { body } = await asUser(id, 'subscription');
    expect(body).toMatchObject({ plan: 'free', status: 'canceled', subscriptionId: null });
    expect(body.endedAt).toBe('2027-01-25T00:00:00.000Z');

    // The page works without the date.
    stripeAccount.down = true;
    const reply = await asUser(id, 'subscription');
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ status: 'canceled', endedAt: null });
  });

  test('no end date for a player who never had Legend, or who has it (#2393)', async () => {
    const visitor = await addUser({ cus: `cus_${testId('never')}` });
    expect((await asUser(visitor.id, 'subscription')).body.endedAt).toBeNull();
    const cus = `cus_${testId('back')}`;
    subscribe(cus, 'canceled', { ended_at: 1_700_000_000 });
    const again = subscribe(cus, 'active');
    const back = await addUser({ plan: 'pro', cus, sub: again.id, status: 'active' });
    expect((await asUser(back.id, 'subscription')).body.endedAt).toBeNull();
  });

  test('two first clicks at once make one Stripe customer', async () => {
    const { id } = await addUser({ cus: null });

    const replies = await Promise.all([upgrade(id), upgrade(id)]);

    expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
    expect(stripeAccount.customers).toHaveLength(1);
    expect(stripeAccount.sessions.map((session) => session.customer)).toContain(
      (await row(id)).cus ?? '',
    );
  });

  test('item 10: after a cancel the account page gets the end date from Stripe', async () => {
    const ends = Date.UTC(2027, 0, 25) / 1000;
    const booked = subscribe('', 'active', { cancel_at: ends });
    const renews = subscribe('', 'active', { cancel_at: null });
    const leaving = await addUser({ plan: 'pro', sub: booked.id, status: 'active' });
    const staying = await addUser({ plan: 'pro', sub: renews.id, status: 'active' });

    expect((await asUser(leaving.id, 'subscription')).body.cancelAt).toBe(
      '2027-01-25T00:00:00.000Z',
    );
    expect((await asUser(staying.id, 'subscription')).body.cancelAt).toBeNull();

    stripeAccount.down = true;
    const reply = await asUser(leaving.id, 'subscription');
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ plan: 'pro', status: 'active', cancelAt: null });
  });

  test('review 1: while Stripe is slow for one person, the server answers another', async () => {
    const { id: slow, cus } = await addUser();
    const { id: other } = await addUser();
    const sub = subscribe(cus, 'active');
    let release = (): void => {};
    const stripeAnswers = new Promise<void>((resolve) => {
      release = resolve;
    });
    stripeAccount.onSubscriptionRead = () => stripeAnswers;

    // More requests than the pool has connections (PGPOOL_MAX above).
    const waiting = Array.from({ length: 8 }, () =>
      deliver('checkout.session.completed', paidSession(slow, sub)),
    );
    await Bun.sleep(100);
    const answered = await Promise.race([
      asUser(other, 'subscription').then((reply) => reply.status),
      Bun.sleep(2000).then(() => 'no connection was free'),
    ]);
    release();
    const replies = await Promise.all(waiting);

    expect(answered).toBe(200);
    expect((await row(slow)).plan).toBe('pro');
    // A delivery that lost every race for the row answers 500, and Stripe sends it again.
    expect(replies.map((reply) => reply.status)).toContain(200);
  });

  for (const late of ['completed', 'upgrade'] as const) {
    test(`review 2: a refund that comes before the payment ends it (then ${late})`, async () => {
      const { id, cus } = await addUser();
      const sub = subscribe(cus, 'active');

      expect((await deliver('charge.refunded', chargeOf(sub, true))).status).toBe(200);
      const refunded = { plan: 'free', cus, sub: null, status: 'refunded' };
      expect(stripeAccount.subscriptions.get(sub.id)?.status).toBe('canceled');
      expect(await row(id)).toEqual(refunded);

      if (late === 'completed') await deliver('checkout.session.completed', paidSession(id, sub));
      else expect((await upgrade(id)).status).toBe(200);
      await deliver('customer.subscription.deleted', sub);
      expect(await row(id)).toEqual(refunded);
    });
  }

  test('review 2: a dispute that comes before the payment stops Legend too', async () => {
    const { id, cus } = await addUser();
    const sub = subscribe(cus, 'active');
    const dispute = { id: `dp_${testId('d')}`, status: 'needs_response', charge: '' };
    dispute.charge = chargeOf(sub, false).id;
    stripeAccount.disputes.set(dispute.id, dispute);

    await deliver('charge.dispute.created', dispute);
    await deliver('checkout.session.completed', paidSession(id, sub));
    expect(await row(id)).toEqual({ plan: 'free', cus, sub: sub.id, status: 'disputed' });

    await deliver('charge.dispute.closed', { ...dispute, status: 'won' });
    expect(await row(id)).toEqual({ plan: 'pro', cus, sub: sub.id, status: 'active' });
  });

  test('review 2: a won dispute of a past-due subscription gives way to the paid one', async () => {
    const held = subscribe('', 'past_due');
    const { id, cus } = await addUser({ sub: held.id, status: 'disputed' });
    const disputed = subscribe(cus, 'past_due', { id: held.id });
    const paid = subscribe(cus, 'active');
    const charge = chargeOf(disputed, false).id;

    await deliver('charge.dispute.closed', { id: `dp_${testId('d')}`, status: 'won', charge });

    expect(await row(id)).toEqual({ plan: 'pro', cus, sub: paid.id, status: 'active' });
  });

  test('review: a late checkout event of a past-due subscription leaves the paid one', async () => {
    const { id, cus } = await addUser();
    const failed = subscribe(cus, 'past_due');
    const paid = subscribe(cus, 'active');
    await deliver('checkout.session.completed', paidSession(id, paid));

    await deliver('checkout.session.completed', paidSession(id, failed));

    expect(await row(id)).toEqual({ plan: 'pro', cus, sub: paid.id, status: 'active' });
  });

  test('review: a past-due row that is out of date does not lock the person out', async () => {
    const recovered = await addUser({ sub: 'sub_x', status: 'past_due' });
    const sub = subscribe(recovered.cus, 'active');
    const ended = await addUser({ sub: 'sub_y', status: 'past_due' });
    const disputed = await addUser({ sub: 'sub_z', status: 'disputed' });
    subscribe(disputed.cus, 'active', { id: 'sub_z' });

    expect((await upgrade(recovered.id)).body.code).toBe('ALREADY_LEGEND');
    expect(await row(recovered.id)).toMatchObject({ plan: 'pro', sub: sub.id });
    expect((await upgrade(ended.id)).status).toBe(200);
    expect((await upgrade(disputed.id)).status).toBe(409);
    expect(await row(disputed.id)).toMatchObject({ plan: 'free', status: 'disputed' });
  });

  test('review: a customer that is gone at Stripe is replaced, not with a subscription', async () => {
    const { id, cus } = await addUser();
    stripeAccount.missing.add(cus);

    expect((await upgrade(id)).status).toBe(200);

    const { cus: replaced } = await row(id);
    expect(replaced).not.toBe(cus);
    expect(stripeAccount.sessions.map((session) => session.customer)).toEqual([replaced ?? '']);

    const holder = await addUser({ sub: 'sub_h', status: 'past_due' });
    stripeAccount.missing.add(holder.cus);
    await upgrade(holder.id);
    expect((await row(holder.id)).cus).toBe(holder.cus);
  });

  test('review: a payment that finds no account puts no email in the log', async () => {
    const sub = subscribe(`cus_${testId('stranger')}`, 'active');
    const session = { ...paidSession('', sub), customer_details: { email: 'who@fixture.test' } };

    await deliver('checkout.session.completed', session);

    expect(alarms()).toEqual(['STRIPE_PAID_CUSTOMER_UNRESOLVED']);
    expect(JSON.stringify(logs)).not.toContain('who@fixture.test');
  });

  test('leftover 1: a refund of an extra subscription ends that one and leaves the row', async () => {
    const { id, cus } = await addUser();
    const held = subscribe(cus, 'active');
    const extra = subscribe(cus, 'active');
    await deliver('checkout.session.completed', paidSession(id, held));
    const legend = { plan: 'pro', cus, sub: held.id, status: 'active' };

    // A part of the money ends nothing.
    await deliver('charge.refunded', chargeOf(extra, false));
    expect(stripeAccount.subscriptions.get(extra.id)?.status).toBe('active');

    expect((await deliver('charge.refunded', chargeOf(extra, true))).status).toBe(200);
    expect(stripeAccount.subscriptions.get(extra.id)?.status).toBe('canceled');
    expect(stripeAccount.subscriptions.get(held.id)?.status).toBe('active');
    expect(await row(id)).toEqual(legend);
    await deliver('customer.subscription.deleted', extra);
    expect(await row(id)).toEqual(legend);
  });

  test('leftover 2: a Checkout page closes after 31 minutes, and a new one closes the old', async () => {
    const { id } = await addUser();
    await upgrade(id);
    const [first] = stripeAccount.sessions;
    expect(Math.abs((first.expiresAt ?? 0) - first.created - 31 * 60)).toBeLessThanOrEqual(2);
    // Made before this change: open for a day.
    first.created -= 45 * 60;

    const { body } = await upgrade(id);

    expect(body.id).toBe(stripeAccount.sessions[1].id);
    expect(stripeAccount.sessions.map((session) => session.status)).toEqual(['expired', 'open']);
  });

  test('leftover 2: clicks at the same moment leave one page that can be paid', async () => {
    const { id } = await addUser();
    // Every click has found no page before the first one is made.
    let clicks = 0;
    let release = (): void => {};
    const allAreHere = new Promise<void>((resolve) => {
      release = resolve;
    });
    stripeAccount.onPageMade = () => {
      clicks += 1;
      if (clicks === 3) release();
      return allAreHere;
    };

    const replies = await Promise.all([upgrade(id), upgrade(id), upgrade(id)]);

    expect(stripeAccount.sessions).toHaveLength(3);
    const open = stripeAccount.sessions.filter((session) => session.status === 'open');
    expect(open).toHaveLength(1);
    const handedOut = new Set(
      replies.filter(({ status }) => status === 200).map(({ body }) => body.id),
    );
    expect([...handedOut]).toEqual([open[0].id]);
  });

  test('leftover 2: a page that is paid while a new one is made: no second page', async () => {
    const { id, cus } = await addUser();
    await upgrade(id);
    const [first] = stripeAccount.sessions;
    first.created -= 45 * 60;
    let isPaid = false;
    stripeAccount.onList = async () => {
      if (isPaid) return;
      isPaid = true;
      first.status = 'complete';
      subscribe(cus, 'active');
    };

    expect((await upgrade(id)).status).toBe(500);
    expect(stripeAccount.sessions).toHaveLength(1);
    expect((await upgrade(id)).body.code).toBe('ALREADY_LEGEND');
    expect((await row(id)).plan).toBe('pro');
  });

  test('leftover 3: a dispute that is won while its first event is processed gives Legend', async () => {
    const { id, cus } = await addUser();
    const sub = subscribe(cus, 'active');
    await deliver('checkout.session.completed', paidSession(id, sub));
    const dispute = { id: `dp_${testId('d')}`, status: 'needs_response', charge: '' };
    dispute.charge = chargeOf(sub, false).id;
    stripeAccount.disputes.set(dispute.id, dispute);
    const opened = structuredClone(dispute);
    let isWon = false;
    stripeAccount.onDisputeRead = async () => {
      if (isWon) return;
      isWon = true;
      dispute.status = 'won';
      expect((await deliver('charge.dispute.closed', dispute)).status).toBe(200);
    };

    expect((await deliver('charge.dispute.created', opened)).status).toBe(200);

    expect(isWon).toBe(true);
    expect(await row(id)).toEqual({ plan: 'pro', cus, sub: sub.id, status: 'active' });
  });

  test('leftover 3: the repair of a click does not write over an open dispute', async () => {
    const { id, cus } = await addUser();
    const sub = subscribe(cus, 'active');
    const dispute = { id: `dp_${testId('d')}`, status: 'needs_response', charge: '' };
    dispute.charge = chargeOf(sub, false).id;
    stripeAccount.disputes.set(dispute.id, dispute);
    // The dispute reaches the row between the first read of the click and its repair.
    let isOpened = false;
    stripeAccount.onList = async () => {
      if (isOpened) return;
      isOpened = true;
      await deliver('charge.dispute.created', dispute);
    };

    expect((await upgrade(id)).status).toBe(409);

    expect(isOpened).toBe(true);
    expect(await row(id)).toEqual({ plan: 'free', cus, sub: sub.id, status: 'disputed' });
  });

  test('review: a lost dispute of an extra subscription ends that one and leaves the row', async () => {
    const { id, cus } = await addUser();
    const held = subscribe(cus, 'active');
    const extra = subscribe(cus, 'active');
    await deliver('checkout.session.completed', paidSession(id, held));
    const legend = { plan: 'pro', cus, sub: held.id, status: 'active' };
    const dispute = { id: `dp_${testId('d')}`, charge: chargeOf(extra, false).id };

    await deliver('charge.dispute.closed', { ...dispute, status: 'won' });
    expect(stripeAccount.subscriptions.get(extra.id)?.status).toBe('active');

    expect((await deliver('charge.dispute.closed', { ...dispute, status: 'lost' })).status).toBe(
      200,
    );
    expect(stripeAccount.subscriptions.get(extra.id)?.status).toBe('canceled');
    expect(stripeAccount.subscriptions.get(held.id)?.status).toBe('active');
    expect(await row(id)).toEqual(legend);
  });

  test('review: of two fresh pages the click gives back the oldest, and that one stays open', async () => {
    const { id, cus } = await addUser();
    const now = Math.floor(Date.now() / 1000);
    const page = (name: string, minutes: number): Session => ({
      id: name,
      url: `https://stripe.test/${name}`,
      created: now - minutes * 60,
      customer: cus,
      status: 'open',
    });
    stripeAccount.sessions.push(page('cs_newer', 5), page('cs_older', 10), page('cs_newest', 1));

    expect((await upgrade(id)).body.id).toBe('cs_older');

    const open = stripeAccount.sessions.filter((session) => session.status === 'open');
    expect(open.map((session) => session.id)).toEqual(['cs_older']);
  });

  test('review: a click that finds a paid subscription closes the pages that are still open', async () => {
    const { id, cus } = await addUser();
    await upgrade(id);
    // Paid somewhere else, and the webhook is late.
    subscribe(cus, 'active');

    expect((await upgrade(id)).body.code).toBe('ALREADY_LEGEND');

    expect(stripeAccount.sessions.map((session) => session.status)).toEqual(['expired']);
  });

  test('review: a dispute that is won before its first event is written gives Legend', async () => {
    // The row holds nothing yet, so both events ask Stripe for the subscription after the row.
    const { id, cus } = await addUser();
    const sub = subscribe(cus, 'active');
    const dispute = { id: `dp_${testId('d')}`, status: 'needs_response', charge: '' };
    dispute.charge = chargeOf(sub, false).id;
    stripeAccount.disputes.set(dispute.id, dispute);
    let goOn = (): void => {};
    const held = new Promise<void>((resolve) => {
      goOn = resolve;
    });
    let isRead = (): void => {};
    const wasRead = new Promise<void>((resolve) => {
      isRead = resolve;
    });
    stripeAccount.onDisputeRead = () => {
      isRead();
      return held;
    };
    const first = deliver('charge.dispute.created', structuredClone(dispute));
    await wasRead;

    // The last event has read the row; now the first one writes "disputed".
    dispute.status = 'won';
    stripeAccount.onSubscriptionRead = async () => {
      stripeAccount.onSubscriptionRead = async () => {};
      goOn();
      await first;
      expect((await row(id)).status).toBe('disputed');
    };
    expect((await deliver('charge.dispute.closed', dispute)).status).toBe(200);

    expect(await row(id)).toEqual({ plan: 'pro', cus, sub: sub.id, status: 'active' });
  });

  test('review: a refund does not write over another payment that lands in between', async () => {
    const { id, cus } = await addUser();
    const refunded = subscribe(cus, 'active');
    stripeAccount.onSubscriptionRead = async () => {
      stripeAccount.onSubscriptionRead = async () => {};
      await deliver('checkout.session.completed', paidSession(id, paid));
    };
    const paid = subscribe(cus, 'active');

    expect((await deliver('charge.refunded', chargeOf(refunded, true))).status).toBe(200);

    expect(stripeAccount.subscriptions.get(refunded.id)?.status).toBe('canceled');
    expect(await row(id)).toEqual({ plan: 'pro', cus, sub: paid.id, status: 'active' });
  });

  test('review: a won dispute does not write over the end of the subscription', async () => {
    const sub = subscribe('', 'active');
    const { id, cus } = await addUser({ sub: sub.id, status: 'disputed' });
    subscribe(cus, 'active', { id: sub.id });
    const charge = chargeOf({ ...sub, customer: cus }, false).id;
    stripeAccount.onSubscriptionRead = async () => {
      stripeAccount.onSubscriptionRead = async () => {};
      await deliver('customer.subscription.deleted', subscribe(cus, 'canceled', { id: sub.id }));
    };

    await deliver('charge.dispute.closed', { id: `dp_${testId('d')}`, status: 'won', charge });

    expect(await row(id)).toEqual({ plan: 'free', cus, sub: null, status: 'canceled' });
  });
});
