/**
 * #2312: random lives of a payer, against the real routes and a real database. Each life clicks,
 * pays, renews, fails, recovers, cancels, gets refunds and a dispute, and can end up with two
 * subscriptions. Events arrive late, twice, together and in any order, and calls to Stripe fail.
 * When every event is delivered, the users row must agree with what the Stripe account holds.
 *
 * A life is repeatable: BILLING_SEED=<seed> BILLING_LIVES=1. For a long run: BILLING_LIVES=5000.
 * Lives stop starting after TIME_BUDGET_MS, so a slow machine runs fewer of them.
 *
 * Not in the model, because one row cannot hold it: more than one dispute in a life. With two
 * subscriptions, a refund or a dispute of the one the row does not hold is ignored (see `verdict`).
 */
import { afterAll, expect, mock, test } from 'bun:test';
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
const FIRST_SEED = Number(process.env.BILLING_SEED ?? 2312);
const LIVES = Number(process.env.BILLING_LIVES ?? 250);
const TIME_BUDGET_MS = process.env.BILLING_LIVES ? 900_000 : 20_000;

type Sub = { id: string; customer: string; status: string; refunded: boolean; dispute: string };
type Charge = { id: string; customer: string; invoice: string; refunded: boolean; sub: Sub };
type Session = {
  id: string;
  url: string;
  created: number;
  customer: string;
  status: string;
  sub?: Sub;
};
type Event = { id: string; type: string; object: object };

