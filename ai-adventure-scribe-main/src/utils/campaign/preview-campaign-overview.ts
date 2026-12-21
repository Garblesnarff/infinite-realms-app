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
// The byline is the one-line italic block right under the "# Title" that is followed by the bible's
// header: a "**Label:**" line, or the "---" rule that closes it. Its words do not matter ("A Horror /
// Survival campaign — Very Hard difficulty", "A Dark Fantasy Campaign — Levels 1-8"), and an italic
// story sentence followed by prose is kept, whatever it says.
const ITALIC_LINE = /^(\*[^*].*\*|_[^_].*_)$/;
const CORE_PREMISE_LABEL = /^\*\*Core Premise[^*\n]*:\*\*\s*/i;

function isHeaderLabelLine(line: string): boolean {
  const match = HEADER_LABEL.exec(line.trim());
  if (!match) return false;
  return /^core premise/i.test(match[1]) || match[2].length <= HEADER_VALUE_MAX;
}

const isRuleLine = (line: string): boolean => line.replace(HORIZONTAL_RULE, '').trim() === '';

// The lines that follow the byline show a bible header when the first is a known label (any value
// length: the ingest reads long Tone lines too), or a "---" rule that closes the header and is
// followed by a heading, a label or the end of the first section (which ends at the next "##"). A rule
// followed by prose is a scene break after an epigraph.
function startsBibleHeader(following: string[]): boolean {
  const [first, second] = following.map((line) => line.trim());
  if (first === undefined) return false;
  if (HEADER_LABEL.test(first)) return true;
  return (
    isRuleLine(first) &&
    (second === undefined || /^#{1,6}\s/.test(second) || HEADER_LABEL.test(second))
  );
}

/**
 * The first section without its header blocks: the "# Title" line, the one-line italic byline
 * under it that a bible header follows, and any block made only of known label lines. A block is a run of lines between blank
 * lines. Prose, and bold text that is not a known label, stay. Windows line endings count as
 * line ends, and a title with no blank line after it is read as one.
 */
function withoutBibleHeader(section: string, keepCorePremise: boolean): string {
  const text = section.replace(/\r\n?/g, '\n').replace(/^(#\s+.*)\n(?=\S)/m, '$1\n\n');
  const blocks = text.split(/\n[ \t]*\n/);
  let seenTitle = false;
  let afterTitle = false;
  const kept = blocks.flatMap((block, index) => {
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
    const isByline =
      wasAfterTitle &&
      ITALIC_LINE.test(lines[0].trim()) &&
      startsBibleHeader([
        ...lines.slice(1),
        ...blocks
          .slice(index + 1)
          .flatMap((next) => next.split('\n').filter((l) => l.trim() !== '')),
      ]);
    const rest = isByline ? lines.slice(1) : lines;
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
