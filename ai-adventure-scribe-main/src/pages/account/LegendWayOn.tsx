import React from 'react';
import { Link } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { useCampaignsList } from '@/features/campaign/hooks/use-campaigns-list';
import { storyTarget, useLastStory } from '@/features/campaign/running-stories';
import { readLegendGoal } from '@/features/own-hero/legend-goal';

const CREATE_HERO = '/app/characters/create';

/**
 * After the payment (#2344): the way back to what the player was doing. That is the page that sent
 * him to the plan, and the story that he played last.
 */
export const LegendWayOn: React.FC = () => {
  const [goal] = React.useState(readLegendGoal);
  const { data: story, isPending } = useLastStory();
  const { data: campaigns, isPending: campaignsPending } = useCampaignsList();
  const there = campaigns?.some((campaign) => campaign.id === story?.campaign_id);
  const storyPath = story && there ? storyTarget(story) : null;
  const ways = [
    ...(goal ? [goal] : []),
    ...(storyPath ? [{ path: storyPath, label: 'Continue your story' }] : []),
  ];
  if (ways.length === 0) {
    if (isPending || (story && campaignsPending)) return null;
    ways.push({ path: '/explore', label: 'Choose an adventure' });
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
          className="min-h-11"
        >
          <Link to={way.path}>{way.label}</Link>
        </Button>
      ))}
    </div>
  );
};
