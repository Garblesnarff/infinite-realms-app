import React from 'react';

import {
  deduplicateNarrativeParagraphs,
  normalizeNarrativeText,
} from './deduplicate-narrative-paragraphs';
import { NarrationProse } from './narration-read-along';
import { sanitizeEmphasisDelimiters } from './sanitize-emphasis';
import { smartSplitParagraph } from './smart-split-paragraph';

export { sanitizeEmphasisDelimiters };

const DIALOGUE_PATTERN = /^["“][\s\S]*["”]$/;
const BULLET_PATTERN = /^[-•]/;

const renderBlock = (block: string, index: number): React.ReactNode => {
  const lines = block
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return null;

  const allBullets = lines.every((line) => BULLET_PATTERN.test(line));
  if (allBullets) {
    return (
      <ul className="dm-list space-y-2 pl-5 list-disc">
        {lines.map((line, lineIndex) => (
          <li key={`li-${index}-${lineIndex}`}>
            {formatInline(line.replace(BULLET_PATTERN, '').trim())}
          </li>
        ))}
      </ul>
    );
  }

  const isDialogue = lines.length === 1 && DIALOGUE_PATTERN.test(lines[0]);
  const className = isDialogue ? 'italic text-infinite-teal-light font-serif text-[16px]' : '';

  if (lines.length === 1) {
    return <p className={className}>{formatInline(lines[0])}</p>;
  }

  return (
    <div className={className}>
      {lines.map((line, lineIndex) => (
        <p key={`p-${index}-${lineIndex}`} className="mb-3 last:mb-0">
          {formatInline(line)}
        </p>
      ))}
    </div>
  );
};

/**
 * Convert JSON-style backslash-escape sequences that the AI occasionally emits
 * in narrative text (e.g. \" → ", \' → ', \\n → newline, \\t → tab).
 * Applied before other sanitizers so downstream logic sees clean text.
 */
const unescapeJsonLiteralChars = (text: string): string =>
  text.replace(/\\"/g, '"').replace(/\\'/g, "'").replace(/\\n/g, '\n').replace(/\\t/g, '\t');

/**
 * Remove leaked verbalized sampling brainstorming patterns from AI response.
 * Safety filter to catch any internal reasoning that slips through.
 */
const cleanBrainstorming = (text: string): string => {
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

const formatInline = (line: string): React.ReactNode[] => {
  const nodes: React.ReactNode[] = [];
  const regex = /\*(.+?)\*/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(line)) !== null) {
    const [fullMatch, inner] = match;
    if (match.index > lastIndex) {
      nodes.push(line.slice(lastIndex, match.index));
    }
    nodes.push(
      <em
        key={`em-${match.index}-${inner}`}
        className="font-medium italic text-infinite-purple-light"
      >
        {inner}
      </em>,
    );
    lastIndex = match.index + fullMatch.length;
  }

  if (lastIndex < line.length) {
    nodes.push(line.slice(lastIndex));
  }

  return nodes.length ? nodes : [line];
};

export const formatNarrative = (
  text: string,
): { content: React.ReactNode; charCount: number; paragraphCount: number } => {
  const rawText = text?.trim?.() ?? '';

  if (!rawText) {
    return { content: null, charCount: 0, paragraphCount: 0 };
  }

  // Clean brainstorming artifacts and sanitize markdown delimiters before processing
  const trimmed = sanitizeEmphasisDelimiters(cleanBrainstorming(unescapeJsonLiteralChars(rawText)));

  if (!trimmed) {
    return { content: null, charCount: 0, paragraphCount: 0 };
  }

  let rawParagraphs = trimmed
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean);

  rawParagraphs = deduplicateNarrativeParagraphs(rawParagraphs);

  if (rawParagraphs.length > 1) {
    const last = rawParagraphs[rawParagraphs.length - 1];
    if (normalizeNarrativeText(last) === normalizeNarrativeText(trimmed)) {
      rawParagraphs.pop();
    }
  }

  const normalizedParagraphs = rawParagraphs.length
    ? rawParagraphs.flatMap((block) => {
        const needsSmartSplit =
          (!block.includes('\n') && block.length > 400) ||
          (rawParagraphs.length === 1 && block.length > 350);

        if (needsSmartSplit) {
          return smartSplitParagraph(block);
        }
        return [block];
      })
    : [];

  if (normalizedParagraphs.length > 1) {
    const joinedOthers = normalizeNarrativeText(normalizedParagraphs.slice(0, -1).join(' '));
    const finalBlock = normalizeNarrativeText(
      normalizedParagraphs[normalizedParagraphs.length - 1],
    );
    if (joinedOthers && joinedOthers === finalBlock) {
      normalizedParagraphs.pop();
    }
  }

  const nodes = (
    <div className="space-y-4">
      {normalizedParagraphs.map((block, index) => (
        <NarrationProse key={`block-${index}`} index={index}>
          {renderBlock(block, index)}
        </NarrationProse>
      ))}
    </div>
  );

  return {
    content: nodes,
    charCount: trimmed.length,
    paragraphCount: normalizedParagraphs.length,
  };
};
