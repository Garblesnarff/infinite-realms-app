/**
 * Billing Routes for Elysia
 *
 * Provides Stripe subscription management API endpoints:
 * - POST /v1/billing/create-checkout-session - Create Stripe Checkout session
 * - POST /v1/billing/webhook - Handle Stripe webhooks
 * - GET /v1/billing/subscription - Get current subscription status
 * - POST /v1/billing/portal-session - Create Stripe Customer Portal session
 *
 * Ported from /server/src/routes/v1/billing.ts
 */

import { Elysia, t } from 'elysia';
import Stripe from 'stripe';

import { planHasPaidFeatures } from '../../../../shared/plan-features.js';
import { sql } from '../../lib/db.js';
import { env } from '../../lib/env.js';
import { logger } from '../../lib/logger.js';
import { isPastDueWithinGrace, resolveEffectivePlan } from '../../lib/past-due-grace.js';
import { UserPlanCache } from '../../lib/user-plan-cache.js';
import { resolveUserPlanStrict } from '../../lib/user-plan.js';
import { requireUserAuth, resolveUser } from '../../middleware/require-user-auth.js';
import {
  claimStripeEvent,
  getPlanFromPriceId,
  insertStripeEvent,
  resolveAllowedPriceId,
  validateCheckoutUrl,
} from '../../services/stripe-checkout-security.js';

import type { TransactionSql } from 'postgres';

type UserRows = readonly Record<string, unknown>[];

/** The billing columns of a users row, and the version of the row they were read from. */
type BillingRow = {
  id: string;
  email: string | null;
  plan: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  subscription_status: string | null;
  version: string;
};

/** The one write of an event, decided from Stripe's answers and done with the event's claim. */
type BillingWrite = (tx: TransactionSql) => Promise<UserRows>;

/** The row changed after it was read, so Stripe's answer may be older than the row. Read both again. */
class RowMovedError extends Error {}
const MAX_READS = 5;

async function againWhenRowMoved<T>(run: () => Promise<T>): Promise<T> {
  for (let read = 1; ; read += 1) {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof RowMovedError) || read === MAX_READS) throw error;
    }
  }
}

// Initialize Stripe client (lazy - only if key is configured)
let stripe: Stripe | null = null;
function getStripe(): Stripe {
  if (!stripe) {
    if (!env.STRIPE_SECRET_KEY) {
      throw new Error('STRIPE_SECRET_KEY not configured');
    }
    stripe = new Stripe(env.STRIPE_SECRET_KEY, {
      apiVersion: '2024-06-20',
      // The library default is 80 s and a second try. A webhook is sent again, a person clicks again.
      timeout: 10_000,
      maxNetworkRetries: 0,
    });
  }
  return stripe;
}

// auth.ts caches the plan per user for 5 minutes; drop it whenever the webhook writes users.plan.
function invalidatePlanCache(rows: UserRows): void {
  for (const row of rows) UserPlanCache.delete(String(row.id));
}

const idOf = (ref: string | { id: string } | null | undefined): string | null =>
  typeof ref === 'string' ? ref : (ref?.id ?? null);

/** xmin is the transaction that wrote this version of the row: every UPDATE gives a new one. */
async function readRowOfCustomer(customerId: string): Promise<BillingRow | undefined> {
  const rows = await sql<BillingRow[]>`
    SELECT id, email, plan, stripe_customer_id, stripe_subscription_id, subscription_status,
      xmin::text AS version
    FROM users WHERE stripe_customer_id = ${customerId} LIMIT 1
  `;
  return rows[0];
}
async function readRowOfUser(userId: string): Promise<BillingRow | undefined> {
  const rows = await sql<BillingRow[]>`
    SELECT id, email, plan, stripe_customer_id, stripe_subscription_id, subscription_status,
      xmin::text AS version
    FROM users WHERE id = ${userId} LIMIT 1
  `;
  return rows[0];
}

/** Subscriptions of one customer that Stripe has not canceled. */
async function listSubscriptions(
  stripeClient: Stripe,
  customerId: string,
): Promise<Stripe.Subscription[]> {
  const { data } = await stripeClient.subscriptions.list({
    customer: customerId,
    limit: 100,
    expand: ['data.latest_invoice.payment_intent'],
  });
  return data;
}

type ChargeOwner = {
  row: BillingRow;
  customerId: string;
  subscriptionId: string;
  /** The person has this one next to the subscription that the row holds. */
  isExtra: boolean;
};

/**
 * Find the user whose CURRENT subscription the charge paid for (charge.invoice -> invoice.subscription
 * must equal users.stripe_subscription_id). The webhook of the payment can still be on its way: then
 * the row holds no subscription, or one that is over, and the subscription of the charge takes that
 * place (#2312). An extra one next to the subscription of the row is marked so. Anything else is
 * logged and ignored. The charge is re-read with the pinned client before calling this: webhook
 * payload shape follows the endpoint's API version.
 */
