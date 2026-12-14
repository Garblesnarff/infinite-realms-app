/** Default length in previewCampaignOverview. A trailing "..." is that cap only when the body is this long. */
const OVERVIEW_PREVIEW_CAP = 800;

/** Titles and short forms. "Mr. Hale" is not the end of the story. */
const ABBREVIATIONS = new Set([
  'mr',
  'mrs',
  'ms',
  'dr',
  'st',
  'prof',
  'sr',
  'jr',
  'vs',
  'etc',
  'eg',
  'ie',
]);

function abbreviationBefore(text: string, index: number): boolean {
  const token = text.slice(0, index).match(/(?:[A-Za-z]\.)*[A-Za-z]+$/)?.[0] ?? '';
  return ABBREVIATIONS.has(token.replace(/\./g, '').toLowerCase());
}

/**
 * Cut a preview at the last sentence end so the details story never ends
 * mid-sentence. A preview with no sentence end keeps its truncation marker.
 * Dots inside an authorial ellipsis ("paused... then left") are not sentence
 * ends, so an ellipsis tail is never cut off mid-thought.
 */
export function cutAtSentenceEnd(text: string): string {
  const withoutEllipsis = text.replace(/\.{3}\s*$/, '');
  const matches = [...withoutEllipsis.matchAll(/[.!?](?=\s|$)/g)].filter((match) => {
    const index = match.index ?? 0;
    return (
      withoutEllipsis[index - 1] !== '.' &&
      withoutEllipsis[index + 1] !== '.' &&
      !abbreviationBefore(withoutEllipsis, index)
    );
  });
  if (matches.length === 0) return text;
  const last = matches[matches.length - 1];
  return withoutEllipsis.slice(0, (last.index ?? 0) + 1);
}

/**
 * Collapsed story. A sentence end wins. A short line is left whole, including
 * an authorial ellipsis. Only the overview cap (a long body ending in "...")
 * drops a partial last word, so Read more never opens on a word cut in half.
 */
export function collapsedStory(text: string): string {
  const atSentence = cutAtSentenceEnd(text);
  const finishedSentence = /[.!?]["']?\s*$/.test(atSentence) && !/\.{3}\s*$/.test(atSentence);
  if (atSentence !== text || finishedSentence) return atSentence;
  if (!/\.{3}\s*$/.test(text)) return text;
  const body = text.replace(/\.{3}\s*$/, '').trimEnd();
  if (body.length < OVERVIEW_PREVIEW_CAP - 8) return text;
  const atWord = body.replace(/\s+\S*$/, '').trim();
  if (atWord.length > 0 && atWord.length < body.length) return `${atWord}…`;
  return text;
}

/** The ingest stores a premise longer than this as its first 497 characters and "..." (#1974). */
const PREMISE_INGEST_CAP = 500;

/**
 * The premise as the story shows it. A premise the ingest cut at its cap ends
 * in the middle of a word ("Inspired by The Descent, D..."), so it ends at its
 * last whole sentence instead, or at its last whole word with "…" when it has
 * no sentence end. Only a premise of exactly the cap's length can be such a
 * cut; any other premise, short or long, that ends in an authorial "..." is
 * shown as stored.
 */
export function wholePremise(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length !== PREMISE_INGEST_CAP || !/\.{3}$/.test(trimmed)) return trimmed;
  const atSentence = cutAtSentenceEnd(trimmed);
  if (atSentence !== trimmed) return atSentence;
  const body = trimmed.replace(/\.{3}$/, '').trimEnd();
  const atWord = body.replace(/\s+\S*$/, '').replace(/[,;:\s]+$/, '');
  return atWord.length > 0 ? `${atWord}…` : trimmed;
}
