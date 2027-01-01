import React from 'react';
import { Link } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { useCampaignsList } from '@/features/campaign/hooks/use-campaigns-list';
import {
  storyHeroName,
  storyTarget,
  useFinishedHero,
  useLastStory,
} from '@/features/campaign/running-stories';
import { readLegendGoal } from '@/features/own-hero/legend-goal';
import { chooseAdventureHref } from '@/features/own-hero/own-hero-links';

const CREATE_HERO = '/app/characters/create';

/**
 * After the payment (#2344): the way back to what the player was doing. That is the page that sent
 * him to the plan, and the story that he played last. When no story goes on, the hero of the last
 * finished one goes into a new adventure (#2393).
 */
export const LegendWayOn: React.FC = () => {
  const userId = useAuth().user?.id;
  const goal = React.useMemo(() => readLegendGoal(userId), [userId]);
  const { data: story, isPending } = useLastStory();
  const { data: campaigns, isPending: campaignsPending } = useCampaignsList();
  const there = campaigns?.some((campaign) => campaign.id === story?.campaign_id);
  const storyPath = story && there ? storyTarget(story) : null;
  const heroName = story && storyHeroName(story);
  const ways: { path: string; label: string }[] = [
    ...(goal ? [goal] : []),
    ...(storyPath
      ? [
          {
            path: storyPath,
            label: heroName ? `Continue the story of ${heroName}` : 'Continue your story',
          },
        ]
      : []),
  ];
  const storyKnown = !isPending && !(story && campaignsPending);
  const nothingYet = storyKnown && ways.length === 0;
  const { data: hero, isPending: heroPending } = useFinishedHero(nothingYet);
  if (ways.length === 0) {
    if (!storyKnown || heroPending) return null;
    ways.push(
      hero
        ? { path: chooseAdventureHref(hero.id), label: `Take ${hero.name} into a new adventure` }
        : { path: '/explore', label: 'Choose an adventure' },
    );
  }
  // #2373: a hero of his own is what the plan opens, so the way to one is always there.
  if (!ways.some((way) => way.path.startsWith(CREATE_HERO))) {
    ways.push({ path: CREATE_HERO, label: 'Make your hero' });
  }
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
      {ways.map((way, index) => (
        <Button
          key={way.path}
          asChild
          variant={index === 0 ? 'ir-gold' : 'outline'}
          className="h-auto min-h-11 max-w-full whitespace-normal break-words text-center"
        >
          <Link to={way.path}>{way.label}</Link>
        </Button>
      ))}
    </div>
  );
};
