import { createContext, useContext, type JSX, type ReactNode } from 'react';

import { formatInline } from './format-inline';
import { narrativeCleaningChangesText } from './narrative-cleaning';
import { prepareChatDisplayText } from './prepare-chat-display-text';
import { sanitizeEmphasisDelimiters } from './sanitize-emphasis';

import type { NarrationSegment } from '@/hooks/use-ai-response';

import {
  useNarrationHighlight,
  type NarrationHighlight,
} from '@/services/voice/narration-highlight';
import { resolveNarrationSegments } from '@/utils/narration-segments';

const NarrationSegmentsContext = createContext<NarrationSegment[] | null>(null);

type SegmentCarrier = {
  text?: string;
  narrationSegments?: NarrationSegment[];
  context?: {
    narration_segments?: NarrationSegment[] | null;
  } | null;
};

const normalizeWhitespace = (value: string): string => value.replace(/\s+/g, ' ').trim();

/** True when the segments are the same words as the prose the bubble already shows. */
function segmentsMatchShownText(segments: readonly { text: string }[], shown: string): boolean {
  if (segments.length === 0) return false;
  const joined = segments.map((segment) => prepareChatDisplayText(segment.text).text).join(' ');
  return normalizeWhitespace(joined) === normalizeWhitespace(shown);
}

/** Gives the DM bubble the segments already stored on the message. */
export function NarrationSegmentsProvider({
  message,
  shown,
  children,
}: {
  message: SegmentCarrier;
  /** The prose the bubble shows (`displayContent`), not the raw message. */
  shown: string;
  children: ReactNode;
}): JSX.Element {
  const segments = resolveNarrationSegments(message);
  const prepared = prepareChatDisplayText(shown).text;
  const usable =
    segments &&
    segmentsMatchShownText(segments, prepared) &&
    !narrativeCleaningChangesText(prepared)
      ? segments
      : null;
  return (
    <NarrationSegmentsContext.Provider value={usable}>{children}</NarrationSegmentsContext.Provider>
  );
}

const speaking = (highlight: NarrationHighlight, index: number, text: string): boolean =>
  highlight !== null && highlight.index === index && highlight.text === text;

/** Asset tags and emphasis marks, through the same steps as a DM paragraph. */
function formatSegmentText(text: string): ReactNode {
  const prepared = sanitizeEmphasisDelimiters(prepareChatDisplayText(text).text);
  return formatInline(prepared);
}

/**
 * One paragraph of the DM bubble. Segments replace the paragraphs only when
 * they are the same words. Otherwise every paragraph stays.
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
              {formatSegmentText(segment.text)}
            </span>
          );
        })}
      </div>
    );
  }

  return <>{children}</>;
}
