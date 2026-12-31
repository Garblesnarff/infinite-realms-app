/**
 * Voice Audio Control Hook
 *
 * Extracted from useProgressiveVoice to handle low-level audio mechanics.
 * Manages HTMLAudioElement lifecycle, volume, and playback controls.
 */
import React from 'react';

import { useLocalStorage } from './use-local-storage';
import { logger } from '../lib/logger';

import type { VoiceSegment } from '@/services/voice-routing';

import { readVoiceRate } from '@/features/settings/voice-preferences';
import { createLiveSound } from '@/services/voice/live-sound';
import {
  clearNarrationHighlight,
  setNarrationHighlight,
} from '@/services/voice/narration-highlight';
import {
  VOICE_PREPARE_TIMEOUT_MESSAGE,
  VOICE_START_TIMEOUT_MS,
} from '@/services/voice/voice-prepare';

export interface AudioControlProps {
  onSegmentStart?: (index: number) => void;
  onSegmentEnd?: (index: number, audioUrl: string) => void;
  onPlaybackPause?: () => void;
  onPlaybackResume?: () => void;
  onPlaybackStop?: () => void;
}

export const useVoiceAudioControl = (props: AudioControlProps = {}) => {
  const { onSegmentStart, onSegmentEnd, onPlaybackPause, onPlaybackResume, onPlaybackStop } = props;

  // Persistent settings
  const [volume, setVolume] = useLocalStorage<number>('progressive-voice-volume', 1);
  const [isMuted, setIsMuted] = useLocalStorage<boolean>('progressive-voice-muted', false);

  // Audio refs
  const currentAudio = React.useRef<HTMLAudioElement | null>(null);
  const [sound] = React.useState(() => createLiveSound(isMuted ? 0 : volume));
  const cancelCurrentSegment = React.useRef<(() => void) | null>(null);
  // One player for every line. Safari plays a new element only right after a tap or after the line
  // before it, so a line that came late was silent. An element from a tap stays allowed (#1941).
  const tableAudio = React.useRef<HTMLAudioElement | null>(null);

  /** iPhones keep `volume` at 1, so silence needs `muted` too (#1941). */
  const applySound = React.useCallback(
    (audio: HTMLAudioElement) => {
      audio.volume = sound.level();
      audio.muted = sound.level() === 0;
    },
    [sound],
  );
  // Each line of a running Listen reads the sound when it starts; the current one changes here.
  React.useEffect(() => {
    sound.set(isMuted ? 0 : volume);
    if (currentAudio.current) applySound(currentAudio.current);
  }, [isMuted, volume, sound, applySound]);

  /**
   * Initialize audio context during user interaction for browser autoplay compliance
   */
  const initializeAudioContext = React.useCallback(() => {
    logger.info('🎵 Initializing audio context during user interaction');

    if (!tableAudio.current) {
      const audio = new Audio();
      applySound(audio);
      // Safari marks the element as allowed when it is loaded in the tap, also with no address.
      audio.load();
      tableAudio.current = audio;
      logger.info('✅ Pre-created audio element during user interaction');
    }

    return tableAudio.current;
  }, [applySound]);

  // "Read new DM messages aloud" has no tap of its own: the first tap on the page makes the player.
  React.useEffect(() => {
    const options = { capture: true, once: true };
    window.addEventListener('click', initializeAudioContext, options);
    window.addEventListener('keydown', initializeAudioContext, options);
    return () => {
      window.removeEventListener('click', initializeAudioContext, options);
      window.removeEventListener('keydown', initializeAudioContext, options);
    };
  }, [initializeAudioContext]);

  /**
   * Play a single audio segment
   */
  const playAudioSegment = React.useCallback(
    (segment: VoiceSegment, index: number): Promise<void> => {
      return new Promise<void>((resolve, reject) => {
        if (!segment.audioUrl) {
          logger.warn(`⚠️ No audio URL for segment ${index + 1}`);
          resolve();
          return;
        }

        logger.info(
          `▶️ Playing segment ${index + 1}: ${segment.character} - "${segment.text.substring(0, 50)}..."`,
        );

        cancelCurrentSegment.current?.();
        // An element made here had no tap, so it is not kept: the next tap must make the player.
        const audio = tableAudio.current ?? new Audio();
        currentAudio.current = audio;
        // The lines share the element, so each one knows by itself if it still plays.
        let isPlaying = true;
        let isLoaded = false;

        const onLoadedData = () => {
          if (!isPlaying) return;
          isLoaded = true;
          logger.info(`📦 Audio loaded for segment ${index + 1}`);
          applySound(audio);
          audio.playbackRate = readVoiceRate();

          audio
            .play()
            .then(() => {
              if (!isPlaying) return;
              clearTimeout(startTimer);
              onSegmentStart?.(index);
              logger.info(`🎵 Successfully started playing segment ${index + 1}`);
            })
            .catch((playError) => {
              if (!isPlaying) return;
              clearNarrationHighlight();
              logger.error(`❌ Failed to start playing segment ${index + 1}:`, playError);
              cleanup();
              reject(playError);
            });
        };

        const onEnded = () => {
          if (!isPlaying) return;
          clearNarrationHighlight();
          logger.info(`✅ Segment ${index + 1} finished playing`);

          // Clean up the URL after playing
          if (segment.audioUrl) {
            URL.revokeObjectURL(segment.audioUrl);
          }

          cleanup();
          if (onSegmentEnd) {
            onSegmentEnd(index, segment.audioUrl!);
          }
          resolve();
        };

        const onError = (error: Event) => {
          if (!isPlaying) return;
          clearNarrationHighlight();
          logger.error(`❌ Audio error for segment ${index + 1}:`, error);
          cleanup();
          reject(new Error('Audio could not play'));
        };

        const onAbort = () => {
          if (!isPlaying) return;
          clearNarrationHighlight();
          logger.info(`🛑 Audio aborted for segment ${index + 1}`);
          cleanup();
          resolve();
        };

        // The load of this line aborts the line before it: that is not a stop of this one.
        const onNativeAbort = () => {
          if (isLoaded) onAbort();
        };

        // #1941: some phones neither load nor refuse a clip.
        const startTimer = setTimeout(() => {
          if (!isPlaying) return;
          clearNarrationHighlight();
          cleanup();
          audio.pause();
          reject(new Error(VOICE_PREPARE_TIMEOUT_MESSAGE));
        }, VOICE_START_TIMEOUT_MS);

        const cleanup = () => {
          isPlaying = false;
          clearTimeout(startTimer);
          audio.removeEventListener('loadeddata', onLoadedData);
          audio.removeEventListener('ended', onEnded);
          audio.removeEventListener('error', onError);
          audio.removeEventListener('abort', onNativeAbort);
          currentAudio.current = null;
          cancelCurrentSegment.current = null;
        };

        cancelCurrentSegment.current = onAbort;
        audio.addEventListener('loadeddata', onLoadedData, { once: true });
        audio.addEventListener('ended', onEnded);
        audio.addEventListener('error', onError);
        audio.addEventListener('abort', onNativeAbort);

        setNarrationHighlight(segment.source?.index ?? index, segment.source?.text ?? segment.text);
        audio.src = segment.audioUrl;
        audio.load();
      });
    },
    [applySound, onSegmentStart, onSegmentEnd],
  );

  /**
   * Pause current playback
   */
  const pausePlayback = React.useCallback(() => {
    logger.info('⏸️ Pausing progressive voice playback');
    if (currentAudio.current) {
      currentAudio.current.pause();
    }
    if (onPlaybackPause) {
      onPlaybackPause();
    }
  }, [onPlaybackPause]);

  /**
   * Resume current playback
   */
  const resumePlayback = React.useCallback(async () => {
    logger.info('▶️ Resuming progressive voice playback');
    if (currentAudio.current) {
      try {
        await currentAudio.current.play();
        if (onPlaybackResume) {
          onPlaybackResume();
        }
        return true;
      } catch (error) {
        logger.error('❌ Failed to resume audio:', error);
        return false;
      }
    }
    return false;
  }, [onPlaybackResume]);

  /**
   * Stop current playback
   */
  const stopPlayback = React.useCallback(
    (segments: VoiceSegment[]) => {
      logger.info('🛑 Stopping progressive voice playback');

      clearNarrationHighlight();
      if (currentAudio.current) {
        currentAudio.current.pause();
        currentAudio.current.currentTime = 0;
        cancelCurrentSegment.current?.();
      }

      segments.forEach((segment) => {
        if (segment.audioUrl) {
          URL.revokeObjectURL(segment.audioUrl);
        }
      });

      if (onPlaybackStop) {
        onPlaybackStop();
      }
    },
    [onPlaybackStop],
  );

  /**
   * Volume control
   */
  const handleSetVolume = React.useCallback(
    (newVolume: number) => {
      const clampedVolume = Math.max(0, Math.min(1, newVolume));
      setVolume(clampedVolume);
    },
    [setVolume],
  );

  /**
   * Mute toggle
   */
  const toggleMute = React.useCallback(() => {
    const newMutedState = !isMuted;
    setIsMuted(newMutedState);
  }, [isMuted, setIsMuted]);

  return React.useMemo(
    () => ({
      volume,
      isMuted,
      sound,
      currentAudio,
      initializeAudioContext,
      playAudioSegment,
      pausePlayback,
      resumePlayback,
      stopPlayback,
      handleSetVolume,
      toggleMute,
    }),
    [
      volume,
      isMuted,
      sound,
      currentAudio,
      initializeAudioContext,
      playAudioSegment,
      pausePlayback,
      resumePlayback,
      stopPlayback,
      handleSetVolume,
      toggleMute,
    ],
  );
};
