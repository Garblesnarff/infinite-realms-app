/**
 * Utility functions for parsing DM message options
 *
 * This module handles the extraction of numbered action options from DM messages,
 * separating narrative content from interactive choices.
 */

export interface ActionOption {
  id: string;
  number: number;
  letter?: string; // For A, B, C format
  text: string;
  fullText: string; // Original text with formatting
  /** The bold action name, when the DM bolded one ("**Search the hall**, ..."). */
  title?: string;
  /** What follows the bold action name, without the joining comma or dash. */
  description?: string;
}

export interface ParsedMessage {
  content: string; // Narrative content without options
  options: ActionOption[];
  hasOptions: boolean;
}

import { cleanupPlainNarrativeText } from '@/utils/narrative-text-cleanup';
import { normalizeAssetTagsInContent } from '@/utils/normalize-asset-tags';

const TRAILING_JOINER_PATTERN =
  /\b(?:a|an|the|to|of|for|with|into|onto|from|under|over|through|your|their|my)\s*$/i;
const MAX_ACTION_OPTION_NUMBER = 100;

function parseActionOptionNumber(value: string): number | null {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 1 && number <= MAX_ACTION_OPTION_NUMBER
    ? number
    : null;
}

function buildOptionSeparator(boldText: string, cleanDescription: string): string {
  if (!cleanDescription) {
    return '';
  }

  if (/^[—–(]/.test(cleanDescription)) {
    return '';
  }

  if (TRAILING_JOINER_PATTERN.test(boldText)) {
    return ' ';
  }

  return ', ';
}

function optionTitleParts(
  boldText: string,
  cleanDescription: string,
): Pick<ActionOption, 'title' | 'description'> {
  const title = sanitizeOptionDisplayText(boldText);
  const description = sanitizeOptionDisplayText(cleanDescription.replace(/^[—–-]\s*/, ''));
  return description ? { title, description } : { title };
}

function sanitizeOptionDisplayText(content: string): string {
  return cleanupPlainNarrativeText(
    normalizeAssetTagsInContent(content).replace(/\[ASSET:[^\]]+\]\s*/g, ' '),
  );
}

/**
 * Parses DM message content to extract numbered or lettered options
 * Supports formats like:
 * - "1. **Approach cautiously**, gathering information..."
 * - "A. **Attempt to charm**, using your bardic magic..."
 * - "B. **Unsheathe your rapier**, and prepare to defend..."
 */
