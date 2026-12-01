import {
  deduplicateNarrativeParagraphs,
  normalizeNarrativeText,
} from './deduplicate-narrative-paragraphs';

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
 * True when formatNarrative would hide or merge prose. Segment spans skip that
 * cleaning, so a message this flags keeps its paragraphs.
 */
export function narrativeCleaningChangesText(text: string): boolean {
  const rawText = text?.trim?.() ?? '';
  const stripped = cleanBrainstorming(unescapeJsonLiteralChars(rawText));
  let paragraphs = stripped
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean);
  paragraphs = deduplicateNarrativeParagraphs(paragraphs);
  if (paragraphs.length > 1) {
    const last = paragraphs[paragraphs.length - 1];
    if (normalizeNarrativeText(last) === normalizeNarrativeText(stripped)) {
      paragraphs = paragraphs.slice(0, -1);
    }
  }
  return normalizeNarrativeText(paragraphs.join('\n\n')) !== normalizeNarrativeText(rawText);
}
