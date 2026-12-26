import React from 'react';
import { useNavigate } from 'react-router-dom';

import { StoryEndedContext } from './story-ended-context';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { useTableSettings } from '@/features/settings/useTableSettings';
import { userDataApi } from '@/services/user-data-api';

export interface EndSessionTarget {
  campaignId: string | null;
  characterId: string | null;
  starterCampaignId: string | null;
}

function buildEndSessionChoiceUrl({
  campaignId,
  characterId,
  starterCampaignId,
}: EndSessionTarget): string {
  if (campaignId && characterId) {
    const params = new URLSearchParams({ character: characterId });
    if (starterCampaignId) params.set('starterCampaign', starterCampaignId);
    return `/app/game/${campaignId}?${params.toString()}`;
  }
  return campaignId ? `/app/campaigns/${campaignId}` : '/app';
}

export function EndSessionButton({
  sessionId,
  campaignId,
  characterId,
  starterCampaignId,
}: {
  sessionId: string;
  campaignId: string | null;
  characterId: string | null;
  starterCampaignId: string | null;
}): React.ReactElement {
  const navigate = useNavigate();
  const { settings } = useTableSettings();
  const storyEnded = React.useContext(StoryEndedContext);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [ending, setEnding] = React.useState(false);
  const [error, setError] = React.useState(false);
  const endingRef = React.useRef(false);

  async function endSession(): Promise<void> {
    if (endingRef.current) return;
    endingRef.current = true;
    setEnding(true);
    setError(false);
    try {
      await userDataApi.completeSession(sessionId);
      navigate(buildEndSessionChoiceUrl({ campaignId, characterId, starterCampaignId }), {
        state: { sessionEnded: true },
      });
    } catch {
      endingRef.current = false;
      setError(true);
      setEnding(false);
    }
  }

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={ending}
        onClick={() => {
          if (settings.confirmBeforeLeaving) setConfirmOpen(true);
          else void endSession();
        }}
      >
        {ending ? 'Ending session…' : 'End session'}
      </Button>
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>End this session? Your game is saved.</AlertDialogTitle>
            <AlertDialogDescription>
              {!storyEnded &&
                'To play on another day, press “Continue your story” in your adventures. '}
              Cancel keeps you in this session.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmOpen(false);
                void endSession();
              }}
            >
              End this session
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {error && <span role="alert">Could not end session. Please try again.</span>}
    </>
  );
}