/** Small seeded generator (mulberry32). */
function generator(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const ON_THE_BOOKS = ['active', 'past_due'];

/** One person and the Stripe account behind them. */
class Life {
  readonly random: () => number;
  readonly userId = testId('life');
  readonly subs: Sub[] = [];
  readonly charges: Charge[] = [];
  readonly sessions: Session[] = [];
  readonly events: Event[] = [];
  readonly trace: string[] = [];
  dispute: { id: string; charge: string; status: string } | undefined;
  hadTwo = false;
  faults = 0;
  /** Something can happen at Stripe between its answer and our write. */
  changesUnderway = false;

  constructor(seed: number) {
    this.random = generator(seed);
    if (this.random() < 0.5) this.faults = 0.15;
  }
  chance(probability: number): boolean {
    return this.random() < probability;
  }
  pick<T>(from: T[]): T | undefined {
    return from[Math.floor(this.random() * from.length)];
  }
  live(): Sub[] {
    return this.subs.filter((sub) => ON_THE_BOOKS.includes(sub.status));
  }
  emit(type: string, object: object): void {
    this.events.push({ id: `evt_${testId('l')}`, type, object: structuredClone(object) });
  }
  private charge(sub: Sub): Charge {
    const charge = {
      id: `ch_${testId('l')}`,
      customer: sub.customer,
      invoice: `in_${sub.id}`,
      refunded: false,
      sub,
    };
    this.charges.push(charge);
    return charge;
  }
  end(sub: Sub): void {
    if (sub.status === 'canceled') return;
    sub.status = 'canceled';
    this.emit('customer.subscription.deleted', wire(sub));
  }

  /** The things that happen at Stripe. Each returns false when it cannot happen now. */
  readonly happenings: Record<string, () => boolean> = {
    pay: () => {
      const session = this.pick(this.sessions.filter((one) => one.status === 'open'));
      if (!session) return false;
      session.status = 'complete';
      session.sub ??= this.newSub(session.customer);
      session.sub.status = 'active';
      this.charge(session.sub);
      this.hadTwo ||= this.live().length > 1;
      this.emit('customer.subscription.updated', wire(session.sub));
      this.emit('checkout.session.completed', {
        id: session.id,
        metadata: { userId: this.userId },
        customer: session.customer,
        subscription: session.sub.id,
      });
      return true;
    },
    decline: () => {
      const session = this.pick(this.sessions.filter((one) => one.status === 'open' && !one.sub));
      if (!session) return false;
      session.sub = this.newSub(session.customer);
      this.emit('invoice.payment_failed', { id: `in_${session.sub.id}` });
      return true;
    },
    renew: () => {
      const sub = this.pick(this.subs.filter((one) => one.status === 'active'));
      if (!sub) return false;
      this.charge(sub);
      this.emit('customer.subscription.updated', wire(sub));
      return true;
    },
    fail: () => {
      const sub = this.pick(this.subs.filter((one) => one.status === 'active'));
      if (!sub) return false;
      sub.status = 'past_due';
      this.emit('invoice.payment_failed', { id: `in_${sub.id}` });
      this.emit('customer.subscription.updated', wire(sub));
      return true;
    },
    recover: () => {
      const sub = this.pick(this.subs.filter((one) => one.status === 'past_due'));
      if (!sub) return false;
      sub.status = 'active';
      this.charge(sub);
      this.emit('customer.subscription.updated', wire(sub));
      return true;
    },
    cancel: () => {
      const sub = this.pick(this.live());
      if (sub) this.end(sub);
      return Boolean(sub);
    },
    refund: () => {
      const charge = this.pick(
        this.charges.filter((one) => !one.refunded && one.id !== this.dispute?.charge),
      );
      if (!charge) return false;
      // One in four is a part of the money, and a part ends nothing.
      if (this.chance(0.75)) charge.refunded = charge.sub.refunded = true;
      this.emit('charge.refunded', { id: charge.id });
      return true;
    },
    dispute: () => {
      const charge = this.pick(this.charges.filter((one) => !one.refunded));
      if (this.dispute || !charge) return false;
      this.dispute = { id: `dp_${testId('l')}`, charge: charge.id, status: 'needs_response' };
      charge.sub.dispute = 'open';
      this.emit('charge.dispute.created', this.dispute);
      return true;
    },
    settle: () => {
      if (this.dispute?.status !== 'needs_response') return false;
      this.dispute.status = this.chance(0.5) ? 'won' : 'lost';
      const charge = this.charges.find((one) => one.id === this.dispute?.charge);
      if (charge) charge.sub.dispute = this.dispute.status;
      this.emit('charge.dispute.closed', this.dispute);
      return true;
    },
    /** An open Checkout page is not handed back after 30 minutes, but it can still be paid. */
    wait: () => {
      for (const session of this.sessions) session.created -= 31 * 60;
      return this.sessions.length > 0;
    },
  };
  private newSub(customer: string): Sub {
    const id = `sub_${testId('l')}`;
    const sub: Sub = { id, customer, status: 'incomplete', refunded: false, dispute: '' };
    this.subs.push(sub);
    return sub;
  }
  happen(name: string): void {
    if (this.happenings[name]?.()) this.trace.push(name);
  }

  /** One call to Stripe: it can fail before it does anything, or after, with the answer lost. */
  async call<T>(work: () => T): Promise<T> {
    if (this.chance(this.faults / 2)) throw new Error('Stripe is not reachable');
    const answer = structuredClone(work());
    if (this.changesUnderway && this.chance(0.15)) {
      this.happen(this.pick(['pay', 'fail', 'recover', 'cancel']) ?? '');
    }
    await Bun.sleep(this.chance(0.3) ? 1 : 0);
    if (this.chance(this.faults / 2)) throw new Error('The answer of Stripe was lost');
    return answer;
  }
}

/** The subscription as Stripe sends it. */
const wire = (sub: Sub): object => ({
  id: sub.id,
  customer: sub.customer,
  status: sub.status,
  items: { data: [{ price: { id: PRICE_ID } }] },
  latest_invoice: { payment_intent: { status: 'requires_payment_method' } },
});

let life = new Life(0);
const found = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Error('No such object in this Stripe account');
  return value;
};
const subById = (id: string): Sub => found(life.subs.find((sub) => sub.id === id));