async function resolveChargeOwner(
  stripeClient: Stripe,
  charge: Stripe.Charge,
  eventId: string,
): Promise<ChargeOwner | null> {
  const chargeId = charge.id;
  const customerId = idOf(charge.customer);
  if (!customerId) {
    logger.error({ msg: 'STRIPE_CHARGE_CUSTOMER_UNRESOLVED', alert: true, eventId, chargeId });
    return null;
  }

  const invoice =
    typeof charge.invoice === 'string'
      ? await stripeClient.invoices.retrieve(charge.invoice)
      : charge.invoice;
  const chargeSubscriptionId = idOf(invoice?.subscription);

  const user = await readRowOfCustomer(customerId);
  if (!user) {
    logger.warn({ msg: 'STRIPE_CHARGE_USER_NOT_FOUND', eventId, chargeId, customerId });
    return null;
  }
  if (!chargeSubscriptionId) {
    if (user.stripe_subscription_id) {
      logger.warn({
        msg: 'STRIPE_CHARGE_NO_INVOICE_LINK',
        eventId,
        chargeId,
        userId: String(user.id),
      });
    }
    return null;
  }
  const place = await placeOf(stripeClient, chargeSubscriptionId, user);
  if (place !== 'current') {
    logger.info({
      msg: 'STRIPE_CHARGE_NOT_CURRENT_SUBSCRIPTION',
      eventId,
      chargeId,
      userId: String(user.id),
    });
    if (place === 'none') return null;
  }
  return {
    row: user,
    customerId,
    subscriptionId: chargeSubscriptionId,
    isExtra: place === 'extra',
  };
}

/** Where the subscription of a charge stands next to the one that the row holds. */
async function placeOf(
  stripeClient: Stripe,
  subscriptionId: string,
  row: BillingRow,
): Promise<'current' | 'extra' | 'none'> {
  const held = row.stripe_subscription_id;
  if (held === subscriptionId) return 'current';
  if (row.plan === 'tester' && !held) return 'none';
  const isOnTheBooks = async (id: string): Promise<boolean> =>
    ON_THE_BOOKS.has((await stripeClient.subscriptions.retrieve(id)).status);
  if (!(await isOnTheBooks(subscriptionId))) return 'none';
  return held && (await isOnTheBooks(held)) ? 'extra' : 'current';
}

// Cancel now (no period-end renewal). An already-canceled subscription is not an error.
async function cancelSubscription(stripeClient: Stripe, subscriptionId: string): Promise<void> {
  try {
    await stripeClient.subscriptions.cancel(subscriptionId);
  } catch (err) {
    const alreadyCanceled =
      (err as { code?: string }).code === 'resource_missing' ||
      (await stripeClient.subscriptions.retrieve(subscriptionId).catch(() => null))?.status ===
        'canceled';
    if (!alreadyCanceled) throw err;
    logger.info({ msg: 'STRIPE_SUBSCRIPTION_ALREADY_CANCELED', subscriptionId });
  }
}

/**
 * The plan ends with the subscription that was just canceled. When the person pays for another one,
 * the customer.subscription.deleted of that cancel moves the row on to it.
 */
const endPaidPlan =
  (owner: ChargeOwner, status: 'refunded' | 'disputed'): BillingWrite =>
  async (tx) => {
    const updated = await tx`
      UPDATE users
      SET plan = 'free', stripe_subscription_id = NULL, subscription_status = ${status},
        subscription_period_start = NULL, updated_at = NOW()
      WHERE id = ${owner.row.id}
        AND stripe_subscription_id IS NOT DISTINCT FROM ${owner.row.stripe_subscription_id}
      RETURNING id
    `;
    if (updated.length === 0) throw new RowMovedError();
    return updated;
  };

// Ends the 'disputed' hold: only a user still marked disputed on this subscription is touched.
const releaseDispute =
  (
    userId: string,
    subscriptionId: string,
    plan: string,
    status: string,
    periodStart: Date | null = null,
  ): BillingWrite =>
  async (tx) => tx`
    UPDATE users
    SET plan = ${plan}, subscription_status = ${status},
      subscription_period_start = ${periodStart}, updated_at = NOW()
    WHERE id = ${userId} AND stripe_subscription_id = ${subscriptionId} AND subscription_status = 'disputed'
    RETURNING id
  `;

/** A new version of the row with the same values: a write that was decided before it starts again. */
const touchRow =
  (row: BillingRow): BillingWrite =>
  async (tx) => {
    const updated = await tx`
      UPDATE users SET updated_at = NOW()
      WHERE id = ${row.id} AND xmin::text = ${row.version}
      RETURNING id
    `;
    if (updated.length === 0) throw new RowMovedError();
    return [];
  };

/** In these states a subscription charges now, or can charge again with no new Checkout. */
const ON_THE_BOOKS: ReadonlySet<string> = new Set([
  'active',
  'trialing',
  'past_due',
  'unpaid',
  'paused',
]);

/**
 * Period start of a Stripe subscription as a Date (or null if absent).
 */
function periodStartOf(subscription: Stripe.Subscription): Date | null {
  const start = subscription.current_period_start;
  return typeof start === 'number' && Number.isFinite(start) ? new Date(start * 1000) : null;
}

/**
 * The plan a subscription gives (#2312). Active is always paid; past_due keeps Legend for 21 days
 * from current_period_start of the unpaid period (server clock), after which it reads as free.
 * `pricePlan` is what its price would give.
 */
function planOf(subscription: Stripe.Subscription): {
  plan: string;
  pricePlan: string;
  priceId: string | undefined;
} {
  const priceId = subscription.items.data[0]?.price.id;
  const pricePlan = getPlanFromPriceId(priceId);
  const keepsPaid =
    subscription.status === 'active' ||
    (subscription.status === 'past_due' && isPastDueWithinGrace(subscription.current_period_start));
  return {
    plan: keepsPaid ? pricePlan : 'free',
    pricePlan,
    priceId,
  };
}

const isPaid = (subscription: Stripe.Subscription): boolean => planOf(subscription).plan !== 'free';

const findBestPaid = (subscriptions: Stripe.Subscription[]): Stripe.Subscription | undefined =>
  subscriptions.find((subscription) => subscription.status === 'active' && isPaid(subscription)) ??
  subscriptions.find(isPaid);

