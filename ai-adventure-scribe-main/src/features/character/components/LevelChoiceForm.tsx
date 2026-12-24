import React, { useState } from 'react';

import type { LevelChoice, LevelChoiceResult } from '../../../../shared/level-up-choices';

import { Button } from '@/components/ui/button';
import { userDataApi } from '@/services/user-data-api';

/** What every picker of an owed choice gets from LevelChoices. */
export interface LevelPickerProps {
  characterId: string;
  level: number;
  onDone: (line: string) => void;
  onLater: () => void;
  onRefused: () => void;
}

/** #2232: the frame of one picker: Later, Confirm, the refusal line, and the request. */
export const LevelChoiceForm: React.FC<
  Omit<LevelPickerProps, 'level'> & {
    /** The body to send, or null while the pick is not complete. */
    choice: LevelChoice | null;
    resultLine: (result: LevelChoiceResult) => string;
    children: React.ReactNode;
  }
> = ({ characterId, choice, resultLine, onDone, onLater, onRefused, children }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const confirm = async (): Promise<void> => {
    if (!choice) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await userDataApi.makeLevelChoice(characterId, choice);
      const { hitPointsGained } = result;
      onDone(
        `${resultLine(result)}${hitPointsGained > 0 ? ` You gain ${hitPointsGained} hit points.` : ''}`,
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The choice was not saved');
      setBusy(false);
      onRefused();
    }
  };

  return (
    <fieldset disabled={busy} className="mt-2 min-w-0 max-w-xl">
      {children}
      <p className="mt-2 text-sm text-muted-foreground">
        Confirm is permanent. With Later, the choice waits for you here.
      </p>
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="mt-2 grid grid-cols-2 gap-2">
        <Button type="button" variant="outline" className="min-h-11" onClick={onLater}>
          Later
        </Button>
        <Button type="button" className="min-h-11" disabled={!choice || busy} onClick={confirm}>
          {busy ? 'Saving…' : 'Confirm'}
        </Button>
      </div>
    </fieldset>
  );
};
