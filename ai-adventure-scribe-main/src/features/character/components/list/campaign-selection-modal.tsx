import React from 'react';
import { useNavigate } from 'react-router-dom';

import CampaignCard from './campaign-card';
import { isAnotherAdventure } from '../../../../../shared/hero-adventure-rule';
import { HERO_FALLEN } from '../../../../../shared/hero-fallen';

import { KeepHeroLegendNotice } from '@/components/character-creation/KeepHeroLegendNotice';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import CampaignsLoadError from '@/features/campaign/components/list/campaigns-load-error';
import { useCampaignsList } from '@/features/campaign/hooks/use-campaigns-list';
import {
  loadPairSessionStart,
  sessionStartGameTarget,
} from '@/features/session-start/session-start-decision';
import {
  existingCampaignId,
  useIsFreePlan,
  useSessionsForFreeRule,
} from '@/features/session-start/use-free-hero-adventures';
import { useToast } from '@/hooks/use-toast';
import logger from '@/lib/logger';
import { isHeroFallenError, isLegendRequiredError } from '@/services/legend-gate';
import { userDataApi } from '@/services/user-data-api';

interface CampaignSelectionModalProps {
  isOpen: boolean;
  onClose: () => void;
  characterId: string;
  /** The campaign the hero was made for. On Free he plays only there (#2314). */
  homeCampaignId?: string | null;
}

/**
 * Modal component for selecting a campaign to play with a character
 * @param isOpen - Controls modal visibility
 * @param onClose - Callback to close modal
 * @param characterId - ID of the selected character
 * @param homeCampaignId - The hero's own campaign
 */
const CampaignSelectionModal: React.FC<CampaignSelectionModalProps> = ({
  isOpen,
  onClose,
  characterId,
  homeCampaignId,
}) => {
  const navigate = useNavigate();
  const { toast } = useToast();

  // Every character card mounts this modal closed, so the request waits until
  // it opens and shares the user's campaigns cache entry (#2149).
  const {
    data: allCampaigns,
    isLoading,
    error,
    refetch,
    isFetching,
  } = useCampaignsList({ enabled: isOpen });
  const campaigns = allCampaigns?.filter((campaign) => campaign.status === 'active');

  // #2314: a Free player reads what Legend gives here, before he chooses a campaign.
  const [refused, setRefused] = React.useState(false);
  const isFree = useIsFreePlan();
  const { rows: heroSessions, isLoading: heroSessionsLoading } = useSessionsForFreeRule(
    { characterId },
    isOpen && isFree,
  );
  const isLocked = (campaignId: string): boolean =>
    heroSessions !== null &&
    isAnotherAdventure(
      {
        homeCampaignId: existingCampaignId(homeCampaignId, allCampaigns),
        playedCampaignIds: heroSessions.map((row) => row.campaign_id),
      },
      campaignId,
    );
  const open = campaigns?.filter((campaign) => !isLocked(campaign.id)) ?? [];
  const locked = campaigns?.filter((campaign) => isLocked(campaign.id)) ?? [];

  /**
   * Handles starting a game session.
   *
   * #1355 / #1380: Play must continue the pair's existing playthrough, not
   * always start a fresh one. The decision lives in the shared helper
   * (session-start-decision) so the roster modal, the campaign hub dialog,
   * and the sheet picker all decide the same way; this modal only keeps its
   * own create + hub navigation for the no-sessions case. A failed session
   * read fails closed with a toast and no create: creating blind would
   * strand the unread playthrough behind a fresh session 1.
   */
  const handleStartSession = async (campaignId: string): Promise<void> => {
    let decision;
    try {
      decision = await loadPairSessionStart({ campaignId, characterId });
    } catch (error) {
      logger.error('Error finding existing sessions:', error);
      toast({
        title: 'Error',
        description: 'Could not find your saved playthrough. Try again.',
        variant: 'destructive',
      });
      return;
    }
    const target = sessionStartGameTarget({ campaignId, characterId, decision });
    if (target) {
      navigate(target);
      return;
    }

    try {
      logger.info('Starting session with character:', characterId);

      // Create new game session
      const session = await userDataApi.createSession({
        campaign_id: campaignId,
        character_id: characterId,
        status: 'active',
      });

      toast({
        title: 'Session Started',
        description: 'Your game session has begun!',
      });

      // Navigate to campaign hub with character and session IDs
      navigate(`/app/campaigns/${campaignId}?session=${session.id}&character=${characterId}`);
    } catch (error) {
      logger.error('Error starting session:', error);
      if (isLegendRequiredError(error)) {
        setRefused(true);
        return;
      }
      toast({
        title: 'Error',
        description: isHeroFallenError(error) ? HERO_FALLEN.error : 'Failed to start game session',
        variant: 'destructive',
      });
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-lg w-full max-h-[80vh] p-6 rounded-lg shadow-lg bg-card overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Choose a Campaign</DialogTitle>
          <DialogDescription>Select an active campaign to begin your adventure</DialogDescription>
        </DialogHeader>
        <div className="py-2">
          {isLoading || heroSessionsLoading ? (
            <div className="space-y-3">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : error ? (
            <CampaignsLoadError onRetry={() => void refetch()} isRetrying={isFetching} />
          ) : campaigns?.length ? (
            <div className="flex flex-col gap-3 max-h-[60vh] overflow-y-auto">
              {refused && <KeepHeroLegendNotice />}
              {open.map((campaign) => (
                <CampaignCard key={campaign.id} campaign={campaign} onSelect={handleStartSession} />
              ))}
              {locked.length > 0 && !refused && <KeepHeroLegendNotice />}
              {locked.map((campaign) => (
                <CampaignCard
                  key={campaign.id}
                  campaign={campaign}
                  onSelect={handleStartSession}
                  locked
                />
              ))}
            </div>
          ) : (
            <EmptyState
              illustration="no-campaigns"
              title="No Campaigns Available"
              description="There are no active campaigns available for your character at the moment."
              variant="minimal"
              className="py-12"
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default CampaignSelectionModal;
