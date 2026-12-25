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

// Initialize Stripe client (lazy - only if key is configured)
let stripe: Stripe | null = null;
function getStripe(): Stripe {
  if (!stripe) {
    if (!env.STRIPE_SECRET_KEY) {
      throw new Error('STRIPE_SECRET_KEY not configured');
    }
    stripe = new Stripe(env.STRIPE_SECRET_KEY, {
      apiVersion: '2024-06-20',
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

/**
 * Find the user whose CURRENT subscription the charge paid for (charge.invoice -> invoice.subscription
 * must equal users.stripe_subscription_id). Anything else is logged and ignored. The charge is re-read
 * with the pinned client before calling this: webhook payload shape follows the endpoint's API version.
 */
async function resolveChargeOwner(
  tx: TransactionSql,
  stripeClient: Stripe,
  charge: Stripe.Charge,
  eventId: string,
): Promise<{ userId: string; subscriptionId: string } | null> {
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

  const rows =
    await tx`SELECT id, stripe_subscription_id FROM users WHERE stripe_customer_id = ${customerId} LIMIT 1`;
  const user = rows[0];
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
  if (chargeSubscriptionId !== user.stripe_subscription_id) {
    logger.info({
      msg: 'STRIPE_CHARGE_NOT_CURRENT_SUBSCRIPTION',
      eventId,
      chargeId,
      userId: String(user.id),
    });
    return null;
  }
  return { userId: String(user.id), subscriptionId: chargeSubscriptionId };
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

async function endPaidPlan(
  tx: TransactionSql,
  userId: string,
  subscriptionId: string,
  status: 'refunded' | 'disputed',
): Promise<UserRows> {
  return tx`
    UPDATE users
    SET plan = 'free', stripe_subscription_id = NULL, subscription_status = ${status}, updated_at = NOW()
    WHERE id = ${userId} AND stripe_subscription_id = ${subscriptionId}
    RETURNING id
  `;
}

// Ends the 'disputed' hold: only a user still marked disputed on this subscription is touched.
async function releaseDispute(
  tx: TransactionSql,
  userId: string,
  subscriptionId: string,
  plan: string,
  status: string,
): Promise<UserRows> {
  return tx`
    UPDATE users
    SET plan = ${plan}, subscription_status = ${status}, updated_at = NOW()
    WHERE id = ${userId} AND stripe_subscription_id = ${subscriptionId} AND subscription_status = 'disputed'
    RETURNING id
  `;
}

/** In these states a subscription charges now, or can charge again with no new Checkout. */
const ON_THE_BOOKS: ReadonlySet<string> = new Set([
  'active',
  'trialing',
  'past_due',
  'unpaid',
  'paused',
]);

/**
 * Work on one customer runs one at a time, from the read at Stripe to the commit, so an older read
 * never lands on top of a newer one. The lock ends with the transaction.
 */
async function lockBilling(tx: TransactionSql, id: string): Promise<void> {
  await tx`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
}

/** The plan a subscription gives. Only an active one is paid; `pricePlan` is what its price would give. */
function planOf(subscription: Stripe.Subscription): {
  plan: string;
  pricePlan: string;
  priceId: string | undefined;
} {
  const priceId = subscription.items.data[0]?.price.id;
  const pricePlan = getPlanFromPriceId(priceId);
  return { plan: subscription.status === 'active' ? pricePlan : 'free', pricePlan, priceId };
}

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

/**
 * Writes what Stripe says about the subscription now, not what the event said when it was sent. The
 * row must hold this subscription, or hold none while this one is on the books. An open dispute
 * stays free until charge.dispute.closed. #2312
 */
async function syncSubscription(
  tx: TransactionSql,
  stripeClient: Stripe,
  customerId: string,
  subscriptionId: string,
  eventId: string,
): Promise<{ updated: UserRows; status: string; plan: string; priceId: string | undefined }> {
  await lockBilling(tx, customerId);
  const subscription = await stripeClient.subscriptions.retrieve(subscriptionId);
  const { status } = subscription;
  const { plan, priceId } = planOf(subscription);
  const updated = await tx`
    UPDATE users
    SET
      plan = ${plan},
      stripe_subscription_id = ${subscriptionId},
      subscription_status = ${status},
      updated_at = NOW()
    WHERE stripe_customer_id = ${customerId}
      AND (
        stripe_subscription_id = ${subscriptionId}
        OR (stripe_subscription_id IS NULL AND ${ON_THE_BOOKS.has(status)})
      )
      AND subscription_status IS DISTINCT FROM 'disputed'
      AND (plan IS DISTINCT FROM 'tester' OR stripe_subscription_id IS NOT NULL)
    RETURNING id
  `;
  if (updated.length === 0 && plan !== 'free') {
    const known = await tx`SELECT id FROM users WHERE stripe_customer_id = ${customerId} LIMIT 1`;
    if (known.length === 0) raisePaidWithNoRow({ eventId, customerId, subscriptionId });
  }
  return { updated, status, plan, priceId };
}

/**
 * Get or create Stripe customer for user
 */
async function getOrCreateStripeCustomer(stripeClient: Stripe, userId: string): Promise<string> {
  return sql.begin(async (tx) => {
    // Two first clicks in two tabs: the second waits here and then reads the customer of the first.
    await lockBilling(tx, userId);
    // Check if user already has a Stripe customer ID
    const rows = await tx`
      SELECT stripe_customer_id, email FROM users WHERE id = ${userId} LIMIT 1
    `;

    if (rows?.[0]?.stripe_customer_id) {
      return rows[0].stripe_customer_id;
    }

    // Create new Stripe customer. The access token carries no email (see `me` in trpc/routers/auth.ts),
    // so it comes from the users row. With none the field is left out: never send ''. #2312
    const email = rows?.[0]?.email;
    const customer = await stripeClient.customers.create({
      ...(email ? { email: String(email) } : {}),
      metadata: {
        userId,
      },
    });

    // Save customer ID to database
    await tx`
      UPDATE users
      SET stripe_customer_id = ${customer.id}, updated_at = NOW()
      WHERE id = ${userId}
    `;

    return customer.id;
  });
}

/** An unpaid Checkout from the last half hour is handed back instead of starting another (#1836). */
const OPEN_CHECKOUT_REUSE_SECONDS = 30 * 60;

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
  const { status, updated } = await sql.begin(async (tx) => {
    await lockBilling(tx, customerId);
    const { data } = await stripeClient.subscriptions.list({
      customer: customerId,
      limit: 100,
      expand: ['data.latest_invoice.payment_intent'],
    });
    const live =
      data.find((subscription) => planOf(subscription).plan !== 'free') ??
      data.find((subscription) => ON_THE_BOOKS.has(subscription.status));
    if (!live) {
      return { status: data.some(firstPaymentIsOnItsWay) ? 'incomplete' : null, updated: [] };
    }
    const { plan } = planOf(live);
    const rows = await tx`
      UPDATE users
      SET
        plan = ${plan},
        stripe_subscription_id = ${live.id},
        subscription_status = ${live.status},
        updated_at = NOW()
      WHERE id = ${userId}
      RETURNING id
    `;
    logger.warn({
      msg: 'BILLING_ROW_REPAIRED_FROM_STRIPE',
      userId,
      subscriptionId: live.id,
      status: live.status,
      plan,
    });
    return { status: live.status, updated: [...rows] };
  });
  invalidatePlanCache(updated);
  return status;
}

async function findReusableCheckout(
  stripeClient: Stripe,
  customerId: string,
): Promise<{ id: string; url: string } | null> {
  const listed = await stripeClient.checkout.sessions.list({
    customer: customerId,
    status: 'open',
    limit: 10,
  });
  const cutoff = Math.floor(Date.now() / 1000) - OPEN_CHECKOUT_REUSE_SECONDS;
  const reusable = listed.data
    .filter(
      (session) =>
        session.status === 'open' &&
        session.created >= cutoff &&
        typeof session.url === 'string' &&
        session.url.length > 0,
    )
    .sort((a, b) => b.created - a.created)[0];
  if (!reusable?.url) return null;
  return { id: reusable.id, url: reusable.url };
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

        // past_due (and any non-canceled subscription) keeps stripe_subscription_id
        // while the plan column is free. A new Checkout would bill them twice (#1836).
        let subscriptionId: unknown;
        let subscriptionStatus: unknown;
        try {
          const rows = await sql`
            SELECT stripe_subscription_id, subscription_status
            FROM users
            WHERE id = ${user.userId}
            LIMIT 1
          `;
          // A payment with no users row has nowhere to land. The next verified sign-in makes the row.
          if (!rows?.[0]) {
            set.status = 409;
            return {
              error:
                'Your account is not ready for payment yet. Sign out, sign in again, and try once more. If that does not help, contact us.',
              code: 'ACCOUNT_NOT_READY',
            };
          }
          subscriptionId = rows?.[0]?.stripe_subscription_id;
          subscriptionStatus = rows?.[0]?.subscription_status;
        } catch (err) {
          logger.error({ msg: 'BILLING_CHECKOUT_SUBSCRIPTION_LOOKUP_ERROR', error: err });
          set.status = 503;
          return { error: 'Plan unavailable' };
        }
        if (subscriptionBlocksAnotherCheckout(subscriptionId, subscriptionStatus)) {
          set.status = 409;
          return secondCheckoutRefusal(String(subscriptionStatus ?? '').toLowerCase());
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
        const customerId = await getOrCreateStripeCustomer(stripeClient, user.userId);

        const liveStatus = await adoptLiveSubscription(stripeClient, user.userId, customerId);
        if (liveStatus) {
          set.status = 409;
          return secondCheckoutRefusal(liveStatus);
        }

        const reused = await findReusableCheckout(stripeClient, customerId);
        if (reused) {
          logger.info({
            msg: 'BILLING_CHECKOUT_REUSED',
            userId: user.userId,
            sessionId: reused.id,
          });
          return reused;
        }

        // Create checkout session
        const session = await stripeClient.checkout.sessions.create({
          mode: 'subscription',
          customer: customerId,
          line_items: [{ price: allowedPrice.priceId, quantity: 1 }],
          success_url: validatedSuccessUrl,
          cancel_url: validatedCancelUrl,
          allow_promotion_codes: true,
          metadata: {
            userId: user.userId,
          },
        });

        logger.info({
          msg: 'BILLING_CHECKOUT_CREATED',
          userId: user.userId,
          sessionId: session.id,
        });

        return { id: session.id, url: session.url };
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
        SELECT plan, stripe_customer_id, stripe_subscription_id, subscription_status
        FROM users
        WHERE id = ${user.userId}
        LIMIT 1
      `;

      const userData = rows?.[0];

      return {
        plan: userData?.plan || 'free',
        stripeCustomerId: userData?.stripe_customer_id || null,
        subscriptionId: userData?.stripe_subscription_id || null,
        status: userData?.subscription_status || (userData?.plan === 'free' ? 'none' : 'active'),
        cancelAt:
          userData?.stripe_subscription_id && planHasPaidFeatures(userData.plan)
            ? await readCancelDate(userData.stripe_subscription_id)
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

      // The claim and the event's write are one transaction: a process that dies in between leaves
      // neither, and Stripe's retry does the work. A second delivery at the same moment waits on the
      // claim and then reads it as a duplicate. The cache is dropped after the commit; before it,
      // another request could read the old plan and cache it again. #2312
      const changedUsers: Record<string, unknown>[] = [];
      const reply = await sql.begin(async (tx) => {
        if (!(await claimStripeEvent(event.id, event.type, insertStripeEvent(tx)))) {
          logger.info({ msg: 'STRIPE_WEBHOOK_DUPLICATE', eventId: event.id, type: event.type });
          return { received: true, duplicate: true };
        }

        // Handle events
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
                  await tx`SELECT id FROM users WHERE lower(email) = lower(${email}) LIMIT 2`;
                if (matches.length === 1) userId = String(matches[0].id);
              }
            }

            if (userId) {
              // The session payload carries no price, so read the purchased price off the
              // subscription (same pattern as charge.dispute.closed). #848
              await lockBilling(tx, customerId);
              const subscription = subscriptionId
                ? await stripeClient.subscriptions.retrieve(subscriptionId)
                : null;
              const status = subscription?.status ?? 'active';
              // A late event for a subscription that is over grants nothing and takes nothing.
              if (status === 'canceled' || status === 'incomplete_expired') {
                logger.info({ msg: 'STRIPE_CHECKOUT_SUBSCRIPTION_ENDED', userId, subscriptionId });
                break;
              }
              const { plan, pricePlan, priceId } = subscription
                ? planOf(subscription)
                : { plan: 'free', pricePlan: 'free', priceId: undefined };
              if (subscriptionId && pricePlan === 'free') {
                logger.warn({
                  msg: 'STRIPE_CHECKOUT_UNKNOWN_PRICE',
                  eventId: event.id,
                  userId,
                  subscriptionId,
                  priceId,
                });
              }

              // Update user with subscription info
              const updated = await tx`
                UPDATE users
                SET
                  plan = ${plan},
                  stripe_customer_id = ${customerId},
                  stripe_subscription_id = ${subscriptionId},
                  subscription_status = ${status},
                  updated_at = NOW()
                WHERE id = ${userId}
                RETURNING id
              `;
              if (updated.length === 0) {
                raisePaidWithNoRow({ eventId: event.id, userId, customerId, subscriptionId });
              }
              changedUsers.push(...updated);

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
                customerEmail: session.customer_details?.email || session.customer_email || null,
                amountTotal: session.amount_total,
                currency: session.currency,
              });
            }
            break;
          }

          case 'customer.subscription.updated': {
            const subscription = event.data.object as Stripe.Subscription;
            const customerId = subscription.customer as string;
            const { updated, status, plan, priceId } = await syncSubscription(
              tx,
              stripeClient,
              customerId,
              subscription.id,
              event.id,
            );
            changedUsers.push(...updated);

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

            // Downgrade user to free, but not when the row holds another subscription (#2312).
            await lockBilling(tx, customerId);
            const updated = await tx`
              UPDATE users
              SET
                plan = 'free',
                stripe_subscription_id = NULL,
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
            changedUsers.push(...updated);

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
              const { updated } = await syncSubscription(
                tx,
                stripeClient,
                customerId,
                subscriptionId,
                event.id,
              );
              changedUsers.push(...updated);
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
            const owner = await resolveChargeOwner(tx, stripeClient, charge, event.id);
            if (!owner) break;

            await cancelSubscription(stripeClient, owner.subscriptionId);
            changedUsers.push(
              ...(await endPaidPlan(tx, owner.userId, owner.subscriptionId, 'refunded')),
            );
            logger.info({
              msg: 'CHARGE_REFUNDED_DOWNGRADE',
              userId: owner.userId,
              chargeId: charge.id,
            });
            break;
          }

          case 'charge.dispute.created': {
            const dispute = event.data.object as Stripe.Dispute;
            // Re-read: events can arrive out of order, and an inquiry (warning_*) is not a chargeback.
            const current = await stripeClient.disputes.retrieve(dispute.id);
            if (current.status !== 'needs_response' && current.status !== 'under_review') {
              logger.info({
                msg: 'DISPUTE_CREATED_NO_DOWNGRADE',
                disputeId: dispute.id,
                status: current.status,
              });
              break;
            }
            const charge = await stripeClient.charges.retrieve(idOf(dispute.charge) as string);
            const owner = await resolveChargeOwner(tx, stripeClient, charge, event.id);
            if (!owner) break;

            // Subscription stays on file so a won dispute can restore the plan.
            const updated = await tx`
              UPDATE users
              SET plan = 'free', subscription_status = 'disputed', updated_at = NOW()
              WHERE id = ${owner.userId} AND stripe_subscription_id = ${owner.subscriptionId}
              RETURNING id
            `;
            changedUsers.push(...updated);
            logger.warn({
              msg: 'CHARGE_DISPUTED_DOWNGRADE',
              userId: owner.userId,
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
            const owner = await resolveChargeOwner(tx, stripeClient, charge, event.id);
            if (!owner) break;

            if (!won) {
              await cancelSubscription(stripeClient, owner.subscriptionId);
              changedUsers.push(
                ...(await endPaidPlan(tx, owner.userId, owner.subscriptionId, 'disputed')),
              );
              logger.warn({
                msg: 'DISPUTE_LOST_DOWNGRADE',
                userId: owner.userId,
                disputeId: dispute.id,
              });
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
                userId: owner.userId,
                disputeId: dispute.id,
                status: subscription.status,
                priceId,
              });
              changedUsers.push(
                ...(await releaseDispute(
                  tx,
                  owner.userId,
                  owner.subscriptionId,
                  'free',
                  subscription.status,
                )),
              );
              break;
            }
            changedUsers.push(
              ...(await releaseDispute(tx, owner.userId, owner.subscriptionId, plan, 'active')),
            );
            logger.info({
              msg: 'DISPUTE_WON_RESTORED',
              userId: owner.userId,
              disputeId: dispute.id,
            });
            break;
          }

          default:
            logger.info({ msg: 'UNHANDLED_WEBHOOK_EVENT', type: event.type });
        }

        return { received: true };
      });
      invalidatePlanCache(changedUsers);
      return reply;
    } catch (err) {
      logger.error({ msg: 'WEBHOOK_ERROR', error: err });
      set.status = 500;
      return { error: 'Webhook handler failed' };
    }
  });
