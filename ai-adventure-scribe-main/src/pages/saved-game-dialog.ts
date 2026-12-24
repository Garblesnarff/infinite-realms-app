/**
 * #2136: the two saved-game questions cover the whole start screen, as "Starting your adventure"
 * does, so no hero card or Play button shows around them. A long list of saved games scrolls, and a
 * long name with no spaces breaks.
 */
export const SAVED_GAME_DIALOG = {
  overlayClassName: 'bg-[rgb(4,7,13)]',
  className: 'max-h-dvh overflow-y-auto [overflow-wrap:anywhere]',
} as const;
