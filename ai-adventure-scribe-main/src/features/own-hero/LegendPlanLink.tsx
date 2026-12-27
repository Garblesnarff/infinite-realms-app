import React from 'react';
import { Link, useLocation } from 'react-router-dom';

import { keepLegendGoal } from './legend-goal';

import { useOptionalAuth } from '@/contexts/AuthContext';
import { useLegendStanding, type LegendStanding } from '@/hooks/use-legend-standing';

const WORDS: Record<Exclude<LegendStanding, 'buy'>, string> = {
  card: 'Update your card',
  account: 'Go to your account',
};

interface LegendPlanLinkProps extends Omit<React.ComponentPropsWithoutRef<'a'>, 'href'> {
  /** Where he goes on when he has Legend. Without it his last wish stays. */
  goal?: string;
  /** The hero of that wish. */
  heroName?: string | null;
}

/**
 * The one way to the plan page (#2393). It keeps the wish and the page he came from. A player whose
 * renewal failed has Legend already, so he is not sent to buy it again.
 */
export const LegendPlanLink = React.forwardRef<HTMLAnchorElement, LegendPlanLinkProps>(
  ({ goal, heroName, onClick, children = 'See the Legend plan', ...rest }, ref) => {
    const { pathname, search, hash } = useLocation();
    const userId = useOptionalAuth()?.user?.id;
    const standing = useLegendStanding();
    return (
      <Link
        ref={ref}
        {...rest}
        to="/app/account"
        onClick={(event) => {
          keepLegendGoal({ userId, back: `${pathname}${search}${hash}`, path: goal, heroName });
          onClick?.(event);
        }}
      >
        {standing === null || standing === 'buy' ? children : WORDS[standing]}
      </Link>
    );
  },
);
LegendPlanLink.displayName = 'LegendPlanLink';
