/**
 * Pricing Section - Free vs Legend
 *
 * PURPOSE: Show the real plans and limits before a visitor commits.
 * Copy lives in launchPageContent.pricing; limits mirror the server quota config.
 */

import { Check } from 'lucide-react';
import React from 'react';
import { Link } from 'react-router-dom';

import { REFUND_WORDS } from '@/config/legal';
import { launchPageContent } from '@/data/launchPageContent';
import { LegendPlanLink } from '@/features/own-hero/LegendPlanLink';

const PLAN_BUTTON =
  'block min-h-11 text-center px-6 py-3 rounded-lg font-bold bg-gradient-to-b from-[#f6e3b8] via-[#d5b070] to-[#c69d57] text-[#1a1206] border border-[#f3deb0] hover:brightness-110 transition-all';

/** What the Legend card says to a player who buys nothing here. Nothing while his plan is not known. */
const YOUR_PLAN = {
  legend: 'This is your plan.',
  tester: 'You have a tester account. It plays as Legend, with higher limits.',
  unknown: null,
} as const;

/** The button of a plan, for each reader of the page (#2393). */
const PlanButton: React.FC<{ name: string; isLegendCard: boolean; plan: PricingViewer }> = ({
  name,
  isLegendCard,
  plan,
}) => {
  const track = { 'data-track-cta': `pricing_${name.toLowerCase()}` };
  if (!isLegendCard) {
    return (
      <Link to="/explore" {...track} className={PLAN_BUTTON}>
        {plan === 'visitor' || plan === 'free' ? 'Play free' : 'Choose an adventure'}
      </Link>
    );
  }
  if (plan === 'free') {
    return (
      <LegendPlanLink {...track} className={PLAN_BUTTON}>
        Upgrade to Legend
      </LegendPlanLink>
    );
  }
  if (plan !== 'visitor') {
    const words = YOUR_PLAN[plan];
    return (
      <div className="space-y-3 text-center">
        {words && <p className="font-bold text-[#f3deb0]">{words}</p>}
        <Link to="/app/account" {...track} className={PLAN_BUTTON}>
          See your plan
        </Link>
      </div>
    );
  }
  return (
    <div className="space-y-3 text-center">
      <Link to="/explore" {...track} className={PLAN_BUTTON}>
        Start free, upgrade later
      </Link>
      <p className="text-sm text-gray-400">{REFUND_WORDS}</p>
    </div>
  );
};

/**
 * Who reads the prices: a visitor without an account, a Free player, a Legend, or a tester, who has
 * the features of Legend and limits of his own. `unknown`: signed in, and his plan is not read yet.
 */
export type PricingViewer = 'visitor' | 'free' | 'legend' | 'tester' | 'unknown';

export const PricingSection: React.FC<{ viewer?: PricingViewer }> = ({ viewer = 'visitor' }) => {
  const { pricing } = launchPageContent;

  return (
    <section id="pricing" className="relative py-24">
      <div className="max-w-5xl mx-auto px-6">
        <div className="text-center mb-16">
          <h2 className="text-4xl sm:text-5xl font-bold text-white mb-4">{pricing.headline}</h2>
          <p className="text-xl text-gray-400 max-w-3xl mx-auto">{pricing.subtitle}</p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
          {pricing.plans.map((plan) => (
            <div
              key={plan.name}
              className={`rounded-2xl p-8 border bg-[#0c1220] ${
                plan.highlighted ? 'border-infinite-gold/60' : 'border-white/10'
              }`}
            >
              <h3 className="text-2xl font-bold text-white mb-2">{plan.name}</h3>
              <p className="text-4xl font-bold text-white mb-1">
                {plan.price}
                {plan.cadence && (
                  <span className="text-lg font-normal text-gray-400"> {plan.cadence}</span>
                )}
              </p>
              <p className="text-gray-400 mb-6">{plan.description}</p>
              <ul className="space-y-3 mb-8">
                {plan.features.map((feature) => (
                  <li key={feature} className="flex items-start gap-3 text-gray-200">
                    <Check className="w-5 h-5 text-infinite-gold mt-0.5 flex-shrink-0" />
                    <span>{feature}</span>
                  </li>
                ))}
              </ul>
              <PlanButton name={plan.name} isLegendCard={plan.highlighted === true} plan={viewer} />
            </div>
          ))}
        </div>

        <p className="mt-8 text-center text-sm text-gray-400">{pricing.note}</p>
      </div>
    </section>
  );
};
