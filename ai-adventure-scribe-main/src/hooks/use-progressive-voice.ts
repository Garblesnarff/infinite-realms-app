/**
 * Progressive Voice Hook
 *
 * Simplified voice synthesis with progressive audio generation and playback.
 * Replaces the complex useMultiVoice hook with a cleaner, more reliable approach.
 *
 * Key features:
 * - Progressive generation: Generate and play audio segments one at a time
 * - Single processing path: No complex parsing, just AI segments -> VoiceDirector -> Audio
 * - Robust fallbacks: Every step has error recovery
 * - Fast feedback: Audio starts playing immediately
 *
 * @author AI Dungeon Master Team
 */

import React from 'react';

import { useToast } from './use-toast';
import { useVoiceAudioControl } from './use-voice-audio-control';
import { useVoiceProcessing } from './voice/use-voice-processing';

import type { VoiceSegment } from '@/services/voice-routing';

import { VoiceDirector } from '@/services/voice-director';

export interface ProgressiveVoiceState {
  segments: VoiceSegment[];
  currentSegmentIndex: number;
  isPlaying: boolean;
  isPaused: boolean;
  isProcessing: boolean;
  isStalled: boolean;
  volume: number;
  isMuted: boolean;
  error?: string;
  /** Goes up with each error, so the same words twice are two errors. */
  errorCount?: number;
  playedPremiumFallback?: boolean;
}

export const useProgressiveVoice = ({ sessionId }: { sessionId?: string } = {}) => {
  const { toast } = useToast();

  const onSegmentStart = React.useCallback((index: number) => {
    setState((prev) => ({
      ...prev,
      isPlaying: true,
      currentSegmentIndex: index,
      playedPremiumFallback: prev.playedPremiumFallback || prev.segments[index]?.premiumFallback,
      segments: prev.segments.map((s, idx) => ({
        ...s,
        isPlaying: idx === index,
      })),
    }));
  }, []);

  const onSegmentEnd = React.useCallback((_index: number) => {
    setState((prev) => ({
      ...prev,
      segments: prev.segments.map((s) => ({ ...s, isPlaying: false })),
    }));
  }, []);

  const onPlaybackPause = React.useCallback(() => {
    setState((prev) => ({
      ...prev,
      isPlaying: false,
      isPaused: true,
    }));
  }, []);

  const onPlaybackResume = React.useCallback(() => {
    setState((prev) => ({
      ...prev,
      isPlaying: true,
      isPaused: false,
    }));
  }, []);

  const onPlaybackStop = React.useCallback(() => {
    setState((prev) => ({
      ...prev,
      isPlaying: false,
      isPaused: false,
      isProcessing: false,
      isStalled: false,
      currentSegmentIndex: -1,
      segments: [],
    }));
  }, []);

  /**
   * Initialize Audio Control Hook
   */
  const {
    volume,
    isMuted,
    sound,
    currentAudio,
    initializeAudioContext,
    playAudioSegment,
    pausePlayback: basePausePlayback,
    resumePlayback: baseResumePlayback,
    stopPlayback: baseStopPlayback,
    handleSetVolume,
    toggleMute: baseToggleMute,
  } = useVoiceAudioControl({
    onSegmentStart,
    onSegmentEnd,
    onPlaybackPause,
    onPlaybackResume,
    onPlaybackStop,
  });

  // State
  const [state, setState] = React.useState<ProgressiveVoiceState>({
    segments: [],
    currentSegmentIndex: -1,
    isPlaying: false,
    isPaused: false,
    isProcessing: false,
    isStalled: false,
    volume,
    isMuted,
  });

  // Keep state in sync with audio control hook
  React.useEffect(() => {
    setState((prev) => ({ ...prev, volume, isMuted }));
  }, [volume, isMuted]);

  // Cleanup must not be coupled to the changing segment array. Keeping the
  // latest callback here lets the unmount effect run once while still
  // stopping the segments that are current when the hook is disposed.
  const stopPlaybackRef = React.useRef<() => void>(() => undefined);

  const voiceProcessingStopPlayback = React.useCallback(() => {
    baseStopPlayback(state.segments);
  }, [state.segments, baseStopPlayback]);

  // Voice processing orchestration
  const { speakAISegments, speakPlainText, resumePlayback, abortController } = useVoiceProcessing({
    state,
    setState,
    toast,
    playAudioSegment,
    initializeAudioContext,
    stopPlayback: voiceProcessingStopPlayback,
    baseResumePlayback,
    currentAudio,
    sound,
    sessionId,
  });

  const abortProcessing = React.useCallback(() => {
    abortController.current?.abort();
  }, [abortController]);

  /**
   * Stop current playback completely
   */
  const stopPlayback = React.useCallback(() => {
    baseStopPlayback(state.segments);

    // Abort any ongoing processing
    abortProcessing();
  }, [state.segments, baseStopPlayback, abortProcessing]);

  React.useEffect(() => {
    stopPlaybackRef.current = stopPlayback;
  }, [stopPlayback]);

  /**
   * Pause current playback without losing state
   */
  const pausePlayback = React.useCallback(() => {
    if (state.segments[state.currentSegmentIndex]?.provider === 'speech-synthesis') {
      window.speechSynthesis.pause();
    }
    basePausePlayback();
  }, [basePausePlayback, state.currentSegmentIndex, state.segments]);

  /**
   * Mute toggle
   */
  const toggleMute = React.useCallback(() => {
    baseToggleMute();
  }, [baseToggleMute]);

  // Cleanup on unmount
  React.useEffect(() => {
    return () => {
      abortProcessing();
      stopPlaybackRef.current();
    };
  }, [abortProcessing]);

  return React.useMemo(
    () => ({
      // State
      segments: state.segments,
      currentSegmentIndex: state.currentSegmentIndex,
      isPlaying: state.isPlaying,
      isPaused: state.isPaused,
      isProcessing: state.isProcessing,
      isStalled: state.isStalled,
      volume: state.volume,
      isMuted: state.isMuted,
      error: state.error,
      errorCount: state.errorCount,
      playedPremiumFallback: state.playedPremiumFallback,

      // Actions
      speakAISegments, // Main function for AI-generated segments
      speakPlainText, // Fallback for plain text
      pausePlayback, // Pause without losing state
      resumePlayback, // Resume from pause
      stopPlayback, // Stop completely
      setVolume: handleSetVolume,
      toggleMute,
      // Voice management utilities
      getCharacterVoiceMappings: VoiceDirector.getCharacterVoiceMappings,
      clearCharacterVoiceMappings: VoiceDirector.clearCharacterVoiceMappings,
      getAvailableVoiceCategories: VoiceDirector.getAvailableVoiceCategories,
      initializeAudioContext, // Initialize audio context during user interaction

      // Audio cache management
      clearAudioCache: VoiceDirector.clearAudioCache,
      getAudioCacheStats: VoiceDirector.getAudioCacheStats,
    }),
    [
      state.segments,
      state.currentSegmentIndex,
      state.isPlaying,
      state.isPaused,
      state.isProcessing,
      state.isStalled,
      state.volume,
      state.isMuted,
      state.error,
      state.errorCount,
      state.playedPremiumFallback,
      speakAISegments,
      speakPlainText,
      pausePlayback,
      resumePlayback,
      stopPlayback,
      handleSetVolume,
      toggleMute,
      initializeAudioContext,
    ],
  );
};
