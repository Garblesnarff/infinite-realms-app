import React, { useEffect, useRef, useState } from 'react';

import type { LevelChoice, LevelChoiceResult } from '../../../../shared/level-up-choices';

import { Button } from '@/components/ui/button';
import { userDataApi } from '@/services/user-data-api';

/** What every picker of an owed choice gets from LevelChoices. */
export interface LevelPickerProps {
  characterId: string;
  level: number;
  /** Why the server refused the last try. LevelChoices holds it, because this can go away. */
  refusal?: string;
  onDone: (line: string) => void;
  onLater: () => void;
  onRefused: (reason: string) => void;
}

/** #2232: the frame of one picker: Later, the button that does it, the refusal, the request. */
export const LevelChoiceForm: React.FC<
  Omit<LevelPickerProps, 'level'> & {
    /** The body to send, or null while the pick is not complete. */
    choice: LevelChoice | null;
    /** What the button does, in full: "Raise Constitution to 16". */
    confirmLabel: string;
    resultLine: (result: LevelChoiceResult) => string;
    children: React.ReactNode;
  }
> = ({
  characterId,
  choice,
  confirmLabel,
  resultLine,
  refusal,
  onDone,
  onLater,
  onRefused,
  children,
}) => {
  const [busy, setBusy] = useState(false);
  const reason = useRef<HTMLParagraphElement>(null);
  const shown = busy ? undefined : refusal;
  // The pressed button was disabled for the request, so the focus is lost.
  useEffect(() => {
    if (shown) reason.current?.focus();
  }, [shown]);

  const confirm = async (): Promise<void> => {
    if (!choice) return;
    setBusy(true);
    try {
      const result = await userDataApi.makeLevelChoice(characterId, choice);
      const { hitPointsGained } = result;
      onDone(
        `${resultLine(result)}${hitPointsGained > 0 ? ` You gain ${hitPointsGained} hit points.` : ''}`,
      );
    } catch (failure) {
      setBusy(false);
      onRefused(failure instanceof Error ? failure.message : 'The choice was not saved');
    }
  };

  return (
    <fieldset disabled={busy} className="mt-2 min-w-0 max-w-xl">
      {children}
      <p className="mt-2 text-sm text-muted-foreground">
        This is permanent. With Later, the choice waits for you here.
      </p>
      {shown && (
        <p ref={reason} tabIndex={-1} role="alert" className="mt-2 text-sm text-destructive">
          {shown}
        </p>
      )}
      <div className="mt-2 grid gap-2">
        <Button
          type="button"
          className="h-auto min-h-11 whitespace-normal py-2"
          disabled={!choice || busy}
          onClick={confirm}
        >
          {busy ? 'Saving…' : confirmLabel}
        </Button>
        <Button type="button" variant="outline" className="min-h-11" onClick={onLater}>
          Later
        </Button>
      </div>
    </fieldset>
  );
};
