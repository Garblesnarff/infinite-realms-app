import React from 'react';

/** One line after the Stripe-return poll ends and the plan is still unpaid. */
export function LegendReturnUnresolvedNote(): React.ReactElement {
  return (
    <p role="status" className="mb-4 text-sm text-muted-foreground">
      Reload this page. If it still says Free,{' '}
      <a href="/contact" className="text-infinite-gold underline">
        contact us
      </a>
      .
    </p>
  );
}
