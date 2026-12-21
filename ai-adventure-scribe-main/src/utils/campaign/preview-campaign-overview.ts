/**
 * Plain-text preview of a starter campaign overview.
 * The stored overview is Markdown. The detail page used to print the marks.
 *
 * Uses the first section that has prose. An overview that opens with only its title
 * ("# The Eternal Feast" then "## Campaign Overview") used to preview as the bare title
 * (#2281). Returns '' when no section has prose, so the page can hide "What Awaits You".
 *
 * The bible's own header is not story (#2083). The page already shows the title, the difficulty,
 * the level range, the length and the premise from their own fields, so the preview leaves out
 * the "# Title" line, the italic byline under it ("*A Horror campaign - ... - Very Hard
 * difficulty*") and the bold label lines the ingest reads (Campaign Type / Genre, Tone,
 * Difficulty, Player Level Range, Estimated Length, Core Premise). A second source for any of
 * them on the page can disagree with the field (the ingest stores "Very Hard" as `hard`).
 *
 * The Core Premise line is dropped too, because the page shows `premise`. When `premise` is empty
 * the caller passes `keepCorePremise`, and that paragraph (without its label) stays as the story.
 */
export function previewCampaignOverview(
  overview: string,
  limit = 800,
  options: { keepCorePremise?: boolean } = {},
): string {
  const sections = overview.split(/\n(?=##)/);
  const [firstSection = '', ...rest] = sections;
  const first = withoutBibleHeader(firstSection, options.keepCorePremise === true);

  let plain = toPlainText(first);
  if (!hasProse(first)) {
    const next = rest.find(hasProse);
    // A later section's own heading ("Campaign Overview") is not part of the preview.
    plain = next ? toPlainText(withoutHeadings(next)) : '';
  }

  if (plain.length <= limit) return plain;
  return `${plain.slice(0, limit).trim()}...`;
}

// The labels the ingest (tools/lore-keeper-ingest/src/parser.ts) reads from the bible's header.
const HEADER_LABEL =
  /^\*\*(Campaign Type \/ Genre|Genre|Tone|Difficulty|Player Level Range|Estimated Length|Core Premise)[^*\n]*:\*\*\s*(.*)$/i;
// A header value is a short phrase, except the premise. A longer one is prose that starts with a label.
const HEADER_VALUE_MAX = 120;
// The byline is one italic line of parts joined by dashes ("A Horror / Survival campaign — Short
// Campaign (10–15 sessions) — Very Hard difficulty") or one that names a difficulty. A word like
// "campaign" or "session" in an italic sentence does not make it a byline.
const ITALIC_LINE = /^(\*[^*].*\*|_[^_].*_)$/;
// The difficulty phrase is the whole italic line or its last dash part, not words inside a sentence.
const DIFFICULTY_PHRASE =
  /(?:^[*_]|\s[—–-]\s)\s*(?:very hard|hard|medium-hard|medium|low-medium|easy|deadly)\s+difficulty[*_]?$/i;
const DASH_PART_BREAK = /\s[—–]\s/g;
const CORE_PREMISE_LABEL = /^\*\*Core Premise[^*\n]*:\*\*\s*/i;

function hasBylineShape(line: string): boolean {
  if (!ITALIC_LINE.test(line)) return false;
  if (DIFFICULTY_PHRASE.test(line)) return true;
  // A byline is a label, so it does not end like a sentence.
  const endsLikeSentence = /[.!?…][*_]?$/.test(line);
  return !endsLikeSentence && (line.match(DASH_PART_BREAK)?.length ?? 0) >= 2;
}

function isHeaderLabelLine(line: string): boolean {
  const match = HEADER_LABEL.exec(line.trim());
  if (!match) return false;
  return /^core premise/i.test(match[1]) || match[2].length <= HEADER_VALUE_MAX;
}

/**
 * The first section without its header blocks: the "# Title" line, a one-line italic byline right
 * after it, and any block made only of known label lines. A block is a run of lines between blank
 * lines. Prose, and bold text that is not a known label, stay. Windows line endings count as
 * line ends, and a title with no blank line after it is read as one.
 */
function withoutBibleHeader(section: string, keepCorePremise: boolean): string {
  const text = section.replace(/\r\n?/g, '\n').replace(/^(#\s+.*)\n(?=\S)/m, '$1\n\n');
  const blocks = text.split(/\n[ \t]*\n/);
  let seenTitle = false;
  let afterTitle = false;
  const kept = blocks.flatMap((block) => {
    const lines = block.split('\n').filter((line) => line.trim() !== '');
    if (lines.length === 0) return [block];
    if (!seenTitle && lines.length === 1 && /^#\s+/.test(lines[0])) {
      seenTitle = true;
      afterTitle = true;
      return [];
    }
    const wasAfterTitle = afterTitle;
    afterTitle = false;
    // A byline may share a block with the next lines when the bible has no blank line after it.
    const rest = wasAfterTitle && hasBylineShape(lines[0].trim()) ? lines.slice(1) : lines;
    if (rest.length === 0) return [];
    if (keepCorePremise && rest.some((line) => CORE_PREMISE_LABEL.test(line.trim()))) {
      const kept = rest
        .filter((line) => CORE_PREMISE_LABEL.test(line.trim()) || !isHeaderLabelLine(line))
        .map((line) => line.trim().replace(CORE_PREMISE_LABEL, ''));
      return [kept.join('\n')];
    }
    return rest.every(isHeaderLabelLine) ? [] : [rest.join('\n')];
  });
  return kept.join('\n\n');
}

// A CommonMark thematic break: three or more of one of - * _, optionally spaced ("- - -").
const HORIZONTAL_RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/gm;

function withoutHeadings(section: string): string {
  return section.replace(/^#{1,6}\s+.*$/gm, '').replace(HORIZONTAL_RULE, '');
}

function hasProse(section: string): boolean {
  return toPlainText(withoutHeadings(section)).length > 0;
}

function toPlainText(section: string): string {
  return section
    .replace(HORIZONTAL_RULE, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|\s)\*([^*\n]+)\*(?=\s|$)/g, '$1$2')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
