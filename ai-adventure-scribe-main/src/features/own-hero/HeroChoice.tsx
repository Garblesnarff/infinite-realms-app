import React from 'react';
import { useSearchParams } from 'react-router-dom';

import { OwnHeroStart } from './OwnHeroStart';

import type { StarterCampaign } from '@/hooks/use-starter-campaigns';

/**
 * The ready-made heroes of an adventure (`children`) and, beside them, the player's own (#2326). A
 * signed-out visitor sees only the ready-made ones.
 */
export const HeroChoice: React.FC<{
  starter: StarterCampaign;
  signedIn: boolean;
  children: React.ReactNode;
}> = ({ starter, signedIn, children }) => {
  const [searchParams] = useSearchParams();
  const [own, setOwn] = React.useState(searchParams.has('hero'));
  if (!signedIn) return <>{children}</>;
  const choice = (label: string, value: boolean): React.ReactElement => (
    <button
      type="button"
      aria-pressed={own === value}
      onClick={() => setOwn(value)}
      className={`min-h-11 flex-1 rounded-md px-3 py-2 text-base font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f6e3b8] ${
        own === value ? 'bg-[#d5b070] text-[#070b14]' : 'text-[#eaeefa] hover:bg-white/10'
      }`}
    >
      {label}
    </button>
  );
  return (
    <div className="space-y-5">
      <div
        role="group"
        aria-label="Who do you play?"
        className="flex max-w-[560px] gap-1 rounded-lg border border-[#d5b070]/50 bg-[#0c1220] p-1"
      >
        {choice('Ready-made heroes', false)}
        {choice('Play with your own hero', true)}
      </div>
      <div hidden={own}>{children}</div>
      {own && <OwnHeroStart starter={starter} />}
    </div>
  );
};
