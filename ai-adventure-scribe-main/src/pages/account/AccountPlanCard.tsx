import { Check, Crown, CreditCard, Shield } from 'lucide-react';
import React from 'react';

import { LegendNow } from './LegendNow';
import { LegendReturnUnresolvedNote } from './LegendReturnUnresolvedNote';
import { subscriptionStatusLabel } from './subscription-status-label';

import type { PaymentCheck, QuotaStatus, SubscriptionStatus } from '@/hooks/use-account-billing';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { REFUND_WORDS } from '@/config/legal';
import { LEGEND_ADDS } from '@/data/legend-adds';
import { legendStanding } from '@/hooks/use-legend-standing';

interface AccountPlanCardProps {
  isPro: boolean;
  isTester?: boolean;
  subscription: SubscriptionStatus | null;
  loading: boolean;
  /** Back from Stripe with ?success=true, and the plan is not paid yet (#2312). */
  waitingForLegend?: boolean;
  /** He has paid, and the message of Stripe did not come in two minutes (#2393). */
  paymentNotSeen?: boolean;
  paymentCheck?: PaymentCheck | null;
  onCheckPayment?: () => void;
  /** Right after the payment: the buttons back to what the player was doing (#2344). */
  wayOn?: React.ReactNode;
  /** Back from Checkout without paying (#2393). */
  checkoutCanceled?: boolean;
  /** What he wanted when he came here, with the name of his hero (#2393). */
  wish?: string | null;
  /** The way back without Legend. It stands beside the button to pay (#2393). */
  wayBack?: React.ReactNode;
  /** For what a Legend has today. Null while it is not known. */
  quota?: QuotaStatus | null;
  upgradePriceLabel: string;
  onUpgrade: () => void;
  onManageSubscription: () => void;
}

const ACTION_BUTTON_CLASS =
  'px-8 py-6 text-lg font-bold max-[699px]:text-base max-[699px]:h-auto max-[699px]:min-h-12 max-[699px]:max-w-full max-[699px]:whitespace-normal max-[699px]:px-4 max-[699px]:py-3 bg-infinite-gold hover:bg-infinite-purple text-infinite-dark shadow-lg hover:shadow-xl transform hover:-translate-y-0.5 transition-all';

const longDate = (iso: string): string =>
  new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });

/** The one action of an account without Legend: pay, wait for the payment, or repair it. */
const FreePlanAction: React.FC<
  Pick<
    AccountPlanCardProps,
    | 'subscription'
    | 'loading'
    | 'waitingForLegend'
    | 'paymentNotSeen'
    | 'paymentCheck'
    | 'onCheckPayment'
    | 'wayBack'
    | 'upgradePriceLabel'
    | 'onUpgrade'
    | 'onManageSubscription'
  >
