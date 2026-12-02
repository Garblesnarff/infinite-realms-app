import {
  deduplicateNarrativeParagraphs,
  normalizeNarrativeText,
} from './deduplicate-narrative-paragraphs';
import { smartSplitParagraph } from './smart-split-paragraph';

/**
 * Convert JSON-style backslash-escape sequences that the AI occasionally emits
 * in narrative text (e.g. \" → ", \' → ', \\n → newline, \\t → tab).
 * Applied before other sanitizers so downstream logic sees clean text.
 */
export const unescapeJsonLiteralChars = (text: string): string =>
  text.replace(/\\"/g, '"').replace(/\\'/g, "'").replace(/\\n/g, '\n').replace(/\\t/g, '\t');

/**
 * Remove leaked verbalized sampling brainstorming patterns from AI response.
 * Safety filter to catch any internal reasoning that slips through.
 */
export const cleanBrainstorming = (text: string): string => {
  let cleaned = text;

  // Remove numbered scenario lists with probabilities
  // Pattern: "1. Scenario description (prob: 0.XX)"
  cleaned = cleaned.replace(/^\d+\.\s+[^(]+\(prob:\s*0\.\d+\)[^\n]*\n?/gm, '');

  // Remove "Selected:" or "Chosen:" lines
  cleaned = cleaned.replace(
    /^(?:Selected|Chosen|Final selection|I'll go with|Internal brainstorming):[^\n]*\n?/gim,
    '',
  );

  // Remove any remaining XML-like tags from verbalized sampling
  cleaned = cleaned.replace(/<\/?(?:brainstorming|narrative|options)>/gi, '');

  return cleaned.trim();
};

/**
 * The paragraph list the DM bubble renders. formatNarrative and the segment
 * gate both call this, so a dropped or merged paragraph cannot show in one
 * and hide in the other.
 */
export function narrativeParagraphs(trimmed: string): string[] {
  let paragraphs = trimmed
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean);

  paragraphs = deduplicateNarrativeParagraphs(paragraphs);

  if (paragraphs.length > 1) {
    const last = paragraphs[paragraphs.length - 1];
    if (last !== undefined && normalizeNarrativeText(last) === normalizeNarrativeText(trimmed)) {
      paragraphs = paragraphs.slice(0, -1);
    }
  }

  const split = paragraphs.length
    ? paragraphs.flatMap((block) => {
        const needsSmartSplit =
          (!block.includes('\n') && block.length > 400) ||
          (paragraphs.length === 1 && block.length > 350);
        return needsSmartSplit ? smartSplitParagraph(block) : [block];
      })
    : [];

  if (split.length > 1) {
    const joinedOthers = normalizeNarrativeText(split.slice(0, -1).join(' '));
    const finalBlock = normalizeNarrativeText(split[split.length - 1] ?? '');
    if (joinedOthers && joinedOthers === finalBlock) {
      split.pop();
    }
  }

  return split;
}

/**
 * True when formatNarrative would hide or merge prose. Segment spans skip that
 * cleaning, so a message this flags keeps its paragraphs.
 */
export function narrativeCleaningChangesText(text: string): boolean {
  const rawText = text?.trim?.() ?? '';
  const stripped = cleanBrainstorming(unescapeJsonLiteralChars(rawText));
  return (
    normalizeNarrativeText(narrativeParagraphs(stripped).join('\n\n')) !==
    normalizeNarrativeText(rawText)
  );
}