const realStripe = new RealStripe('stripe-key-mocked', { apiVersion: '2024-06-20' });
class StripeMock {
  webhooks = realStripe.webhooks;
  customers = {
    retrieve: (id: string) => life.call(() => ({ id })),
    create: () => life.call(() => ({ id: `cus_${life.userId}` })),
  };
  checkout = {
    sessions: {
      list: (params: { customer: string }) =>
        life.call(() => ({
          data: life.sessions
            .filter((one) => one.customer === params.customer && one.status === 'open')
            .map(({ id, url, created, status }) => ({ id, url, created, status })),
        })),
      create: (params: { customer: string }) =>
        life.call(() => {
          const id = `cs_${testId('l')}`;
          const created = Math.floor(Date.now() / 1000);
          const { customer } = params;
          life.sessions.push({
            id,
            url: `https://stripe.test/${id}`,
            created,
            customer,
            status: 'open',
          });
          return { id, url: `https://stripe.test/${id}` };
        }),
    },
  };
  subscriptions = {
    retrieve: (id: string) => life.call(() => wire(subById(id))),
    list: (params: { customer: string }) =>
      life.call(() => ({
        data: life.subs
          .filter((sub) => sub.customer === params.customer && sub.status !== 'canceled')
          .map(wire),
      })),
    cancel: (id: string) =>
      life.call(() => {
        if (subById(id).status === 'canceled') throw new Error('Already canceled');
        life.end(subById(id));
        return wire(subById(id));
      }),
  };
  invoices = {
    retrieve: (id: string) =>
      life.call(() => {
        const sub = subById(id.slice('in_'.length));
        return { id, customer: sub.customer, subscription: sub.id };
      }),
  };
  charges = {
    retrieve: (id: string) =>
      life.call(() => {
        const { sub: _sub, ...charge } = found(life.charges.find((one) => one.id === id));
        return charge;
      }),
  };
  disputes = { retrieve: () => life.call(() => found(life.dispute)) };
}

type Log = Record<'info' | 'warn' | 'error' | 'debug', () => void> & { child: () => Log };
const log = (): Log => ({
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
  child: () => log(),
});

mock.module('stripe', () => ({ default: StripeMock }));
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => ({
    user: { userId: request.headers.get('x-test-user'), email: undefined, plan: 'free' },
    error: null,
  }),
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

type Row = { plan: string; sub: string | null; status: string | null };
async function readRow(): Promise<Row> {
  const rows = await sql<Row[]>`
    SELECT plan, stripe_subscription_id AS sub, subscription_status AS status
    FROM users WHERE id = ${life.userId}
  `;
  return { ...found(rows[0]) };
}

async function click(): Promise<number> {
  const response = await pipeline.handle(
    new Request('http://localhost/v1/billing/create-checkout-session', {
      method: 'POST',
      headers: { 'x-test-user': life.userId, 'content-type': 'application/json' },
      body: JSON.stringify({ priceId: PRICE_ID }),
    }),
  );
  return response.status;
}

async function deliver(event: Event): Promise<number> {
  const payload = JSON.stringify({
    id: event.id,
    object: 'event',
    type: event.type,
    data: { object: event.object },
  });
  const signature = await realStripe.webhooks.generateTestHeaderStringAsync({
    payload,
    secret: WEBHOOK_SECRET,
  });
  const response = await pipeline.handle(
    new Request('http://localhost/v1/billing/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': signature },
      body: payload,
    }),
  );
  return response.status;
}

/** Delivers some waiting events in any order. One that is not answered 200 waits for its retry. */
async function deliverSome(count: number): Promise<void> {
  const batch: Event[] = [];
  while (batch.length < count && life.events.length > 0) {
    batch.push(...life.events.splice(Math.floor(life.random() * life.events.length), 1));
  }
  const twice = batch.filter(() => life.chance(0.15));
  const before = batch.length === 1 && twice.length === 0 ? await readRow() : undefined;
  const statuses = await Promise.all([...batch, ...twice].map(deliver));
  life.trace.push(
    `deliver ${batch.map((event, at) => `${event.type}=${statuses[at]}`).join(' + ')}`,
  );
  if (before && statuses[0] === 500) expect(await readRow()).toEqual(before);
  life.events.push(...batch.filter((_event, at) => statuses[at] !== 200));
}

/** What the users row may say, when Stripe has nothing more to tell. */
function verdict(): { plans: string[]; strict: boolean } {
  const active = life.subs.filter((sub) => sub.status === 'active');
  if (active.length === 0) return { plans: ['free'], strict: true };
  const spoiled = life
    .live()
    .filter((sub) => sub.refunded || ['open', 'lost'].includes(sub.dispute));
  if (spoiled.length === 0) return { plans: ['pro'], strict: true };
  // With two subscriptions the spoiled one can be the one the row does not hold: it is ignored.
  if (life.hadTwo) return { plans: ['free', 'pro'], strict: false };
  // Refunded or lost: it must be over at Stripe. Open: it goes on, without Legend.
  if (spoiled.some((sub) => sub.refunded || sub.dispute === 'lost'))
    return { plans: [], strict: true };
  return { plans: ['free'], strict: true };
}

