import React from 'react';

import { useOptionalAuth } from '@/contexts/AuthContext';
import { LegendPlanLink } from '@/features/own-hero/LegendPlanLink';
import { chooseAdventureHref } from '@/features/own-hero/own-hero-links';
import { isFreePlan } from '@/features/session-start/use-free-hero-adventures';
import { ACCOUNT_UPGRADE_PRICE } from '@/hooks/use-account-billing';
import { useLegendStanding, type LegendStanding } from '@/hooks/use-legend-standing';

/** A quiet button of the end screens. The gold one stays with the way that is free. */
export const END_LEGEND_BUTTON =
  'ir-end-gbtn flex min-h-12 w-full items-center justify-center rounded-[10px] border border-infinite-gold/55 px-4 text-center text-[15px] font-bold text-infinite-gold-light';

interface TakeHeroOfferProps {
  name: string;
  characterId: string | null;
  level: number | null;
  experience: number | null;
}

/** What the hero is now. Only what the sheet says. */
function heroNow({ name, level, experience }: TakeHeroOfferProps): string {
  if (!level) return '';
  return `${name} is level ${level}${experience ? ` with ${experience.toLocaleString()} XP` : ''}. `;
}

function offerWords(hero: TakeHeroOfferProps, standing: LegendStanding): string {
  const { name } = hero;
  if (standing === 'card') {
    return `${heroNow(hero)}Your last payment for Legend did not go through. When your card works again, ${name} goes on, and keeps all of it.`;
  }
  if (standing === 'account') {
    return `${heroNow(hero)}Your Legend plan is not active now. Your account page says why.`;
  }
  return `${heroNow(hero)}With Legend (${ACCOUNT_UPGRADE_PRICE.words}) ${name} goes on, and keeps all of it. Cancel any time.`;
}

/**
 * The end of a story, for a player on Free (#1239, #2393): his hero can go on with Legend. A Legend
 * has the main button instead. A plan that is not known shows nothing: it is never shown as Free.
 */
export function TakeHeroOffer(props: TakeHeroOfferProps): React.ReactElement | null {
  const auth = useOptionalAuth();
  return isFreePlan(auth?.userPlan) ? <FreeOffer {...props} /> : null;
}

function FreeOffer(props: TakeHeroOfferProps): React.ReactElement {
  const standing = useLegendStanding();
  const titleId = React.useId();
  return (
    <section
      aria-labelledby={titleId}
      data-testid="completion-screen-take-hero"
      // The place is kept while the words load, so that no button moves under a finger.
      className={`ir-end-card mt-3 rounded-[10px] border border-white/10 bg-black/20 px-4 py-3.5 text-left ${standing ? '' : 'invisible'}`}
    >
      <h2
        id={titleId}
        className="ir-display ir-end-title break-words text-[17px] font-bold text-foreground"
      >
        Take {props.name} into a new adventure
      </h2>
      <p className="ir-end-body mt-1 break-words text-[15px] leading-relaxed text-white/75">
        {offerWords(props, standing ?? 'buy')}
      </p>
      <LegendPlanLink
        goal={chooseAdventureHref(props.characterId)}
        heroName={props.name}
        className={`${END_LEGEND_BUTTON} mt-3`}
      />
    </section>
  );
}
