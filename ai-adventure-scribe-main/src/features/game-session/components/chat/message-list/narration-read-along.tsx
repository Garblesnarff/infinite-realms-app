import { createContext, useContext, type JSX, type ReactNode } from 'react';

import type { NarrationSegment } from '@/hooks/use-ai-response';

import {
  useNarrationHighlight,
  type NarrationHighlight,
} from '@/services/voice/narration-highlight';
import { resolveNarrationSegments } from '@/utils/narration-segments';

const NarrationSegmentsContext = createContext<NarrationSegment[] | null>(null);

type SegmentCarrier = {
  narrationSegments?: NarrationSegment[];
  context?: {
    narration_segments?: NarrationSegment[] | null;
  } | null;
};

/** Gives the DM bubble the segments already stored on the message. */
export function NarrationSegmentsProvider({
  message,
  children,
}: {
  message: SegmentCarrier;
  children: ReactNode;
}): JSX.Element {
  const segments = resolveNarrationSegments(message) ?? null;
  return (
    <NarrationSegmentsContext.Provider value={segments}>
      {children}
    </NarrationSegmentsContext.Provider>
  );
}

const speaking = (highlight: NarrationHighlight, index: number, text: string): boolean =>
  highlight !== null && highlight.index === index && highlight.text === text;

/**
 * One paragraph of the DM bubble. When the message has narration_segments, the
 * first block renders those strings as spans. The span whose audio is playing
 * is marked. Without segments, the paragraph is the same text as before.
 */
export function NarrationProse({
  index,
  children,
}: {
  index: number;
  children: ReactNode;
}): JSX.Element | null {
  const segments = useContext(NarrationSegmentsContext);
  const highlight = useNarrationHighlight();

  if (segments && segments.length > 0) {
    if (index !== 0) return null;
    return (
      <div className="space-y-1">
        {segments.map((segment, segmentIndex) => {
          const isSpeaking = speaking(highlight, segmentIndex, segment.text);
          return (
            <span
              key={`segment-${segmentIndex}`}
              data-narration-segment={segmentIndex}
              aria-current={isSpeaking ? 'true' : undefined}
              className={isSpeaking ? 'block rounded bg-infinite-gold/20' : 'block'}
            >
              {segment.text}
            </span>
          );
        })}
      </div>
    );
  }

  return <>{children}</>;
}