/** Somebody pays and no users row takes the plan. The throw undoes the claim, so Stripe sends it again. */
function raisePaidWithNoRow(fields: Record<string, unknown>): never {
  logger.error({
    msg: 'STRIPE_PAID_CUSTOMER_UNRESOLVED',
    alert: true,
    severity: 'critical',
    ...fields,
  });
  throw new Error('A paid subscription matched no users row');
}

/** Writes the subscription to the row, if the row is still the version that was read before Stripe. */
const writeSubscription =
  (row: BillingRow, customerId: string, subscription: Stripe.Subscription): BillingWrite =>
  async (tx) => {
    const updated = await tx`
      UPDATE users
      SET
        plan = ${planOf(subscription).plan},
        stripe_customer_id = ${customerId},
        stripe_subscription_id = ${subscription.id},
        subscription_status = ${subscription.status},
        subscription_period_start = ${periodStartOf(subscription)},
        updated_at = NOW()
      WHERE id = ${row.id} AND xmin::text = ${row.version}
      RETURNING id
    `;
    if (updated.length === 0) throw new RowMovedError();
    return updated;
  };

/**
 * The subscription the row must hold: an active paid one first, then a past_due paid one, then
 * any on the books. With two active paid ones the row keeps the one it holds.
 */
function chooseSubscription(
  heldId: string | null,
  subscriptions: Stripe.Subscription[],
): Stripe.Subscription | undefined {
  const heldFirst = [
    ...subscriptions.filter((subscription) => subscription.id === heldId),
    ...subscriptions.filter((subscription) => subscription.id !== heldId),
  ];
  return (
    heldFirst.find((subscription) => subscription.status === 'active' && isPaid(subscription)) ??
    heldFirst.find(isPaid) ??
    heldFirst.find((subscription) => ON_THE_BOOKS.has(subscription.status))
  );
}

/**
 * Decides the row from what Stripe says now, not from what the event said when it was sent. The row
 * was read before Stripe was asked, and the write fails if it changed since, so an older answer
 * never lands on top of a newer one. No connection is held while Stripe answers. #2312
 */
async function syncRow(
  stripeClient: Stripe,
  row: BillingRow,
  customerId: string,
  subscription: Stripe.Subscription,
): Promise<BillingWrite | null> {
  const heldId = row.stripe_subscription_id;
  const listed = await listSubscriptions(stripeClient, customerId);
  const all = [subscription, ...listed.filter((other) => other.id !== subscription.id)];
  // An open dispute stays free until charge.dispute.closed, while its subscription is on the books.
  const isHeld = all.some((one) => one.id === heldId && ON_THE_BOOKS.has(one.status));
  if (row.subscription_status === 'disputed' && isHeld) return null;

  const chosen = chooseSubscription(heldId, all);
  // Nothing to put on the row, and this event is not about the subscription that it holds.
  if (!chosen && heldId !== subscription.id) return null;
  // The row belongs to another customer id with a subscription of its own. Only a paid one replaces it.
  if (heldId && row.stripe_customer_id !== customerId && !(chosen && isPaid(chosen))) return null;
  return writeSubscription(row, customerId, chosen ?? subscription);
}

/** customer.subscription.updated and invoice.payment_failed: the row is found by the customer. */
async function syncCustomer(
  stripeClient: Stripe,
  customerId: string,
  subscriptionId: string,
  eventId: string,
): Promise<{ write: BillingWrite | null; subscription: Stripe.Subscription }> {
  const row = await readRowOfCustomer(customerId);
  const subscription = await stripeClient.subscriptions.retrieve(subscriptionId);
  if (!row) {
    if (isPaid(subscription)) raisePaidWithNoRow({ eventId, customerId, subscriptionId });
    return { write: null, subscription };
  }
  // A tester row is set by hand and holds no subscription (#2474).
  if (row.plan === 'tester' && !row.stripe_subscription_id) return { write: null, subscription };
  return { write: await syncRow(stripeClient, row, customerId, subscription), subscription };
}

/** False for a customer that was deleted at Stripe, or that this Stripe account never had. */
async function customerExists(stripeClient: Stripe, customerId: string): Promise<boolean> {
  try {
    return !(await stripeClient.customers.retrieve(customerId)).deleted;
  } catch (err) {
    if ((err as { code?: string }).code === 'resource_missing') return false;
    throw err;
  }
}

/**
 * Get or create Stripe customer for user. A stored customer that is gone at Stripe is replaced, but
 * not while the row holds a subscription: that link must not be lost.
 */
async function getOrCreateStripeCustomer(stripeClient: Stripe, row: BillingRow): Promise<string> {
  const stored = row.stripe_customer_id;
  if (stored && (row.stripe_subscription_id || (await customerExists(stripeClient, stored)))) {
    return stored;
  }

  // The access token carries no email (see `me` in trpc/routers/auth.ts), so it comes from the users
  // row. With none the field is left out: never send ''. #2312
  const minute = Math.floor(Date.now() / 60_000);
  const customer = await stripeClient.customers.create(
    {
      ...(row.email ? { email: row.email } : {}),
      metadata: {
        userId: row.id,
      },
    },
    {
      // Two first clicks in two tabs get the same customer. The key changes with the minute because
      // Stripe answers a used key with the saved reply for a day, a 500 too.
      idempotencyKey: `customer-${row.id}-${stored ?? 'first'}-${minute}`,
      maxNetworkRetries: 1,
    },
  );

  // The first of two writes wins, so both tabs go on with the customer that the row holds.
  await sql`
    UPDATE users
    SET stripe_customer_id = ${customer.id}, updated_at = NOW()
    WHERE id = ${row.id} AND stripe_customer_id IS NOT DISTINCT FROM ${stored}
  `;
  return (await readRowOfUser(row.id))?.stripe_customer_id ?? customer.id;
}

