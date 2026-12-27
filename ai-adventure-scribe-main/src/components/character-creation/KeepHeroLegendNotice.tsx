import { Link, useLocation } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { LegendPlanLink } from '@/features/own-hero/LegendPlanLink';

/**
 * What Legend gives for a hero (#1239, #2314). A Free player reads it in the picker, next to the
 * campaigns that this hero cannot enter, and when the server refuses the start.
 */
export const KeepHeroLegendNotice: React.FC<{
  /** Where the player goes on when he has Legend. Without it: the page that is open now. */
  goal?: string;
}> = ({ goal }) => {
  const { pathname, search, hash } = useLocation();
  return (
    <div
      role="note"
      data-testid="keep-hero-legend-notice"
      className="rounded-lg border border-infinite-gold/50 bg-infinite-gold/10 p-4 text-left"
    >
      <p className="font-semibold text-foreground">Legend keeps your heroes across adventures</p>
      <p className="mt-1 text-sm text-foreground/80">
        On the Free plan a hero stays in one adventure. With Legend you take your heroes into every
        other adventure and create your own. The adventures in Explore have premade heroes to play
        for free.
      </p>
      <div className="mt-3 flex flex-wrap gap-3">
        <Button asChild size="sm" className="min-h-11">
          <LegendPlanLink goal={goal ?? `${pathname}${search}${hash}`} />
        </Button>
        <Button asChild size="sm" variant="outline" className="min-h-11">
          <Link to="/explore">Browse premade heroes</Link>
        </Button>
      </div>
    </div>
  );
};
