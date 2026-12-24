import { Z_INDEX } from '@/constants/z-index';

/**
 * #2136: the two saved-game questions cover the whole start screen, as "Starting your adventure"
 * does, so no hero card or Play button shows around them. The character selection window stays open
 * under them, so they stand above it. A long name with no spaces breaks.
 */
export const SAVED_GAME_DIALOG = {
  overlay: {
    className: 'bg-[rgb(4,7,13)]',
    style: { zIndex: Z_INDEX.MODAL_OVER_MODAL_BACKDROP },
  },
  style: { zIndex: Z_INDEX.MODAL_OVER_MODAL },
  className: 'flex max-h-dvh flex-col [overflow-wrap:anywhere]',
} as const;

/** The choices scroll inside the dialog, so its title and close button stay in view. */
export const SAVED_GAME_CHOICES = '-m-1 flex min-h-0 flex-col gap-2 overflow-y-auto p-1';
