import React, { createContext, useContext, useState, useCallback, useMemo } from 'react';

import type { NarrationSegment } from '@/hooks/use-ai-response';
import type { ListenRequest } from '@/hooks/voice/use-voice-processing';

import { useOptionalAuth } from '@/contexts/AuthContext';
import { convertNarrationToAISegments } from '@/features/game-session/components/audio/voice-utils';
import { useProgressiveVoice } from '@/hooks/use-progressive-voice';
import { canUseLocalPremiumFallback } from '@/services/voice/speech-synthesis-voice';
import {
  clearStandardConsentResume,
  isStandardVoiceActive,
  needsStandardVoiceConsent,
  requestStandardVoiceConsent,
  setNarrationAccountPlan,
  setStandardConsentResume,
} from '@/services/voice/voice-mode-store';
import { extractNarrativeContent } from '@/utils/parseMessageOptions';

interface VoiceContextType {
  currentPlayingId: string | null;
  isPlaying: boolean;
  isPaused: boolean;
  playMessage: (messageId: string, text: string, narrationSegments?: NarrationSegment[]) => void;
  pauseMessage: () => void;
  stopMessage: () => void;
  volume: number;
  isMuted: boolean;
  setVolume: (volume: number) => void;
  toggleMute: () => void;
  /** True while the clip for currentPlayingId is being fetched or generated. */
  isProcessing: boolean;
  /** The failure for currentPlayingId, or null. Cleared when that message plays again. */
  playbackError: string | null;
  standardFallbackMessageId?: string | null;
  /** Plays the last requested message again, for the Retry control after an error. */
  retryMessage: () => void;
}

const VoiceContext = createContext<VoiceContextType | undefined>(undefined);

export function useVoiceContext() {
  const context = useContext(VoiceContext);
  if (context === undefined) {
    throw new Error('useVoiceContext must be used within a VoiceProvider');
  }
  return context;
}

interface VoiceProviderProps {
  children: React.ReactNode;
  sessionId?: string;
}