export function parseMessageOptions(rawContent: string): ParsedMessage {
  if (!rawContent) {
    return {
      content: '',
      options: [],
      hasOptions: false,
    };
  }

  // Normalize "**A. Bold text**" format (letter inside bold block) → "A. **Bold text**"
  // so the primary regex can extract boldText and description cleanly.
  const messageContent = rawContent.replace(/^\*\*([A-C])\.\s+([^*\n]+)\*\*/gm, '$1. **$2**');

  // Regular expression to match both numbered and lettered options with bold formatting
  // Matches: 1. **Bold text**, description... OR A. **Bold text**...
  // Also handles AI format where letter is bolded: **A.** **Bold text**...
  const numberedRegex = /^(\d+)\.\s+\*\*([^*]+)\*\*([^]*?)(?=^\d+\.\s+\*\*|\n\s*$|$)/gm;
  const letteredRegex =
    /^(?:\*\*)?([A-Z])\.(?:\*\*)?\s+\*\*([^*]+)\*\*([^]*?)(?=^(?:\*\*)?[A-Z]\.(?:\*\*)?\s+\*\*|\n\s*$|$)/gm;

  // Fallback patterns for non-bold options (backward compatibility)
  const numberedFallbackRegex = /^(\d+)\.\s+([^]*?)(?=^\d+\.|\n\s*$|$)/gm;
  const letteredFallbackRegex =
    /^(?:\*\*)?([A-Z])\.(?:\*\*)?\s+([^]*?)(?=^(?:\*\*)?[A-Z]\.(?:\*\*)?|\n\s*$|$)/gm;

  const options: ActionOption[] = [];
  let lastIndex = 0;

  // Try numbered format first (1., 2., 3.)
  let match;
  numberedRegex.lastIndex = 0; // Reset regex
  while ((match = numberedRegex.exec(messageContent)) !== null) {
    const [_fullMatch, numberStr, boldText, description] = match;
    const number = parseActionOptionNumber(numberStr);
    if (number === null) continue;

    // Clean up the description text; don't add ", " before em-dashes or parentheticals
    const cleanDescription = description.replace(/^\s*,\s*/, '').trim();
    const sep = buildOptionSeparator(boldText, cleanDescription);
    const displayText = sanitizeOptionDisplayText(`${boldText}${sep}${cleanDescription}`);
    const fullOptionText = `**${boldText}**${sep}${cleanDescription}`;

    options.push({
      id: `option-${number}`,
      number,
      text: displayText,
      fullText: fullOptionText,
      ...optionTitleParts(boldText, cleanDescription),
    });

    // Track where options start in the content
    if (options.length === 1) {
      lastIndex = match.index;
    }
  }

  // If no numbered options found, try lettered format (A., B., C.)
  if (!options.length) {
    letteredRegex.lastIndex = 0; // Reset regex
    while ((match = letteredRegex.exec(messageContent)) !== null) {
      const [_fullMatch, letterStr, boldText, description] = match;
      const letterCode = letterStr.charCodeAt(0) - 64; // A=1, B=2, C=3, etc.

      // Clean up the description text; don't add ", " before em-dashes or parentheticals
      const cleanDescription = description.replace(/^\s*,\s*/, '').trim();
      const sep = buildOptionSeparator(boldText, cleanDescription);
      const displayText = sanitizeOptionDisplayText(`${boldText}${sep}${cleanDescription}`);
      const fullOptionText = `**${boldText}**${sep}${cleanDescription}`;

      options.push({
        id: `option-${letterStr}`,
        number: letterCode,
        letter: letterStr,
        text: displayText,
        fullText: fullOptionText,
        ...optionTitleParts(boldText, cleanDescription),
      });

      // Track where options start in the content
      if (options.length === 1) {
        lastIndex = match.index;
      }
    }
  }

  // Fallback: Try numbered options without bold formatting
  if (!options.length) {
    numberedFallbackRegex.lastIndex = 0;
    while ((match = numberedFallbackRegex.exec(messageContent)) !== null) {
      const [_fullMatch, numberStr, fullText] = match;
      const number = parseActionOptionNumber(numberStr);
      if (number === null) continue;

      options.push({
        id: `option-${number}`,
        number,
        text: sanitizeOptionDisplayText(fullText.trim()),
        fullText: fullText.trim(),
      });

      if (options.length === 1) {
        lastIndex = match.index;
      }
    }
  }

  // Fallback: Try lettered options without bold formatting
  if (!options.length) {
    letteredFallbackRegex.lastIndex = 0;
    while ((match = letteredFallbackRegex.exec(messageContent)) !== null) {
      const [_fullMatch, letterStr, fullText] = match;
      const letterCode = letterStr.charCodeAt(0) - 64;

      options.push({
        id: `option-${letterStr}`,
        number: letterCode,
        letter: letterStr,
        text: sanitizeOptionDisplayText(fullText.trim()),
        fullText: fullText.trim(),
      });

      if (options.length === 1) {
        lastIndex = match.index;
      }
    }
  }

  // Dedupe the parsed list (#864): the DM often writes the same options into
  // the narration text AND the options field, and the client appends the field
  // to the text, so one choice arrives twice (S-006: 1-3 shown again as 4-6).
  // Normalized like the server's normalizeDmOptionText (lowercase, strip
  // markdown emphasis, collapse non-letters/non-numbers to spaces — Unicode
  // letters survive, so "Speak to Zoë" and "Speak to Zo" stay distinct; the
  // list marker needs no stripping here, the parser already removed it).
  // Keeps the first occurrence; near-identical but distinct wordings
  // ("Attack the goblin" vs "Attack the goblin chief") normalize differently
  // and are kept. Two buttons with identical normalized text send identical
  // text when clicked, so they cannot be two distinct choices from the
  // player's perspective — a genuinely distinct choice needs distinct wording.
  const seenOptionTexts = new Set<string>();
  const dedupedOptions = options.filter((option) => {
    const key = option.text
      .toLowerCase()
      .replace(/[*_`~]/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
    if (!key) return true;
    if (seenOptionTexts.has(key)) return false;
    seenOptionTexts.add(key);
    return true;
  });
  options.length = 0;
  options.push(...dedupedOptions);

  // Extract content before options (narrative only)
  let narrativeContent = messageContent;
  if (options.length > 0 && lastIndex > 0) {
    narrativeContent = messageContent.substring(0, lastIndex).trim();

    // Strip trailing AI formatting artifacts that appear between narrative and options:
    // "---" horizontal separators and "**What do you do?**" prompt headers.
    narrativeContent = narrativeContent.replace(/\s*\n\s*---\s*[\s\S]*$/, '').trim();
  }

  // Clean up narrative content - remove trailing sentences that might be cut off
  if (options.length > 0) {
    // Find the last complete sentence before options
    const sentences = narrativeContent.split(/(?<=[.!?])\s+/);
    const lastSentence = sentences[sentences.length - 1];

    // If last sentence doesn't end with punctuation, remove it
    // Allow for quotes/asterisks after punctuation (e.g., `."` or `.*` or `."*`)
    if (lastSentence && !lastSentence.match(/[.!?]["'*]*\s*$/)) {
      sentences.pop();
      narrativeContent = sentences.join(' ');
    }
  }

  return {
    content: narrativeContent.trim(),
    options,
    hasOptions: options.length > 0,
  };
}

/**
 * Extracts only the narrative content from a DM message (for TTS)
 * This ensures options are not read aloud
 */
export function extractNarrativeContent(messageContent: string): string {
  const parsed = parseMessageOptions(messageContent);
  return parsed.content;
}

const CLAUSE_START = /(?:^|[.!?;:,—])\s*$/;
const CLAUSE_INTRODUCER =
  /\b(?:although|as|because|before|but|how|if|once|since|so|than|that|though|unless|until|what|when|where|whether|while|why)\s*$/i;
const AUXILIARY =
  /\b(?:am|are|can|could|did|do|had|have|may|might|must|shall|should|were|will|would|[a-z]+n['’]t)\b/i;
const INVERTED_QUESTION = new RegExp(
  `(?:^|[.!?;:])\\s*(?:\\b(?:how|what|when|where|why)\\s+)?(?:${AUXILIARY.source})\\s*$`,
  'i',
);
const NON_PREDICATE =
  /^(?:and|or|but|to|of|with|in|on|at|for|from|by|out|into|over|under|off|up|down|through|across|along|as|about|after|before)$/i;
const QUOTED_TEXT =
  /(?:"(?:\\.|[^"\\])*"|“[^”]*”|(?<![\p{L}\p{N}])'(?:\\.|'(?=[\p{L}\p{N}])|[^'\\])*'(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])‘(?:’(?=[\p{L}\p{N}])|[^’])*’(?![\p{L}\p{N}]))/gu;

function replaceYouPronoun(match: string, offset: number, source: string): string {
  const before = source.slice(0, offset);
  const after = source.slice(offset + match.length);
  if (/\bthank\s+$/i.test(before) || /^[-‐‑]/.test(after)) return match;

  const predicate = after.match(/^\s+([a-z]+(?:['’]t)?)/i)?.[1];
  const beginsClause =
    CLAUSE_START.test(before) ||
    CLAUSE_INTRODUCER.test(before) ||
    /\b(?:her|him|them|us|me)\s+$/i.test(before);
  // Auxiliaries and recognizable past-tense forms identify subject slots
  // even when the clause introducer is omitted ("the guard you saw").
  const followsSubject =
    predicate && (AUXILIARY.test(predicate) || /^(?:saw|[a-z]+ed)$/i.test(predicate));
  if (
    INVERTED_QUESTION.test(before) ||
    followsSubject ||
    (/\bwhether\s+$/i.test(before) && /^\s+or\b/i.test(after)) ||
    (beginsClause && predicate && !NON_PREDICATE.test(predicate))
  ) {
    return 'I';
  }

  return match === 'You' ? 'Me' : 'me';
}

const SECOND_PERSON =
  /\b(?:(your|yours|yourself)|you(?:['’](re|ve|ll|d)\b|\s+(weren['’]t|aren['’]t|were|are)\b)?)\b/i;
const OPTION_TEXT_TO_CONVERT = new RegExp(`(${QUOTED_TEXT.source})|${SECOND_PERSON.source}`, 'giu');

/**
 * Converts option narration to first person while preserving quoted speech.
 */
function convertToFirstPerson(text: string): string {
  return text.replace(
    OPTION_TEXT_TO_CONVERT,
    (
      match: string,
      quote: string | undefined,
      possessive: string | undefined,
      contraction: string | undefined,
      verb: string | undefined,
      offset: number,
    ) => {
      if (quote) return quote;
      if (possessive) {
        const lower = possessive.toLowerCase();
        const replacement = lower === 'your' ? 'my' : lower === 'yours' ? 'mine' : 'myself';
        return match[0] === 'Y' ? replacement[0].toUpperCase() + replacement.slice(1) : replacement;
      }
      if (contraction) {
        const ending = contraction.toLowerCase();
        return `I'${ending === 're' ? 'm' : ending}`;
      }
      switch (verb?.toLowerCase().replace('’', "'")) {
        case "weren't":
          return "I wasn't";
        case "aren't":
          return "I'm not";
        case 'were':
          return 'I was';
        case 'are':
          return 'I am';
        default:
          return replaceYouPronoun(match, offset, text);
      }
    },
  );
}

/**
 * Creates a player message from a selected option
 */
export function createPlayerMessageFromOption(option: ActionOption): string {
  // Remove numbering and formatting for the player's choice
  return convertToFirstPerson(option.text.replace(/^\d+\.\s*/, '').trim());
}

export function playerOptionForDisplay(option: ActionOption): ActionOption {
  const text = createPlayerMessageFromOption(option);
  if (!option.title) return { ...option, text };

  // Keep the sentence context for pronouns that cross the bold label boundary.
  const title = convertToFirstPerson(option.title);
  if (!text.startsWith(title)) return { ...option, text, title: undefined, description: undefined };
  const description = text.slice(title.length).replace(/^[\s,—–-]+/, '');
  return { ...option, text, title, description };
}
