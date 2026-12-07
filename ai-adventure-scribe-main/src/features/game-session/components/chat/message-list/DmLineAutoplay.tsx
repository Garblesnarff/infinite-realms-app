import { type FC, useEffect, useRef, useState } from 'react';

import {
  LISTEN_BUTTON_LABEL,
  autoplayVoiceAction,
  clickTargetElement,
  clearQueuedDmAutoplay,
  isNarrationTurnedOff,
  newestDmLineToSpeak,
  rememberMessageIds,
  requestDmAutoplay,
} from './dm-line-autoplay';

import type { ChatMessage } from '@/types/game';

import { useOptionalAuth } from '@/contexts/AuthContext';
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
 * After Listen, speak each new DM line once. Lines already on screen stay quiet.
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
  const messagesRef = useRef(messages);
  const writingRef = useRef(isDmWriting);
  messagesRef.current = messages;
  writingRef.current = isDmWriting;
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    const onClick = (event: MouseEvent): void => {
      const target = clickTargetElement(event.target);
      if (!target) return;
      const button = target.closest('button');
      if (button?.getAttribute('aria-label') !== LISTEN_BUTTON_LABEL) return;
      const hidden = withheldDmRollReplies(messagesRef.current);
      rememberMessageIds(messagesRef.current, seenRef.current, hidden);
      // The row on screen during a stream is still the preview. Leave it unspoken
      // so the finished line, which reuses that id, can play once.
      if (writingRef.current) {
        const live = newestDmLineToSpeak(messagesRef.current, new Set(), hidden);
        if (live?.id) seenRef.current.delete(live.id);
      }
      setArmed(true);
    };
    document.addEventListener('click', onClick, true);
    return () => {
      document.removeEventListener('click', onClick, true);
      clearQueuedDmAutoplay();
    };
  }, []);

  useEffect(() => {
    // messagesReady stays true only on the first page. Remember that the transcript
    // has loaded, then keep running after "load older" sets it false.
    if (messagesReady) seenReadyRef.current = true;
    if (!seenReadyRef.current || isDmWriting) return;
    const hidden = withheldDmRollReplies(messages);
    // After "Not now" no line starts by itself: only a Listen click shows the notice again.
    if (!armed || isNarrationTurnedOff() || isAiVoiceNoticeDeclined()) {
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
  }, [armed, auth, isDmWriting, messages, messagesReady]);

  return null;
};
