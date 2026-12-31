/** Honest storefront fallback. Do not use character-background-placeholder.png — that PNG
 *  has "LOADING CHARACTER..." lettered into the artwork and never finishes (#1861). */
export const CHARACTER_ARTWORK_PLACEHOLDER = '/card-placeholder.svg';

const LYING_LOADING_PLACEHOLDER = '/character-background-placeholder.png';

/** A stand-in that an older client saved as the hero's picture (#2373) is no picture. */
const isPicture = (url: string | null | undefined): url is string =>
  Boolean(url) && url !== CHARACTER_ARTWORK_PLACEHOLDER && url !== LYING_LOADING_PLACEHOLDER;

export function resolveCharacterCardArtwork(input: {
  backgroundImage?: string | null;
  /** The avatar or the design sheet: shown when there is no card background (#2373). */
  portrait?: string | null;
  hotLoadedImage: string;
  hasImage: boolean;
  imageLoading: boolean;
}): { url: string; showGenerating: boolean; artworkUnavailable: boolean } {
  if (input.hasImage && isPicture(input.hotLoadedImage)) {
    return { url: input.hotLoadedImage, showGenerating: false, artworkUnavailable: false };
  }
  if (isPicture(input.backgroundImage)) {
    return { url: input.backgroundImage, showGenerating: false, artworkUnavailable: false };
  }
  if (isPicture(input.portrait)) {
    return { url: input.portrait, showGenerating: false, artworkUnavailable: false };
  }
  if (input.imageLoading) {
    return {
      url: CHARACTER_ARTWORK_PLACEHOLDER,
      showGenerating: true,
      artworkUnavailable: false,
    };
  }
  return {
    url: CHARACTER_ARTWORK_PLACEHOLDER,
    showGenerating: false,
    artworkUnavailable: true,
  };
}