export function VoiceProvider({ children, sessionId }: VoiceProviderProps) {
  const [currentPlayingId, setCurrentPlayingId] = useState<string | null>(null);
  const [standardFallbackMessageId, setStandardFallbackMessageId] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState<string>('');
  const lastRequestRef = React.useRef<{
    messageId: string;
    text: string;
    narrationSegments?: NarrationSegment[];
  } | null>(null);
  const consentResumeRef = React.useRef<(() => void) | null>(null);
  // Paid plans stay on Premium. Any other known plan, including one still loading, uses Kokoro.
  const auth = useOptionalAuth();
  if (auth) setNarrationAccountPlan(auth.userPlan);

  // Use the existing progressive voice hook
  const {
    isPlaying,
    isPaused,
    isProcessing,
    error: playbackError,
    errorCount,
    playedPremiumFallback,
    volume,
    isMuted,
    speakAISegments,
    speakPlainText,
    pausePlayback,
    resumePlayback,
    stopPlayback,
    setVolume,
    toggleMute,
    initializeAudioContext,
  } = useProgressiveVoice({ sessionId });

  const playMessage = useCallback(
    (
      messageId: string,
      text: string,
      narrationSegments?: NarrationSegment[],
      continuation?: ListenRequest,
    ) => {
      // Autoplay can catch up after Listen while the same message is still active.
      if (
        !continuation &&
        currentPlayingId === messageId &&
        !isPaused &&
        (isProcessing || isPlaying)
      )
        return;
      if (continuation && continuation.sessionId !== sessionId) return;
      const request: ListenRequest = continuation ?? { sessionId };
      // Initialize audio context for browser compatibility
      initializeAudioContext();
      lastRequestRef.current = { messageId, text, narrationSegments };
      // If the Standard voice needs the AI-voice notice, OK plays this line (#1941).
      if (consentResumeRef.current) clearStandardConsentResume(consentResumeRef.current);
      const resume = () => {
        if (consentResumeRef.current === resume) {
          playMessageRef.current?.(messageId, text, narrationSegments, request);
        }
      };
      consentResumeRef.current = resume;
      setStandardConsentResume(resume);

      // If this is the same message and it's paused, resume it
      if (currentPlayingId === messageId && isPaused) {
        resumePlayback();
        return;
      }

      // Stop current message if different message is playing
      if (currentPlayingId && currentPlayingId !== messageId) {
        stopPlayback();
      }

      setAnnouncement('');
      setStandardFallbackMessageId(null);
      if (
        isStandardVoiceActive() &&
        !canUseLocalPremiumFallback() &&
        needsStandardVoiceConsent({ previewClick: true })
      ) {
        requestStandardVoiceConsent();
        return;
      }
      setCurrentPlayingId(messageId);

      // Use AI segments if available, otherwise fall back to plain text
      if (narrationSegments && narrationSegments.length > 0) {
        const aiSegments = convertNarrationToAISegments(narrationSegments);
        speakAISegments(aiSegments, request);
      } else {
        // Extract narrative content as a safeguard (in case full text with options is passed)
        const narrativeText = extractNarrativeContent(text);
        speakPlainText(narrativeText, request);
      }
    },
    [
      sessionId,
      currentPlayingId,
      isPlaying,
      isProcessing,
      isPaused,
      resumePlayback,
      stopPlayback,
      initializeAudioContext,
      speakAISegments,
      speakPlainText,
    ],
  );

  const playMessageRef = React.useRef<typeof playMessage>();
  playMessageRef.current = playMessage;

  React.useEffect(
    () => () => {
      if (consentResumeRef.current) clearStandardConsentResume(consentResumeRef.current);
      consentResumeRef.current = null;
    },
    [],
  );

  const pauseMessage = useCallback(() => {
    pausePlayback();
    setAnnouncement('Message playback paused');
  }, [pausePlayback]);

  const stopMessage = useCallback(() => {
    stopPlayback();
    setCurrentPlayingId(null);
    setAnnouncement('Message playback stopped');
  }, [stopPlayback]);

  const retryMessage = useCallback(() => {
    const last = lastRequestRef.current;
    if (last) playMessage(last.messageId, last.text, last.narrationSegments);
  }, [playMessage]);

  // The hook keeps one error for the whole player. A new error belongs to the message that was
  // current when it first appeared, so a failure from one message never shows on another.
  const seenErrorRef = React.useRef<string | undefined>(undefined);
  // The same words on two messages are two errors (#1941).
  const seenCountRef = React.useRef<number | undefined>(undefined);
  const [errorOwnerId, setErrorOwnerId] = useState<string | null>(null);
  const isNewError =
    !!playbackError &&
    (playbackError !== seenErrorRef.current || errorCount !== seenCountRef.current);
  const errorOwner = isNewError ? currentPlayingId : errorOwnerId;
  React.useEffect(() => {
    if (!playbackError) {
      seenErrorRef.current = undefined;
      return;
    }
    if (playbackError !== seenErrorRef.current || errorCount !== seenCountRef.current) {
      seenErrorRef.current = playbackError;
      seenCountRef.current = errorCount;
      setErrorOwnerId(errorOwner);
    }
  }, [playbackError, errorCount, errorOwner]);
  const ownedError = playbackError && errorOwner === currentPlayingId ? playbackError : null;

  // Handle when playback ends naturally (but not when paused). A failed clip keeps its
  // message id so the failure and Retry stay on that message.
  React.useEffect(() => {
    if (!isPlaying && !isProcessing && !isPaused && currentPlayingId && !ownedError) {
      // Audio finished naturally (not paused)
      setCurrentPlayingId(null);
    }
  }, [isPlaying, isProcessing, isPaused, currentPlayingId, ownedError]);

  /**
   * ⚡ Bolt: Memoize the context value to prevent unnecessary re-renders
   * of all consumers when VoiceProvider's parent re-renders.
   */
  React.useEffect(() => {
    if (isPlaying && playedPremiumFallback) setStandardFallbackMessageId(currentPlayingId);
  }, [currentPlayingId, isPlaying, playedPremiumFallback]);

  const contextValue: VoiceContextType = useMemo(
    () => ({
      currentPlayingId,
      isPlaying: isPlaying && !!currentPlayingId,
      isPaused: isPaused && !!currentPlayingId,
      playMessage,
      pauseMessage,
      stopMessage,
      volume,
      isMuted,
      setVolume,
      toggleMute,
      isProcessing: isProcessing && !!currentPlayingId,
      playbackError: ownedError,
      standardFallbackMessageId,
      retryMessage,
    }),
    [
      currentPlayingId,
      isPlaying,
      isPaused,
      playMessage,
      pauseMessage,
      stopMessage,
      volume,
      isMuted,
      setVolume,
      toggleMute,
      isProcessing,
      ownedError,
      standardFallbackMessageId,
      retryMessage,
    ],
  );

  return (
    <VoiceContext.Provider value={contextValue}>
      {children}

      {/* Screen reader announcements */}
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {isPlaying && currentPlayingId ? 'Playing message with text-to-speech' : announcement}
      </div>
    </VoiceContext.Provider>
  );
}