/** An unpaid Checkout from the last half hour is handed back instead of starting another (#1836). */
const OPEN_CHECKOUT_REUSE_SECONDS = 30 * 60;
/** Then Stripe closes the page. 30 minutes is the shortest life Stripe allows; the default is a day. */
const CHECKOUT_PAGE_SECONDS = 31 * 60;

/**
 * A Stripe subscription that is still on the books must not start a second Checkout.
 * canceled, refunded, and a first payment that never came (incomplete_expired) may buy again.
 * A pending Checkout has no subscription id; that case is the open-session reuse below.
 */
function subscriptionBlocksAnotherCheckout(subscriptionId: unknown, status: unknown): boolean {
  if (typeof subscriptionId !== 'string' || subscriptionId.length === 0) return false;
  const normalized = typeof status === 'string' ? status.toLowerCase() : '';
  return !['canceled', 'refunded', 'incomplete_expired'].includes(normalized);
}

/** What the person reads when a subscription is already there. Checkout would bill them twice. */
function secondCheckoutRefusal(status: string): { error: string; code: string } {
  if (status === 'past_due' || status === 'unpaid') {
    // The portal is where the card gets updated.
    return {
      error: 'Your last payment did not go through. Update it in the billing portal.',
      code: 'PAYMENT_PAST_DUE',
    };
  }
  if (status === 'incomplete') {
    return {
      error: 'Your payment is still on its way. Legend starts when it arrives.',
      code: 'PAYMENT_PROCESSING',
    };
  }
  return { error: 'You are already on Legend', code: 'ALREADY_LEGEND' };
}

/**
 * An incomplete subscription blocks a new Checkout only while its first payment is on the way. When
 * it waits for the person (a declined card, an open 3-D Secure step) Stripe does not charge it by
 * itself and drops it after 23 hours; blocking on it would lock out somebody who wants to pay.
 */
function firstPaymentIsOnItsWay(subscription: Stripe.Subscription): boolean {
  const invoice = subscription.latest_invoice;
  const payment = invoice && typeof invoice !== 'string' ? invoice.payment_intent : null;
  return (
    subscription.status === 'incomplete' &&
    payment !== null &&
    typeof payment !== 'string' &&
    (payment.status === 'processing' || payment.status === 'succeeded')
  );
}

/**
 * Asks Stripe, not our row, if this customer already has a subscription: the webhook of a payment
 * can be late. One that is on the books is written to the row, because the person has paid.
 * Returns its status, or null when a new Checkout may start. #2312
 */
async function adoptLiveSubscription(
  stripeClient: Stripe,
  userId: string,
  customerId: string,
): Promise<string | null> {
  return againWhenRowMoved(async () => {
    const row = await readRowOfUser(userId);
    if (!row) throw new Error('The users row is gone');
    // An open dispute stays as it is until charge.dispute.closed.
    if (row.subscription_status === 'disputed' && row.stripe_subscription_id) return 'disputed';
    const listed = await listSubscriptions(stripeClient, customerId);
    const live = chooseSubscription(row.stripe_subscription_id, listed);
    if (!live) return listed.some(firstPaymentIsOnItsWay) ? 'incomplete' : null;

    invalidatePlanCache(await sql.begin(writeSubscription(row, customerId, live)));
    logger.warn({
      msg: 'BILLING_ROW_REPAIRED_FROM_STRIPE',
      userId,
      subscriptionId: live.id,
      status: live.status,
      plan: planOf(live).plan,
    });
    return live.status;
  });
}

type CheckoutPage = { id: string; url: string | null; created: number };

async function listOpenPages(stripeClient: Stripe, customerId: string): Promise<CheckoutPage[]> {
  const { data } = await stripeClient.checkout.sessions.list({
    customer: customerId,
    status: 'open',
    limit: 100,
  });
  return data.filter((page) => page.status === 'open');
}

/** After this nobody can pay the page. Fails when somebody just did. */
async function closePage(stripeClient: Stripe, pageId: string): Promise<void> {
  try {
    await stripeClient.checkout.sessions.expire(pageId);
  } catch (err) {
    // Another click can have closed it first.
    if ((await stripeClient.checkout.sessions.retrieve(pageId)).status !== 'expired') throw err;
  }
}

/**
 * Hands out one Checkout page and closes every other one, so two pages cannot both be paid (#2312).
 *
 * The pages are listed before the subscriptions are: a page that is paid in between is either still
 * in the list, and then it cannot be closed and this fails, or its subscription is found. Two clicks
 * at the same moment can each make a page. Each one lists the pages again before it answers, so the
 * later one sees both, and all clicks keep the same one: the oldest.
 */
async function openOnePage(
  stripeClient: Stripe,
  userId: string,
  customerId: string,
  makePage: () => Promise<CheckoutPage>,
): Promise<{ page: CheckoutPage } | { liveStatus: string }> {
  let made: CheckoutPage | undefined;
  for (;;) {
    const listed = await listOpenPages(stripeClient, customerId);
    const open = made && !listed.some((page) => page.id === made?.id) ? [...listed, made] : listed;
    const liveStatus = await adoptLiveSubscription(stripeClient, userId, customerId);
    // The payment that is on its way can belong to an open page: leave the pages alone.
    if (liveStatus === 'incomplete') return { liveStatus };

    const cutoff = Math.floor(Date.now() / 1000) - OPEN_CHECKOUT_REUSE_SECONDS;
    const page = liveStatus
      ? undefined
      : open
          .filter(({ url, created }) => url && created >= cutoff)
          .sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : 1))[0];
    for (const other of open) {
      if (other.id !== page?.id) await closePage(stripeClient, other.id);
    }
    if (liveStatus) return { liveStatus };
    if (page) return { page };
    if (made) throw new Error('Stripe made a Checkout page that cannot be handed out');
    made = await makePage();
  }
}

