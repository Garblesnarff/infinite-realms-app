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
 */
export function previewCampaignOverview(overview: string, limit = 800): string {
  const sections = overview.split(/\n(?=##)/);
  const [firstSection = '', ...rest] = sections;
  const first = withoutBibleHeader(firstSection);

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
// The byline is italic and says what kind of campaign it is, not a line of story.
const BYLINE = /^(\*[^*].*\*|_[^_].*_)$/;
const BYLINE_WORDS = /campaign|difficulty|sessions?|one-shot/i;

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
function withoutBibleHeader(section: string): string {
  const text = section.replace(/\r\n?/g, '\n').replace(/^(#\s+.*)\n(?=\S)/m, '$1\n\n');
  const blocks = text.split(/\n[ \t]*\n/);
  let seenTitle = false;
  let afterTitle = false;
  const kept = blocks.filter((block) => {
    const lines = block.split('\n').filter((line) => line.trim() !== '');
    if (lines.length === 0) return true;
    if (!seenTitle && lines.length === 1 && /^#\s+/.test(lines[0])) {
      seenTitle = true;
      afterTitle = true;
      return false;
    }
    const wasAfterTitle = afterTitle;
    afterTitle = false;
    const only = lines.length === 1 ? lines[0].trim() : '';
    if (wasAfterTitle && BYLINE.test(only) && BYLINE_WORDS.test(only)) return false;
    return !lines.every(isHeaderLabelLine);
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