> = ({
  subscription,
  loading,
  waitingForLegend,
  paymentNotSeen,
  paymentCheck,
  onCheckPayment,
  wayBack,
  upgradePriceLabel,
  onUpgrade,
  onManageSubscription,
}) => {
  const standing = legendStanding(subscription);
  const cardFailed = standing === 'card';
  if (waitingForLegend && !cardFailed) {
    return (
      <p className="pt-4 text-center">
        Payment received. Legend starts in a minute. This page updates by itself.
      </p>
    );
  }
  if (standing !== 'buy') {
    return (
      <div className="flex flex-col items-center gap-3 pt-4 text-center">
        {cardFailed && (
          <p>
            Your last payment did not go through. Update your card. Legend comes back when the
            payment goes through.
          </p>
        )}
        <Button onClick={onManageSubscription} disabled={loading} className={ACTION_BUTTON_CLASS}>
          <CreditCard className="h-5 w-5 mr-2" />
          {loading ? 'Loading...' : cardFailed ? 'Update your card' : 'Manage Subscription'}
        </Button>
        {wayBack}
      </div>
    );
  }
  if (paymentNotSeen) {
    return (
      <div className="flex flex-col items-center gap-4 pt-2 text-center">
        <LegendReturnUnresolvedNote check={paymentCheck ?? null} />
        <Button onClick={onCheckPayment} disabled={loading} className={ACTION_BUTTON_CLASS}>
          {loading ? 'Asking Stripe...' : 'Check my payment'}
        </Button>
        {wayBack}
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center pt-4">
      <div className="flex flex-col items-stretch gap-3 min-[700px]:flex-row">
        <Button onClick={onUpgrade} disabled={loading} className={ACTION_BUTTON_CLASS}>
          <Crown className="h-5 w-5 mr-2" />
          {loading ? 'Loading...' : `Upgrade to Legend - ${upgradePriceLabel}`}
        </Button>
        {wayBack}
      </div>
      <p className="mt-3 max-w-xl text-center text-sm text-foreground/80">
        Cancel any time.{' '}
        {/* The Terms refund the first charge, so a player who comes back does not read it. */}
        {subscription?.status === 'none' && (
          <>
            {REFUND_WORDS}{' '}
            <a href="/terms" className="text-infinite-gold underline">
              Terms of Service
            </a>
          </>
        )}
      </p>
    </div>
  );
};

export const AccountPlanCard: React.FC<AccountPlanCardProps> = ({
  isPro,
  isTester = false,
  subscription,
  loading,
  waitingForLegend = false,
  paymentNotSeen = false,
  paymentCheck = null,
  onCheckPayment,
  wayOn = null,
  checkoutCanceled = false,
  wish = null,
  wayBack = null,
  quota = null,
  upgradePriceLabel,
  onUpgrade,
  onManageSubscription,
}) => {
  // Who has paid, or has a plan whose payment failed, is not told what to buy (#2393).
  const canBuy = !waitingForLegend && !paymentNotSeen && legendStanding(subscription) === 'buy';
  const action = (
    <FreePlanAction
      subscription={subscription}
      loading={loading}
      waitingForLegend={waitingForLegend}
      paymentNotSeen={paymentNotSeen}
      paymentCheck={paymentCheck}
      onCheckPayment={onCheckPayment}
      wayBack={wayBack}
      upgradePriceLabel={upgradePriceLabel}
      onUpgrade={onUpgrade}
      onManageSubscription={onManageSubscription}
    />
  );
  // He had Legend, and it is over (#2393). A payment on its way is not an end.
  const hasEnded =
    canBuy &&
    subscription !== null &&
    !subscription.subscriptionId &&
    ['canceled', 'refunded'].includes(subscription.status);
  return (
    <Card className="mb-8 shadow-lg border-2 border-infinite-purple/20">
      <CardHeader>
        <div className="flex items-center justify-between">
          <div>
            <CardTitle className="text-2xl flex items-center gap-2">
              {isTester ? (
                <>
                  <Crown className="h-6 w-6 text-amber-500" />
                  Tester
                </>
              ) : isPro ? (
                <>
                  <Crown className="h-6 w-6 text-amber-500" />
                  Legend Tier
                </>
              ) : (
                <>
                  <Shield className="h-6 w-6 text-muted-foreground" />
                  Free Tier
                </>
              )}
            </CardTitle>
            <CardDescription>
              {isTester
                ? 'Playtest account with raised daily limits'
                : isPro
                  ? 'Thank you for being a Legend.'
                  : waitingForLegend || paymentNotSeen
                    ? null // The sentence below says how his payment stands.
                    : canBuy
                      ? 'You play for free.'
                      : 'Legend is not active now.'}
            </CardDescription>
          </div>
          {isPro && !isTester && subscription?.status && (
            <span
              className={
                subscription.status === 'past_due'
                  ? 'px-3 py-1 text-sm rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 font-medium'
                  : 'px-3 py-1 text-sm rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 font-medium'
              }
            >
              {subscriptionStatusLabel(subscription.status)}
            </span>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {isTester ? (
          <p className="text-muted-foreground">
            This account is billed internally. There is no subscription to manage.
          </p>
        ) : !isPro ? (
          <div className="space-y-6">
            {checkoutCanceled && (
              // The buttons stand here, so that the way back is there at once, and once.
              <div>
                <p role="status">You did not pay, and nothing has changed.</p>
                {action}
              </div>
            )}
            {paymentCheck === 'none' && canBuy && (
              <p role="status">
                We asked Stripe, and it has no payment from you. If you have paid,{' '}
                <a href="/contact" className="text-infinite-gold underline">
                  contact us
                </a>{' '}
                before you pay again.
              </p>
            )}
            {hasEnded && (
              <div className="space-y-3">
                <p>
                  {subscription.endedAt
                    ? `Your Legend ended on ${longDate(subscription.endedAt)}.`
                    : 'Your Legend has ended.'}{' '}
                  Your heroes and stories are kept. You can go on with each story that you have
                  started.
                </p>
                {subscription.stripeCustomerId && (
                  <Button
                    onClick={onManageSubscription}
                    disabled={loading}
                    variant="outline"
                    className="min-h-11"
                  >
                    <CreditCard className="h-4 w-4" />
                    {loading ? 'Loading...' : 'Your bills'}
                  </Button>
                )}
              </div>
            )}
            {canBuy && wish && (
              <p className="break-words text-lg text-foreground" data-testid="legend-wish">
                {wish}
              </p>
            )}
            {canBuy && (
              <div>
                <h3 className="mb-3 text-lg font-semibold text-foreground">Legend adds</h3>
                <ul className="space-y-2.5">
                  {LEGEND_ADDS.map((line) => (
                    <li key={line} className="flex items-start gap-3">
                      <Check className="mt-1 h-4 w-4 shrink-0 text-infinite-gold" />
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {!checkoutCanceled && action}
          </div>
        ) : (
          <div className="space-y-4">
            {wayOn}
            {subscription?.status === 'past_due' && (
              <p role="alert" className="text-amber-300">
                Your last payment failed; update your card to keep Legend.
              </p>
            )}
            <LegendNow quota={quota} />
            {subscription?.cancelAt && (
              <p>
                Your subscription is canceled. You keep Legend until{' '}
                {longDate(subscription.cancelAt)}.
              </p>
            )}
            <Button
              onClick={onManageSubscription}
              disabled={loading}
              variant="outline"
              className="flex items-center gap-2"
            >
              <CreditCard className="h-4 w-4" />
              {loading
                ? 'Loading...'
                : subscription?.status === 'past_due'
                  ? 'Update your card'
                  : 'Manage Subscription'}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
};
