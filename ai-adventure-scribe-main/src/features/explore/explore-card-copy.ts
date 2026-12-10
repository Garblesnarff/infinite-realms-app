import { formatStarterLevelRange } from '@/utils/campaign/starter-level-range';

export function exploreCardLevel(levelRange: string | null | undefined): string | null {
  const range = formatStarterLevelRange(levelRange?.replace(/–/g, '-'));
  return range ? `Level ${range.replace(/-/g, '–')}` : null;
}

const PREMISE_PREVIEW_LENGTH = 150;

export function exploreCardPremise(premise: string): string {
  const text = premise.trim();
  if (text.length <= PREMISE_PREVIEW_LENGTH) return text;

  const preview = text.slice(0, PREMISE_PREVIEW_LENGTH);
  const boundary = /\s/.test(text[PREMISE_PREVIEW_LENGTH]) ? preview : preview.replace(/\S+$/, '');
  const excerpt = boundary.trimEnd() || text.split(/\s/, 1)[0];
  return excerpt === text ? text : `${excerpt}…`;
}
