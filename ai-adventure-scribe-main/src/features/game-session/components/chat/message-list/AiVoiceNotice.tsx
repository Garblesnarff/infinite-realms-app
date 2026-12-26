import { Info } from 'lucide-react';
import React from 'react';

import { planDefaultsToPremiumVoice } from '../../../../../../shared/plan-features';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { useTableSettings } from '@/features/settings/useTableSettings';
import { useVoiceModeStatus } from '@/hooks/voice/use-voice-mode';
import {
  AI_NOTICE_DISMISS_EVENT,
  declineAiVoiceNotice,
  dismissAiVoiceNotice,
  isAiVoiceNoticeDismissed,
} from '@/services/voice/voice-mode-store';

/**
 * First-run note for the free in-browser voices. MessageList renders it above
 * the scrolling transcript, so the log's pin to the newest line cannot hide it.
 * A browser that cannot run Kokoro gets a separate note and stays silent.
 *
 * `hold` is a fight or the opening scene (#2337): on a phone the note left no line of the story, so
 * it waits for the next quiet moment. It is a disclosure, so it does not wait when a voice is
 * wanted: the player pressed Listen, or auto-play speaks the lines. Nor does it wait on a device
 * that has the voice already, because Listen speaks there without asking.
 */
export const AiVoiceNotice: React.FC<{ hold?: boolean }> = ({ hold = false }) => {
  const {
    kokoroUnavailable,
    mode,
    fallbackReason,
    standardConsentPending,
    noticeDeclined,
    standardEngine,
  } = useVoiceModeStatus();
  const auth = useOptionalAuth();
  const {
    settings: { narrationAutoPlay },
  } = useTableSettings();
  const [dismissed, setDismissed] = React.useState(isAiVoiceNoticeDismissed);

  React.useEffect(() => {
    const onDismiss = (): void => setDismissed(true);
    window.addEventListener(AI_NOTICE_DISMISS_EVENT, onDismiss);
    return () => window.removeEventListener(AI_NOTICE_DISMISS_EVENT, onDismiss);
  }, []);

  const onPremium =
    planDefaultsToPremiumVoice(auth?.userPlan) &&
    mode === 'premium' &&
    fallbackReason === null &&
    !standardConsentPending;
  if (onPremium) return null;

  if (kokoroUnavailable) {
    return (
      <Alert className="mx-4 mt-3 w-auto md:mx-6">
        <Info className="h-4 w-4" />
        <AlertDescription>
          Voice is off on this browser. It cannot run the free AI voices.
        </AlertDescription>
      </Alert>
    );
  }

  if (dismissed && !standardConsentPending) return null;
  // "Not now" hides the notice until a Listen or Preview needs the download again.
  if (noticeDeclined && !standardConsentPending) return null;
  if (hold && !standardConsentPending && !narrationAutoPlay && standardEngine === null) return null;

  return (
    <Alert className="relative z-20 mx-4 mt-3 w-auto max-[699px]:mx-2 max-[699px]:mt-2 max-[699px]:p-2 md:mx-6">
      <Info className="h-4 w-4 max-[699px]:hidden" />
      {/* On a phone the buttons stand beside the words, at the top: in a fight the story's box can be
          less than 100 px high, and OK was cut (#2337). */}
      <AlertDescription className="space-y-2 max-[699px]:flex max-[699px]:items-start max-[699px]:gap-2 max-[699px]:space-y-0 max-[699px]:!pl-0 max-[699px]:leading-snug">
        <span className="max-[699px]:min-w-0 max-[699px]:flex-1">
          These voices are AI. The first listen downloads about 90 MB. It stays on this device.
        </span>
        <span className="flex flex-wrap gap-2 max-[699px]:shrink-0 max-[699px]:flex-nowrap max-[699px]:gap-1">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => dismissAiVoiceNotice()}
          >
            OK
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={declineAiVoiceNotice}>
            Not now
          </Button>
        </span>
      </AlertDescription>
    </Alert>
  );
};
