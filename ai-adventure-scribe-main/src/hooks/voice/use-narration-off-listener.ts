import React from 'react';

import { NARRATION_OFF_EVENT } from '@/services/voice/voice-mode-store';

/** The AI-voice notice turns narration off without mounting inside the voice hook. */
export function useNarrationOffListener<T extends { isVoiceEnabled: boolean }>(
  setIsVoiceEnabled: (value: boolean) => void,
  setState: React.Dispatch<React.SetStateAction<T>>,
  stopPlaybackRef: React.MutableRefObject<() => void>,
): void {
  React.useEffect(() => {
    const onOff = (): void => {
      setIsVoiceEnabled(false);
      setState((prev) => ({ ...prev, isVoiceEnabled: false }));
      stopPlaybackRef.current();
    };
    window.addEventListener(NARRATION_OFF_EVENT, onOff);
    return () => window.removeEventListener(NARRATION_OFF_EVENT, onOff);
  }, [setIsVoiceEnabled, setState, stopPlaybackRef]);
}
