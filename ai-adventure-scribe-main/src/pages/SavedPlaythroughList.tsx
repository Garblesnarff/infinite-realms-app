import React from 'react';

import { SAVED_GAME_CHOICES } from './saved-game-dialog';
import { playthroughLabel, type SavedPlaythrough } from './saved-playthroughs';

import { Button } from '@/components/ui/button';

/** Rows for the "Choose a saved playthrough" dialog. Newest last-played first. */
export const SavedPlaythroughList: React.FC<{
  rows: readonly SavedPlaythrough[];
  now?: number;
  onChoose: (row: SavedPlaythrough) => void;
}> = ({ rows, now = Date.now(), onChoose }) => (
  <div className={SAVED_GAME_CHOICES}>
    {rows.map((row) => (
      <Button
        key={row.characterId}
        type="button"
        variant="outline"
        className="h-auto min-h-11 shrink-0 justify-start whitespace-normal text-left"
        onClick={() => onChoose(row)}
      >
        {playthroughLabel(row, now)}
      </Button>
    ))}
  </div>
);
