/**
 * What a voice leaves out (#63). A voice that loses story is worse than a voice that says a number,
 * so everything is spoken but a short closed list that is certainly not story. No sentence is
 * split, and no number leaves a sentence. Only the voice uses this: the screen does not change.
 */
import type { AISegment } from '../voice-routing';

import { stripAssetTags } from '@/lib/utils';
import { stripEngineGeneratedLines } from '@/utils/engine-lines';

/** Lettered choices that end the reply. The screen shows them as buttons (parseMessageOptions). */
const LAST_CHOICES =
  /\n[ \t]*(?:\*\*)?A\.(?:\*\*)?[ \t]+\S[^\n]*(?:(?:\n[ \t]*)+(?:\*\*)?[B-Z]\.(?:\*\*)?[ \t]+\S[^\n]*)+\s*$/;
const ROLL_BLOCK = /```ROLL_REQUESTS_V1[\s\S]*?```/g;
/** The request for the picture, on a line of its own. */
const VISUAL_PROMPT = /^[ \t]*(?:\*\*)?VISUAL PROMPT:.*$/gm;
/** "[HP 18/20] [Clock 0/6] [Scene: The Garden]" on its own, or after the last sentence of a line. */
const TRACKER_LINE = /(^|[.!?…]["'”’)]?)[ \t]*((?:\[[^[\]\n]{1,96}\][ \t]*)+)$/gm;
const TRACKER = /\[(?:HP|Clock|Scene)\b/;

const TARGET = String.raw`(?:DC|AC)\s?\d+`;
const VERSUS = String.raw`\d+\s+vs\.?\s+${TARGET}`;
const ROLL = String.raw`(?:\d*d\d+(?:\s?[+−-]\s?\d+)?|${VERSUS}|${TARGET})`;
/** "(1d20+4, DC 14)", "(7 vs DC 14)": brackets with nothing else in them. */
const ROLL_BRACKETS = new RegExp(String.raw`[ \t]?\(${ROLL}(?:,\s?${ROLL})*\)`, 'g');

const storyOnly = (text: string): string =>
  stripAssetTags(stripEngineGeneratedLines(text))
    .replace(ROLL_BLOCK, '')
    .replace(VISUAL_PROMPT, '')
    .replace(TRACKER_LINE, (line, before: string, groups: string) =>
      TRACKER.test(groups) ? before : line,
    )
    .replace(ROLL_BRACKETS, '')
    .trim();

/** The segments a voice may speak. A quote in a choice splits the list over several segments. */
export function storyOnlySegments<T extends Pick<AISegment, 'text'>>(segments: readonly T[]): T[] {
  let left = segments
    .map(({ text }) => text)
    .join('')
    .replace(LAST_CHOICES, '').length;
  return segments.flatMap((segment) => {
    const text = storyOnly(segment.text.slice(0, Math.max(0, left)));
    left -= segment.text.length;
    return text ? [{ ...segment, text }] : [];
  });
}
