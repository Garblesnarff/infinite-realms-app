/**
 * #2312: random lives of a payer, against the real routes and a real database. Each life clicks,
 * pays, renews, fails, recovers, cancels, gets refunds and a dispute, and can end up with two
 * subscriptions. Events arrive late, twice, together and in any order, clicks come at the same
 * moment, and calls to Stripe fail. When every event is delivered, the users row must agree with
 * what the Stripe account holds. At any time our code may cancel only a subscription that was
 * refunded in full or lost in a dispute, and at most one Checkout page can be paid.
 *
 * A life is repeatable: BILLING_SEED=<seed> BILLING_LIVES=1. For a long run: BILLING_LIVES=5000.
 * Lives stop starting after TIME_BUDGET_MS, so a slow machine runs fewer of them.
 *
 * Not in the model, because one row cannot hold it: more than one dispute in a life. With two
 * subscriptions, an open dispute of the one the row does not hold is ignored (see `verdict`).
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
const LIVES = Number(process.env.BILLING_LIVES ?? 500);
const TIME_BUDGET_MS = process.env.BILLING_LIVES ? 900_000 : 20_000;

type Sub = { id: string; customer: string; status: string; refunded: boolean; dispute: string };
type Charge = { id: string; customer: string; invoice: string; refunded: boolean; sub: Sub };
type Session = {
  id: string;
  url: string;
  created: number;
  expiresAt: number;
  customer: string;
  status: string;
  /** The person has the address of this page. */
  isHandedOut: boolean;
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
/** What can happen at Stripe while our code waits for an answer. Named twice: more often. */
const MEANWHILE = ['pay', 'fail', 'recover', 'cancel', 'dispute', 'dispute', 'settle'];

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
  /** A page from before this rule, or a subscription made by hand: the only ways to have two. */
  hasOldPage = false;
  /** What our code did and must not do. */
  readonly wrongs: string[] = [];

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
  /** Pages that the person can pay now. */
  payable(): Session[] {
    return this.sessions.filter((one) => one.status === 'open' && one.isHandedOut);
  }
  end(sub: Sub): void {
    if (sub.status === 'canceled') return;
    sub.status = 'canceled';
    this.emit('customer.subscription.deleted', wire(sub));
  }

  /** The things that happen at Stripe. Each returns false when it cannot happen now. */
  readonly happenings: Record<string, () => boolean> = {
    pay: () => {
      const session = this.pick(this.payable());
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
      const session = this.pick(this.payable().filter((one) => !one.sub));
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
    /** Checkout pages get older. One with an end closes; an old one stays open for a day. */
    wait: () => {
      // After 30.5 minutes a page is too old to hand back, and it can still be paid.
      const minutes = this.pick([20, 30.5, 45]) ?? 45;
      for (const session of this.sessions) {
        session.created -= minutes * 60;
        session.expiresAt -= minutes * 60;
        if (session.expiresAt <= Date.now() / 1000) this.close(session);
      }
      return this.sessions.length > 0;
    },
    oldPage: () => {
      const customer = this.sessions[0]?.customer;
      if (!customer) return false;
      this.hasOldPage = true;
      this.addPage(customer, Math.floor(Date.now() / 1000) + 24 * 3600).isHandedOut = true;
      return true;
    },
  };
  addPage(customer: string, expiresAt: number): Session {
    const id = `cs_${testId('l')}`;
    const created = Math.floor(Date.now() / 1000);
    const url = `https://stripe.test/${id}`;
    const page = { id, url, created, expiresAt, customer, status: 'open', isHandedOut: false };
    this.sessions.push(page);
    return page;
  }
  /** The first payment of a closed page can no longer be made. */
  close(session: Session): void {
    if (session.status !== 'open') return;
    session.status = 'expired';
    if (session.sub) session.sub.status = 'incomplete_expired';
  }
  private newSub(customer: string): Sub {
    const id = `sub_${testId('l')}`;
    const sub: Sub = { id, customer, status: 'incomplete', refunded: false, dispute: '' };
    this.subs.push(sub);
    return sub;
  }
  happen(name: string): boolean {
    const isDone = this.happenings[name]?.() ?? false;
    if (isDone) this.trace.push(name);
    return isDone;
  }
  /** One of the things that can happen now, or nothing. */
  happenAny(names: string[]): void {
    const left = [...names];
    while (left.length > 0) {
      if (this.happen(left.splice(Math.floor(this.random() * left.length), 1)[0])) return;
    }
  }

  /** One call to Stripe: it can fail before it does anything, or after, with the answer lost. */
  async call<T>(work: () => T, meanwhile = MEANWHILE, odds = 0.3): Promise<T> {
    if (this.chance(this.faults / 2)) throw new Error('Stripe is not reachable');
    const answer = structuredClone(work());
    if (this.changesUnderway && this.chance(odds)) {
      const waiting = this.events.length;
      this.happenAny(meanwhile);
      // Its event can be done before our code has the answer to this call.
      if (this.events.length > waiting && this.chance(0.8)) {
        const [event] = this.events.splice(-1);
        this.changesUnderway = false;
        const status = await deliver(event);
        this.trace.push(`(meanwhile ${event.type}=${status})`);
        if (status !== 200) this.events.push(event);
        this.changesUnderway = true;
      }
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
  current_period_start: Math.floor(Date.now() / 1000),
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
      retrieve: (id: string) =>
        life.call(() => ({ id, status: found(life.sessions.find((one) => one.id === id)).status })),
      expire: (id: string) =>
        life.call(() => {
          const session = found(life.sessions.find((one) => one.id === id));
          if (session.status !== 'open') throw new Error('Only an open page can be closed');
          life.close(session);
          return { id };
        }),
      create: (params: { customer: string; expires_at?: number }) =>
        life.call(() => {
          const aDay = Math.floor(Date.now() / 1000) + 24 * 3600;
          const { id, url, created } = life.addPage(params.customer, params.expires_at ?? aDay);
          return { id, url, created };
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
        const sub = subById(id);
        if (!sub.refunded && sub.dispute !== 'lost') life.wrongs.push(`canceled ${id}`);
        if (sub.status === 'canceled') throw new Error('Already canceled');
        life.end(sub);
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
  // A dispute that closes right here is the rare and dangerous case, so it happens often.
  disputes = { retrieve: () => life.call(() => found(life.dispute), ['settle'], 0.8) };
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

/** One click on "Upgrade". The person then has the page that the answer names. */
async function click(): Promise<number> {
  const response = await pipeline.handle(
    new Request('http://localhost/v1/billing/create-checkout-session', {
      method: 'POST',
      headers: { 'x-test-user': life.userId, 'content-type': 'application/json' },
      body: JSON.stringify({ priceId: PRICE_ID }),
    }),
  );
  if (response.status === 200) {
    const { id } = await response.json();
    found(life.sessions.find((one) => one.id === id)).isHandedOut = true;
  }
  return response.status;
}

/** One click, or three at the same moment. A page can be paid while the server works. */
async function clickSome(isBusy = life.chance(0.3)): Promise<void> {
  const pages = life.sessions.length;
  const paying = life.live();
  life.changesUnderway = isBusy;
  const clicks = life.chance(0.3) ? [click(), click(), click()] : [click()];
  const statuses = await Promise.all(clicks);
  life.trace.push(`click=${statuses.join('+')}`);
  // Who gets a page can pay that one and no other.
  if (statuses.includes(200)) expect(life.payable().length).toBeLessThan(2);
  life.changesUnderway = false;
  // No new Checkout page for a person who had a subscription before the click and still has it.
  if (paying.some((sub) => life.live().includes(sub))) expect(life.sessions).toHaveLength(pages);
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
  const isAlone = batch.length === 1 && twice.length === 0 && !life.changesUnderway;
  const before = isAlone ? await readRow() : undefined;
  const statuses = await Promise.all([...batch, ...twice].map(deliver));
  life.trace.push(
    `deliver ${batch.map((event, at) => `${event.type}=${statuses[at]}`).join(' + ')}`,
  );
  if (before && statuses[0] === 500) expect(await readRow()).toEqual(before);
  life.events.push(...batch.filter((_event, at) => statuses[at] !== 200));
}

/** What the users row may say, when Stripe has nothing more to tell. */
function verdict(): { plans: string[]; strict: boolean } {
  // #2312: active and past_due keep Legend while Stripe retries; unpaid and canceled are free.
  const paid = life.subs.filter((sub) => sub.status === 'active' || sub.status === 'past_due');
  if (paid.length === 0) return { plans: ['free'], strict: true };
  const spoiled = life
    .live()
    .filter((sub) => sub.refunded || ['open', 'lost'].includes(sub.dispute));
  if (spoiled.length === 0) return { plans: ['pro'], strict: true };
  // Refunded or lost: it must be over at Stripe, the one that the row holds and an extra one.
  if (spoiled.some((sub) => sub.refunded || sub.dispute === 'lost'))
    return { plans: [], strict: true };
  // With two subscriptions the disputed one can be the one the row does not hold: it is ignored.
  if (life.hadTwo) return { plans: ['free', 'pro'], strict: false };
  // An open dispute: it goes on, without Legend.
  return { plans: ['free'], strict: true };
}

const STEPS = [
  ...['click', 'click', 'click', 'pay', 'pay', 'pay', 'decline', 'renew', 'fail', 'recover'],
  ...['cancel', 'refund', 'dispute', 'settle', 'wait', 'deliver', 'deliver', 'deliver', 'deliver'],
];

/** Rare turns, so that a short run meets each of them. "busy": Stripe changes while our code works. */
const OPENINGS = [
  // A second page from before this rule, and both are paid.
  ['click', 'oldPage', 'pay', 'pay'],
  ['click', 'oldPage', 'pay', 'pay', 'deliver', 'deliver', 'deliver', 'refund'],
  // A page that is too old to hand back.
  ['click', 'wait', 'click'],
  // A dispute that moves on while its first event, or a click, is processed.
  ['click', 'pay', 'deliver', 'deliver', 'dispute', 'busyDeliver', 'busyDeliver'],
  ['click', 'pay', 'busyClick', 'busyClick'],
];

async function live(seed: number): Promise<{ strict: boolean }> {
  life = new Life(seed);
  await sql`
    INSERT INTO users (id, email, plan) VALUES (${life.userId}, ${`${life.userId}@fixture.test`}, 'free')
  `;
  const { faults } = life;
  const names = life.chance(0.6) ? [...(life.pick(OPENINGS) ?? [])] : [];
  // Half of the lives with such a start end there: later turns can hide a wrong row.
  const more = names.length > 0 && life.chance(0.5) ? 0 : 8 + Math.floor(life.random() * 18);
  const steps = names.length + more;
  while (names.length < steps) names.push(life.pick(STEPS) ?? 'click');
  for (const name of names) {
    if (name === 'click') {
      await clickSome();
    } else if (name === 'busyClick') {
      await clickSome(true);
    } else if (name === 'deliver' || name === 'busyDeliver') {
      life.changesUnderway = name === 'busyDeliver' || life.chance(0.3);
      await deliverSome(life.chance(0.3) ? 3 : 1);
      life.changesUnderway = false;
    } else {
      life.happen(name);
    }
    expect(life.wrongs).toEqual([]);
    if (!life.hasOldPage) {
      expect(life.payable().length).toBeLessThan(2);
      const tooOld = Date.now() / 1000 - 31 * 60 - 5;
      expect(life.sessions.filter((one) => one.status === 'open' && one.created < tooOld)).toEqual(
        [],
      );
    }
  }

  life.faults = 0;
  for (let round = 0; life.events.length > 0; round += 1) {
    if (round > 200) throw new Error('Stripe would send these events for ever');
    await deliverSome(life.chance(0.3) ? 3 : 1);
  }

  expect(life.wrongs).toEqual([]);
  // Two subscriptions come only from a page that is older than this rule.
  if (!life.hasOldPage) expect(life.hadTwo).toBe(false);
  const row = await readRow();
  const { plans, strict } = verdict();
  expect(plans).toContain(row.plan);
  if (row.plan === 'pro') expect(['active', 'past_due']).toContain(subById(row.sub ?? '').status);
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