/**
 * The day a canceled subscription ends, read from Stripe because no column holds it. The account page
 * works without it, so a slow or failed read only leaves the date out.
 */
async function readCancelDate(subscriptionId: string): Promise<string | null> {
  try {
    const subscription = await getStripe().subscriptions.retrieve(
      subscriptionId,
      {},
      { timeout: 3000, maxNetworkRetries: 0 },
    );
    const end =
      subscription.cancel_at ??
      (subscription.cancel_at_period_end ? subscription.current_period_end : null);
    return end ? new Date(end * 1000).toISOString() : null;
  } catch (err) {
    logger.warn({ msg: 'BILLING_CANCEL_DATE_UNAVAILABLE', subscriptionId, error: err });
    return null;
  }
}

/**
 * The day that his last subscription ended (#2393), read from Stripe for the same reason. The row
 * holds no subscription then, only the customer.
 */
async function readEndDate(customerId: string): Promise<string | null> {
  try {
    const { data } = await getStripe().subscriptions.list(
      { customer: customerId, status: 'canceled', limit: 100 },
      { timeout: 3000, maxNetworkRetries: 0 },
    );
    const end = Math.max(0, ...data.map((subscription) => subscription.ended_at ?? 0));
    return end ? new Date(end * 1000).toISOString() : null;
  } catch (err) {
    logger.warn({ msg: 'BILLING_END_DATE_UNAVAILABLE', error: err });
    return null;
  }
}

// The parent billingRoutes already prefixes /v1/billing. A prefix here is
// concatenated again, so the client path 404s (#1832).
const billingUserRoutes = new Elysia()
  .use(resolveUser)
  .use(requireUserAuth)

  /**
   * Create Stripe Checkout session
   * POST /v1/billing/create-checkout-session
   */
  .post(
    '/create-checkout-session',
    async ({ user, body, set }) => {
      try {
        let plan: string;
        try {
          plan = await resolveUserPlanStrict(user.userId);
        } catch (err) {
          logger.error({ msg: 'BILLING_CHECKOUT_PLAN_LOOKUP_ERROR', error: err });
          set.status = 503;
          return { error: 'Plan unavailable' };
        }
        // A paid account already has Legend. A second Checkout would start
        // another subscription (#1831).
        if (planHasPaidFeatures(plan)) {
          set.status = 409;
          return { error: 'You are already on Legend', code: 'ALREADY_LEGEND' };
        }

        let row: BillingRow | undefined;
        try {
          row = await readRowOfUser(user.userId);
        } catch (err) {
          logger.error({ msg: 'BILLING_CHECKOUT_SUBSCRIPTION_LOOKUP_ERROR', error: err });
          set.status = 503;
          return { error: 'Plan unavailable' };
        }
        // A payment with no users row has nowhere to land. The next verified sign-in makes the row.
        if (!row) {
          set.status = 409;
          return {
            error:
              'Your account is not ready for payment yet. Sign out, sign in again, and try once more. If that does not help, contact us.',
            code: 'ACCOUNT_NOT_READY',
          };
        }
        // past_due (and any non-canceled subscription) keeps stripe_subscription_id while the plan
        // column is free. A new Checkout would bill them twice (#1836). The row can be out of date,
        // so Stripe decides below, but it does not decide an open dispute, and without a customer it
        // cannot be asked.
        const status = row.subscription_status?.toLowerCase() ?? '';
        if (
          subscriptionBlocksAnotherCheckout(row.stripe_subscription_id, status) &&
          (status === 'disputed' || !row.stripe_customer_id)
        ) {
          set.status = 409;
          return secondCheckoutRefusal(status);
        }

        const stripeClient = getStripe();
        const { priceId, successUrl, cancelUrl } = body;

        // Use provided priceId or default from env
        const allowedPrice = resolveAllowedPriceId(priceId);
        if (!priceId && !env.STRIPE_PRICE_ID) {
          set.status = 503;
          return { error: 'Billing unavailable' };
        }
        if (!allowedPrice) {
          set.status = 400;
          return { error: 'Unknown billing price' };
        }

        let validatedSuccessUrl: string;
        let validatedCancelUrl: string;
        try {
          validatedSuccessUrl = validateCheckoutUrl(successUrl, '/app/account?success=true');
          validatedCancelUrl = validateCheckoutUrl(cancelUrl, '/app/account?canceled=true');
        } catch {
          set.status = 400;
          return { error: 'Invalid checkout redirect URL' };
        }

        // Get or create Stripe customer
        const customerId = await getOrCreateStripeCustomer(stripeClient, row);

        let madeId: string | undefined;
        const opened = await openOnePage(stripeClient, user.userId, customerId, async () => {
          const session = await stripeClient.checkout.sessions.create({
            mode: 'subscription',
            customer: customerId,
            line_items: [{ price: allowedPrice.priceId, quantity: 1 }],
            success_url: validatedSuccessUrl,
            cancel_url: validatedCancelUrl,
            expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_PAGE_SECONDS,
            allow_promotion_codes: true,
            metadata: {
              userId: user.userId,
            },
          });
          madeId = session.id;
          return session;
        });
        if ('liveStatus' in opened) {
          set.status = 409;
          return secondCheckoutRefusal(opened.liveStatus);
        }

        const { id, url } = opened.page;
        logger.info({
          msg: id === madeId ? 'BILLING_CHECKOUT_CREATED' : 'BILLING_CHECKOUT_REUSED',
          userId: user.userId,
          sessionId: id,
        });
        return { id, url };
      } catch (err) {
        logger.error({ msg: 'BILLING_CHECKOUT_ERROR', error: err });
        set.status = 500;
        return { error: 'Failed to create checkout session' };
      }
    },
    {
      body: t.Object({
        priceId: t.Optional(t.String()),
        successUrl: t.Optional(t.String()),
        cancelUrl: t.Optional(t.String()),
      }),
    },
  )

  /**
   * Get current subscription status
   * GET /v1/billing/subscription
   */
  .get('/subscription', async ({ user, set }) => {
    try {
      // Get user's subscription info from database
      const rows = await sql`
        SELECT plan, stripe_customer_id, stripe_subscription_id, subscription_status,
          subscription_period_start
        FROM users
        WHERE id = ${user.userId}
        LIMIT 1
      `;

      const userData = rows?.[0];
      const effectivePlan = resolveEffectivePlan(
        userData?.plan,
        userData?.subscription_status,
        userData?.subscription_period_start,
      );

      return {
        plan: effectivePlan,
        stripeCustomerId: userData?.stripe_customer_id || null,
        subscriptionId: userData?.stripe_subscription_id || null,
        status: userData?.subscription_status || (effectivePlan === 'free' ? 'none' : 'active'),
        cancelAt:
          userData?.stripe_subscription_id && planHasPaidFeatures(effectivePlan)
            ? await readCancelDate(userData.stripe_subscription_id)
            : null,
        endedAt:
          userData?.stripe_customer_id &&
          !userData.stripe_subscription_id &&
          ['canceled', 'refunded'].includes(userData.subscription_status)
            ? await readEndDate(userData.stripe_customer_id)
            : null,
      };
    } catch (err) {
      logger.error({ msg: 'BILLING_SUBSCRIPTION_ERROR', error: err });
      set.status = 500;
      return { error: 'Failed to fetch subscription status' };
    }
  })

  /**
   * Create Stripe Customer Portal session
   * POST /v1/billing/portal-session
   */
  .post('/portal-session', async ({ user, set }) => {
    try {
      const stripeClient = getStripe();

      // Get user's Stripe customer ID
      const rows = await sql`
        SELECT stripe_customer_id FROM users WHERE id = ${user.userId} LIMIT 1
      `;

      const customerId = rows?.[0]?.stripe_customer_id;
      if (!customerId) {
        set.status = 400;
        return { error: 'No subscription found' };
      }

      // Create portal session
      const portalSession = await stripeClient.billingPortal.sessions.create({
        customer: customerId,
        return_url: `${process.env.APP_ORIGIN || 'https://infiniterealms.app'}/app/account`,
      });

      logger.info({
        msg: 'BILLING_PORTAL_CREATED',
        userId: user.userId,
      });

      return { url: portalSession.url };
    } catch (err) {
      logger.error({ msg: 'BILLING_PORTAL_ERROR', error: err });
      set.status = 500;
      return { error: 'Failed to create portal session' };
    }
  });

