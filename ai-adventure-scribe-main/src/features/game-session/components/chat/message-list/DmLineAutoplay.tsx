import { type FC, useEffect, useRef } from 'react';

import {
  autoplayVoiceAction,
  clearQueuedDmAutoplay,
  newestDmLineToSpeak,
  rememberMessageIds,
  requestDmAutoplay,
} from './dm-line-autoplay';

import type { ChatMessage } from '@/types/game';

import { useOptionalAuth } from '@/contexts/AuthContext';
import { useTableSettings } from '@/features/settings/useTableSettings';
import {
  isAiVoiceNoticeDeclined,
  setNarrationAccountPlan,
  setVoiceMode,
} from '@/services/voice/voice-mode-store';
import { withheldDmRollReplies } from '@/utils/dm-roll-recovery';
import { resolveNarrationSegments } from '@/utils/narration-segments';

interface DmLineAutoplayProps {
  messages: ChatMessage[];
  messagesReady?: boolean;
  /** True while the DM reply is still streaming. The preview text is not the final line. */
  isDmWriting?: boolean;
}

/**
 * When enabled in Settings, speak each new DM line once. Lines already on screen stay quiet.
 * A non-paid account is switched to Standard before that call, so auto-play
 * cannot hit the metered premium route. A paid account keeps its current mode.
 */
export const DmLineAutoplay: FC<DmLineAutoplayProps> = ({
  messages,
  messagesReady = true,
  isDmWriting = false,
}) => {
  const auth = useOptionalAuth();
  const seenRef = useRef<Set<string>>(new Set());
  const seenReadyRef = useRef(false);
  const {
    settings: { narrationAutoPlay },
  } = useTableSettings();
  useEffect(() => clearQueuedDmAutoplay, []);

  useEffect(() => {
    if (isDmWriting) return;
    const hidden = withheldDmRollReplies(messages);
    if (!seenReadyRef.current) {
      if (messagesReady) {
        seenReadyRef.current = true;
        rememberMessageIds(messages, seenRef.current, hidden);
      }
      return;
    }
    // After "Not now" no line starts by itself: only a Listen click shows the notice again.
    if (!narrationAutoPlay || isAiVoiceNoticeDeclined()) {
      clearQueuedDmAutoplay();
      rememberMessageIds(messages, seenRef.current, hidden);
      return;
    }
    const action = autoplayVoiceAction({
      authPresent: auth !== undefined,
      plan: auth?.userPlan ?? null,
      planLoading: auth?.userPlanLoading ?? false,
    });
    // A plan that has not loaded must not be marked spoken, and must not write a mode.
    if (action === 'wait') return;
    const next = newestDmLineToSpeak(messages, seenRef.current, hidden);
    if (!next?.id) {
      rememberMessageIds(messages, seenRef.current, hidden);
      return;
    }
    rememberMessageIds(messages, seenRef.current, hidden);
    if (action === 'standard') setVoiceMode('standard');
    // playMessage reads the store. VoiceProvider usually reports the plan; this
    // row does too, so a Legend line is not spoken as Standard when that report
    // has not run yet.
    if (auth) setNarrationAccountPlan(auth.userPlan);
    requestDmAutoplay(next.id, next.text, resolveNarrationSegments(next));
  }, [auth, isDmWriting, messages, messagesReady, narrationAutoPlay]);

  return null;
};
