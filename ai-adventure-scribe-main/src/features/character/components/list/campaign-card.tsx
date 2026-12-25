/**
 * CampaignCard Component
 *
 * Displays a campaign as a clickable card with name and description.
 * Text wraps naturally and the card is visually distinct.
 *
 * Dependencies:
 * - Card UI component (src/components/ui/card.tsx)
 * - Campaign type (src/types/campaign.ts)
 *
 * @author AI Dungeon Master Team
 */

import React from 'react';

import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { wholePremise } from '@/pages/campaign-story-preview';

/**
 * Props for CampaignCard
 * @param campaign - The campaign object to display
 * @param onSelect - Callback when the card is clicked
 * @param className - Optional additional class names
 * @param locked - Shown, but it cannot be chosen on this plan (#2314)
 */
interface CampaignCardProps {
  campaign: {
    id: string;
    name: string;
    description?: string;
  };
  onSelect: (campaignId: string) => void;
  className?: string;
  locked?: boolean;
}

/**
 * Renders a campaign as a clickable card.
 * @param {CampaignCardProps} props
 * @returns {JSX.Element}
 */
const CampaignCard: React.FC<CampaignCardProps> = ({
  campaign,
  onSelect,
  className,
  locked = false,
}) => (
  <Card
    className={cn(
      'w-full p-4 mb-3 transition whitespace-normal',
      locked ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:shadow-lg',
      className,
    )}
    tabIndex={locked ? -1 : 0}
    role="button"
    aria-disabled={locked || undefined}
    aria-label={locked ? `${campaign.name}, needs Legend` : `Select campaign ${campaign.name}`}
    onClick={() => !locked && onSelect(campaign.id)}
    onKeyDown={(e) => {
      if (!locked && (e.key === 'Enter' || e.key === ' ')) onSelect(campaign.id);
    }}
  >
    <h3 className="font-semibold text-lg mb-1 break-words">{campaign.name}</h3>
    {locked && <p className="mb-1 text-sm font-medium text-infinite-gold">Needs Legend</p>}
    {campaign.description && (
      <p className="text-sm text-muted-foreground whitespace-pre-line break-words">
        {wholePremise(campaign.description)}
      </p>
    )}
  </Card>
);

export default CampaignCard;
