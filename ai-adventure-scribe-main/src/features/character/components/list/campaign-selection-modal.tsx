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
import { Skeleton } from '@/components/ui/skeleton';
import CampaignsLoadError from '@/features/campaign/components/list/campaigns-load-error';
import { useCampaignsList } from '@/features/campaign/hooks/use-campaigns-list';
import { adventureWithHeroHref, chooseAdventureHref } from '@/features/own-hero/own-hero-links';
import {
  loadPairSessionStart,
  sessionStartGameTarget,
} from '@/features/session-start/session-start-decision';
import {
  otherActiveAdventures,
  sharedHeroWarning,
} from '@/features/session-start/two-adventures-warning';
import {
  existingCampaignId,
  useIsFreePlan,
  useSessionsForFreeRule,
} from '@/features/session-start/use-free-hero-adventures';
import { starterSlugOfCopy } from '@/hooks/use-starter-campaigns';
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
  // #2328: warn before starting a second running adventure with the same hero.
  const [pendingSecondAdventure, setPendingSecondAdventure] = React.useState<{
    campaignId: string;
    otherName: string | null;
  } | null>(null);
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

  // #2326: no adventure to choose from here. The list of adventures is the next step.
  const nothingToChoose = isOpen && !error && campaigns?.length === 0;
  React.useEffect(() => {
    if (!nothingToChoose) return;
    onClose();
    navigate(chooseAdventureHref(characterId));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the list is known to be empty
  }, [nothingToChoose]);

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
  const createAndOpen = async (campaignId: string): Promise<void> => {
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

    // #2326: a shipped adventure starts from its own page, with this hero chosen: it says his level
    // and opens the first scene. On Free a hero starts his own adventure from here, as before.
    const chosen = campaigns?.find((campaign) => campaign.id === campaignId);
    const slug = chosen && !isFree ? await starterSlugOfCopy(chosen) : null;
    if (slug) {
      navigate(adventureWithHeroHref(slug, characterId));
      return;
    }

    // #2328: warn before starting a second running adventure with the same hero.
    try {
      const active = await userDataApi.listSessions({
        characterId,
        status: 'active',
        limit: 20,
      });
      const others = otherActiveAdventures(active, campaignId);
      if (others.length > 0) {
        const otherName =
          allCampaigns?.find((c) => c.id === others[0].campaign_id)?.name ??
          others[0].campaign_name ??
          null;
        setPendingSecondAdventure({ campaignId, otherName });
        return;
      }
    } catch (error) {
      logger.warn('Could not check active sessions for two-adventure warning:', error);
    }

    await createAndOpen(campaignId);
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
          ) : (
            <div className="flex flex-col gap-3 max-h-[60vh] overflow-y-auto">
              {refused && <KeepHeroLegendNotice />}
              {pendingSecondAdventure && (
                <div
                  data-testid="two-adventures-warning"
                  className="rounded border border-amber-500/40 bg-amber-500/10 p-3 text-sm space-y-2"
                >
                  <p>{sharedHeroWarning('This hero', pendingSecondAdventure.otherName)}</p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className="rounded bg-infinite-gold px-3 py-1.5 font-semibold text-infinite-dark"
                      onClick={() => {
                        const targetId = pendingSecondAdventure.campaignId;
                        setPendingSecondAdventure(null);
                        void createAndOpen(targetId);
                      }}
                    >
                      Start anyway
                    </button>
                    <button
                      type="button"
                      className="rounded border border-border px-3 py-1.5"
                      onClick={() => setPendingSecondAdventure(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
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
              {!isFree && (
                <button
                  type="button"
                  onClick={() => navigate(chooseAdventureHref(characterId))}
                  className="inline-flex min-h-11 items-center self-start font-semibold text-infinite-gold underline"
                >
                  Find another adventure
                </button>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default CampaignSelectionModal;