/**
 * Stripe calls the webhook without a user token; the handler verifies the signature instead.
 */
export const billingRoutes = new Elysia({ prefix: '/v1/billing' })
  .use(billingUserRoutes)

  /**
   * Stripe Webhook Handler
   * POST /v1/billing/webhook
   *
   * Note: This endpoint must receive raw body for signature verification.
   * Elysia handles this correctly when we access request.text() directly.
   */
  .post('/webhook', async ({ request, set }) => {
    try {
      const stripeClient = getStripe();
      const webhookSecret = env.STRIPE_WEBHOOK_SECRET;

      if (!webhookSecret) {
        logger.error({ msg: 'STRIPE_WEBHOOK_SECRET not configured' });
        set.status = 500;
        return { error: 'Internal server error' };
      }

      const signature = request.headers.get('stripe-signature');
      if (!signature) {
        set.status = 400;
        return { error: 'Missing stripe-signature header' };
      }

      // Get raw body for signature verification
      const rawBody = await request.text();

      let event: Stripe.Event;
      try {
        // Use async version for Bun compatibility
        event = await stripeClient.webhooks.constructEventAsync(rawBody, signature, webhookSecret);
      } catch (err: any) {
        logger.error({ msg: 'WEBHOOK_SIGNATURE_FAILED', error: err.message });
        set.status = 400;
        return { error: 'Invalid webhook signature' };
      }

      logger.info({
        msg: 'STRIPE_WEBHOOK_RECEIVED',
        type: event.type,
        eventId: event.id,
      });

      const duplicate = (): { received: true; duplicate: true } => {
        logger.info({ msg: 'STRIPE_WEBHOOK_DUPLICATE', eventId: event.id, type: event.type });
        return { received: true, duplicate: true };
      };
      const done =
        await sql`SELECT event_id FROM processed_stripe_events WHERE event_id = ${event.id}`;
      if (done.length > 0) return duplicate();

      // Asks Stripe and returns the one write of the event. No transaction is open here, so a slow
      // Stripe holds no database connection. It can run again, so it must be safe to repeat.
      const decide = async (): Promise<BillingWrite | null> => {
        let write: BillingWrite | null = null;
        switch (event.type) {
          case 'checkout.session.completed': {
            const session = event.data.object as Stripe.Checkout.Session;
            let userId = session.metadata?.userId;
            const customerId = session.customer as string;
            const subscriptionId = session.subscription as string;

            if (!userId) {
              const email = session.customer_details?.email || session.customer_email;
              if (email) {
                const matches =
                  await sql`SELECT id FROM users WHERE lower(email) = lower(${email}) LIMIT 2`;
                if (matches.length === 1) userId = String(matches[0].id);
              }
            }

            if (userId) {
              // The session payload carries no price, so read the purchased price off the
              // subscription (same pattern as charge.dispute.closed). #848
              const row = await readRowOfUser(userId);
              const subscription = await stripeClient.subscriptions.retrieve(subscriptionId);
              // A late event for a subscription that is over grants nothing and takes nothing.
              if (
                subscription.status === 'canceled' ||
                subscription.status === 'incomplete_expired'
              ) {
                logger.info({ msg: 'STRIPE_CHECKOUT_SUBSCRIPTION_ENDED', userId, subscriptionId });
                break;
              }
              if (!row)
                raisePaidWithNoRow({ eventId: event.id, userId, customerId, subscriptionId });

              const { plan, pricePlan, priceId } = planOf(subscription);
              if (pricePlan === 'free') {
                logger.warn({
                  msg: 'STRIPE_CHECKOUT_UNKNOWN_PRICE',
                  eventId: event.id,
                  userId,
                  subscriptionId,
                  priceId,
                });
              }

              // Update user with subscription info
              write = await syncRow(stripeClient, row, customerId, subscription);

              logger.info({
                msg: 'SUBSCRIPTION_ACTIVATED',
                userId,
                subscriptionId,
                plan,
              });

              // Log conversion event for analytics
              logger.info({
                msg: 'ANALYTICS_CONVERSION',
                event: 'checkout_completed',
                userId,
                customerId,
                subscriptionId,
                amountTotal: session.amount_total,
                currency: session.currency,
              });
            } else {
              logger.error({
                msg: 'STRIPE_PAID_CUSTOMER_UNRESOLVED',
                alert: true,
                severity: 'critical',
                eventId: event.id,
                sessionId: session.id,
                customerId,
                subscriptionId,
                amountTotal: session.amount_total,
                currency: session.currency,
              });
            }
            break;
          }

          case 'customer.subscription.updated': {
            const subscription = event.data.object as Stripe.Subscription;
            const customerId = subscription.customer as string;
            const synced = await syncCustomer(stripeClient, customerId, subscription.id, event.id);
            write = synced.write;
            const { status } = synced.subscription;
            const { plan, priceId } = planOf(synced.subscription);

            logger.info({
              msg: 'SUBSCRIPTION_UPDATED',
              customerId,
              status,
              plan,
            });

            // Log analytics event for plan changes
            logger.info({
              msg: 'ANALYTICS_SUBSCRIPTION',
              event: 'subscription_updated',
              customerId,
              status,
              plan,
              priceId,
            });
            break;
          }

          case 'customer.subscription.deleted': {
            const subscription = event.data.object as Stripe.Subscription;
            const customerId = subscription.customer as string;

            // The person can pay for another subscription: then the row moves on to that one (#2312).
            const row = await readRowOfCustomer(customerId);
            const heldId = row?.stripe_subscription_id ?? null;
            const next =
              row && row.plan !== 'tester' && (heldId === null || heldId === subscription.id)
                ? findBestPaid(await listSubscriptions(stripeClient, customerId))
                : undefined;

            // Else downgrade user to free, but not when the row holds another subscription.
            const downgrade: BillingWrite = async (tx) => tx`
              UPDATE users
              SET
                plan = 'free',
                stripe_subscription_id = NULL,
                subscription_period_start = NULL,
                subscription_status = CASE
                  WHEN subscription_status = 'refunded' THEN 'refunded'
                  WHEN subscription_status = 'disputed' AND stripe_subscription_id IS NULL THEN 'disputed'
                  ELSE 'canceled'
                END,
                updated_at = NOW()
              WHERE stripe_customer_id = ${customerId}
                AND (stripe_subscription_id = ${subscription.id} OR stripe_subscription_id IS NULL)
                AND (plan IS DISTINCT FROM 'tester' OR stripe_subscription_id IS NOT NULL)
              RETURNING id
            `;
            write = row && next ? writeSubscription(row, customerId, next) : downgrade;

            logger.info({
              msg: 'SUBSCRIPTION_CANCELED',
              customerId,
            });

            // Log churn event for analytics
            logger.info({
              msg: 'ANALYTICS_CHURN',
              event: 'subscription_canceled',
              customerId,
            });
            break;
          }

          case 'invoice.payment_failed': {
            // Re-read: the subscription's place in the payload follows the endpoint's API version.
            const invoice = await stripeClient.invoices.retrieve(
              (event.data.object as Stripe.Invoice).id,
            );
            const customerId = idOf(invoice.customer);
            const subscriptionId = idOf(invoice.subscription);

            // Usually past_due by now; still active when the card went through in the meantime.
            if (customerId && subscriptionId) {
              ({ write } = await syncCustomer(stripeClient, customerId, subscriptionId, event.id));
            }

            logger.warn({
              msg: 'PAYMENT_FAILED',
              customerId,
            });

            // Log payment failure for analytics
            logger.info({
              msg: 'ANALYTICS_PAYMENT',
              event: 'payment_failed',
              customerId,
              invoiceId: invoice.id,
              amountDue: invoice.amount_due,
              currency: invoice.currency,
            });
            break;
          }

          case 'charge.refunded': {
            // Read refunded/customer/invoice from the pinned client, not the payload.
            const charge = await stripeClient.charges.retrieve(
              (event.data.object as Stripe.Charge).id,
            );
            if (!charge.refunded) {
              logger.info({ msg: 'CHARGE_PARTIALLY_REFUNDED', chargeId: charge.id });
              break;
            }
            const owner = await resolveChargeOwner(stripeClient, charge, event.id);
            if (!owner) break;

            await cancelSubscription(stripeClient, owner.subscriptionId);
            // The row holds another subscription, and that one goes on.
            if (owner.isExtra) break;
            write = endPaidPlan(owner, 'refunded');
            logger.info({
              msg: 'CHARGE_REFUNDED_DOWNGRADE',
              userId: owner.row.id,
              chargeId: charge.id,
            });
            break;
          }

          case 'charge.dispute.created': {
            const dispute = event.data.object as Stripe.Dispute;
            const charge = await stripeClient.charges.retrieve(idOf(dispute.charge) as string);
            const owner = await resolveChargeOwner(stripeClient, charge, event.id);
            if (!owner || owner.isExtra) break;

            // Re-read: events can arrive out of order, and an inquiry (warning_*) is not a chargeback.
            // This read comes after the read of the row: a dispute that is closed later than this
            // changes the row, and then the write below fails and all is read again (#2312).
            const current = await stripeClient.disputes.retrieve(dispute.id);
            if (current.status !== 'needs_response' && current.status !== 'under_review') {
              logger.info({
                msg: 'DISPUTE_CREATED_NO_DOWNGRADE',
                disputeId: dispute.id,
                status: current.status,
              });
              break;
            }

            // Subscription stays on file so a won dispute can restore the plan.
            write = async (tx) => {
              const updated = await tx`
                UPDATE users
                SET plan = 'free', stripe_subscription_id = ${owner.subscriptionId},
                  subscription_status = 'disputed', updated_at = NOW()
                WHERE id = ${owner.row.id} AND xmin::text = ${owner.row.version}
                RETURNING id
              `;
              if (updated.length === 0) throw new RowMovedError();
              return updated;
            };
            logger.warn({
              msg: 'CHARGE_DISPUTED_DOWNGRADE',
              userId: owner.row.id,
              disputeId: dispute.id,
            });
            break;
          }

          case 'charge.dispute.closed': {
            const dispute = event.data.object as Stripe.Dispute;
            const won = dispute.status === 'won' || dispute.status === 'warning_closed';
            if (!won && dispute.status !== 'lost') {
              logger.info({
                msg: 'DISPUTE_CLOSED_NO_ACTION',
                disputeId: dispute.id,
                status: dispute.status,
              });
              break;
            }
            const charge = await stripeClient.charges.retrieve(idOf(dispute.charge) as string);
            const owner = await resolveChargeOwner(stripeClient, charge, event.id);
            if (!owner) break;

            if (!won) {
              await cancelSubscription(stripeClient, owner.subscriptionId);
              // The row holds another subscription, and that one goes on.
              if (owner.isExtra) break;
              write = endPaidPlan(owner, 'disputed');
              logger.warn({
                msg: 'DISPUTE_LOST_DOWNGRADE',
                userId: owner.row.id,
                disputeId: dispute.id,
              });
              break;
            }

            if (owner.isExtra) break;

            // The first event of this dispute can still be on its way to the row.
            if (owner.row.subscription_status !== 'disputed') {
              write = touchRow(owner.row);
              break;
            }

            // Whatever Stripe says, the 'disputed' hold ends here so renewals can set the plan again.
            const subscription = await stripeClient.subscriptions.retrieve(owner.subscriptionId);
            const priceId = subscription.items.data[0]?.price.id;
            const plan = getPlanFromPriceId(priceId);
            if (subscription.status !== 'active' || plan === 'free') {
              logger.warn({
                msg:
                  subscription.status !== 'active'
                    ? 'DISPUTE_WON_SUBSCRIPTION_INACTIVE'
                    : 'DISPUTE_WON_UNKNOWN_PRICE',
                userId: owner.row.id,
                disputeId: dispute.id,
                status: subscription.status,
                priceId,
              });
              // Another subscription that is paid takes over from the one that is not active.
              const other = findBestPaid(
                (await listSubscriptions(stripeClient, owner.customerId)).filter(
                  (sub) => sub.id !== subscription.id,
                ),
              );
              write = other
                ? writeSubscription(owner.row, owner.customerId, other)
                : releaseDispute(
                    owner.row.id,
                    owner.subscriptionId,
                    planOf(subscription).plan,
                    subscription.status,
                    periodStartOf(subscription),
                  );
              break;
            }
            write = releaseDispute(
              owner.row.id,
              owner.subscriptionId,
              plan,
              'active',
              periodStartOf(subscription),
            );
            logger.info({
              msg: 'DISPUTE_WON_RESTORED',
              userId: owner.row.id,
              disputeId: dispute.id,
            });
            break;
          }

          default:
            logger.info({ msg: 'UNHANDLED_WEBHOOK_EVENT', type: event.type });
        }

        return write;
      };

      // The claim and the write are one transaction: a process that dies in between leaves neither,
      // and Stripe's retry does the work. A second delivery at the same moment waits on the claim and
      // then reads it as a duplicate. The cache is dropped after the commit; before it, another
      // request could read the old plan and cache it again. #2312
      const changedUsers = await againWhenRowMoved(async () => {
        const write = await decide();
        return sql.begin(async (tx) => {
          await tx`SET LOCAL lock_timeout = '5s'`;
          if (!(await claimStripeEvent(event.id, event.type, insertStripeEvent(tx)))) return null;
          return write ? write(tx) : [];
        });
      });
      if (!changedUsers) return duplicate();
      invalidatePlanCache(changedUsers);
      return { received: true };
    } catch (err) {
      logger.error({ msg: 'WEBHOOK_ERROR', error: err });
      set.status = 500;
      return { error: 'Webhook handler failed' };
    }
  });
