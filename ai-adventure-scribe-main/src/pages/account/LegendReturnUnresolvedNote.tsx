import React from 'react';

import type { PaymentCheck } from '@/hooks/use-account-billing';

const WORDS: Record<Exclude<PaymentCheck, 'none'> | 'first', string> = {
  first: 'Press the button, and we ask Stripe for your payment.',
  processing: 'We asked Stripe. Your payment is still on its way. Legend starts when it arrives.',
  failed: 'We could not ask Stripe now. Wait a minute, then try again.',
};

/** For a player who has paid, when the Stripe-return poll ended and the plan is still unpaid. */
export function LegendReturnUnresolvedNote({
  check = null,
}: {
  check?: PaymentCheck | null;
}): React.ReactElement {
  return (
    <div role="status" className="space-y-2">
      <p className="text-lg">Thank you for your payment. Legend has not started yet.</p>
      <p>
        You do not need to pay again. {WORDS[check === null || check === 'none' ? 'first' : check]}{' '}
        If it takes long,{' '}
        <a href="/contact" className="text-infinite-gold underline">
          contact us
        </a>
        .
      </p>
    </div>
  );
}