const STEPS = [
  ...['click', 'click', 'click', 'pay', 'pay', 'pay', 'decline', 'renew', 'fail', 'recover'],
  ...['cancel', 'refund', 'dispute', 'settle', 'wait', 'deliver', 'deliver', 'deliver', 'deliver'],
];

async function live(seed: number): Promise<{ strict: boolean }> {
  life = new Life(seed);
  await sql`
    INSERT INTO users (id, email, plan) VALUES (${life.userId}, ${`${life.userId}@fixture.test`}, 'free')
  `;
  const { faults } = life;
  // One life in four starts with two Checkout pages that are both paid.
  const names = life.chance(0.25) ? ['click', 'wait', 'click', 'pay', 'pay'] : [];
  const steps = names.length + 8 + Math.floor(life.random() * 18);
  while (names.length < steps) names.push(life.pick(STEPS) ?? 'click');
  for (const name of names) {
    if (name === 'click') {
      const pages = life.sessions.length;
      const isPaying = life.live().length > 0;
      life.trace.push(`click=${await click()}`);
      // Never a new Checkout page for a person who already has a subscription.
      if (isPaying) expect(life.sessions).toHaveLength(pages);
    } else if (name === 'deliver') {
      life.changesUnderway = life.chance(0.3);
      await deliverSome(life.chance(0.3) ? 3 : 1);
      life.changesUnderway = false;
    } else {
      life.happen(name);
    }
  }

  life.faults = 0;
  for (let round = 0; life.events.length > 0; round += 1) {
    if (round > 200) throw new Error('Stripe would send these events for ever');
    await deliverSome(life.chance(0.3) ? 3 : 1);
  }

  const row = await readRow();
  const { plans, strict } = verdict();
  expect(plans).toContain(row.plan);
  if (row.plan === 'pro') expect(subById(row.sub ?? '').status).toBe('active');
  // The person is not locked out, and does not pay twice.
  const isOpenDispute = row.status === 'disputed' && row.sub !== null;
  life.trace.push(`last click=${await click()}`);
  const isPaying = life.live().length > 0;
  if (isPaying) expect(life.trace.at(-1)).toBe('last click=409');
  else if (!isOpenDispute) expect(life.trace.at(-1)).toBe('last click=200');
  life.faults = faults;
  return { strict };
}

describeWithDb('random lives of a payer (#2312)', () => {
  afterAll(async () => {
    await sql`DELETE FROM users WHERE id LIKE ${`life-${process.pid}-%`}`;
    await sql`DELETE FROM processed_stripe_events WHERE event_id LIKE ${`evt_l-${process.pid}-%`}`;
    await sql.end({ timeout: 5 });
  });

  test(
    'the users row ends in agreement with Stripe',
    async () => {
      const started = Date.now();
      const seen = { lives: 0, strict: 0, two: 0, refunded: 0, disputed: 0, faulty: 0, legend: 0 };
      for (let seed = FIRST_SEED; seed < FIRST_SEED + LIVES; seed += 1) {
        if (Date.now() - started > TIME_BUDGET_MS) break;
        try {
          seen.strict += Number((await live(seed)).strict);
        } catch (error) {
          const story = life.trace.join('\n  ');
          throw new Error(
            `BILLING_SEED=${seed} BILLING_LIVES=1\n  ${story}\n${JSON.stringify(life.subs)}\n${JSON.stringify(await readRow())}\n${String(error)}`,
          );
        }
        seen.lives += 1;
        seen.two += Number(life.hadTwo);
        seen.refunded += Number(life.subs.some((sub) => sub.refunded));
        seen.disputed += Number(Boolean(life.dispute));
        seen.faulty += Number(life.faults > 0);
        seen.legend += Number(life.subs.some((sub) => sub.status === 'active'));
      }
      console.warn(`[billing-random-lives] ${JSON.stringify(seen)} in ${Date.now() - started} ms`);

      // The lives must be about something: a change of the model must not empty them.
      if (LIVES >= 100 && seen.lives >= 100) {
        for (const count of [seen.two, seen.refunded, seen.disputed, seen.faulty, seen.legend]) {
          expect(count).toBeGreaterThan(seen.lives / 50);
        }
        expect(seen.strict).toBeGreaterThan(seen.lives * 0.8);
      }
    },
    TIME_BUDGET_MS + 60_000,
  );
});
