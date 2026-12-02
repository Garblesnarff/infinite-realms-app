import React from 'react';

import { formatInline } from './format-inline';
import { NarrationProse } from './narration-read-along';
import {
  cleanBrainstorming,
  narrativeParagraphs,
  unescapeJsonLiteralChars,
} from './narrative-cleaning';
import { sanitizeEmphasisDelimiters } from './sanitize-emphasis';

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

  const normalizedParagraphs = narrativeParagraphs(trimmed);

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
