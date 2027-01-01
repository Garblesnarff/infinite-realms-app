import React from 'react';

import { SAVED_GAME_CHOICES, SAVED_GAME_DIALOG } from './saved-game-dialog';

import type { SavedPlaythrough } from './saved-playthroughs';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

export interface ContinuePrompt {
  row: SavedPlaythrough;
  /** The control the player pressed; focus goes back to it when the dialog closes. */
  opener: HTMLElement | null;
}

const lastPlayedSentence = (iso: string | null): string | null => {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return `You last played on ${date.toLocaleDateString('en-US', { dateStyle: 'long' })}.`;
};

/**
 * #2118: "Play as" on a hero with a living game asks first. Closing without a choice does nothing.
 */
export const ContinueOrStartOverDialog: React.FC<{
  prompt: ContinuePrompt | null;
  onContinue: () => void;
  onStartOver: () => void;
  onClose: () => void;
}> = ({ prompt, onContinue, onStartOver, onClose }) => {
  // The content stays mounted while it fades out, so it keeps reading the last prompt.
  const shownRef = React.useRef(prompt);
  if (prompt) shownRef.current = prompt;
  const shown = shownRef.current;

  return (
    <Dialog
      open={prompt !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        {...SAVED_GAME_DIALOG}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          shownRef.current?.opener?.focus();
        }}
      >
        {/* The padding keeps a long hero name clear of the close button. */}
        <DialogHeader className="px-10 sm:pl-0">
          <DialogTitle>{shown?.row.name} has a game in progress</DialogTitle>
          <DialogDescription>
            {lastPlayedSentence(shown?.row.lastPlayedAt ?? null)} “Start new session” makes a new
            game. Your old game is kept.
          </DialogDescription>
        </DialogHeader>
        <div className={SAVED_GAME_CHOICES}>
          <Button
            type="button"
            variant="ir-gold"
            className="min-h-11 shrink-0"
            onClick={onContinue}
          >
            Continue your game
          </Button>
          <Button
            type="button"
            variant="outline"
            className="min-h-11 shrink-0"
            onClick={onStartOver}
          >
            Start new session
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};
