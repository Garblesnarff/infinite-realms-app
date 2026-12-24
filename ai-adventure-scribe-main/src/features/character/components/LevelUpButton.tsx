import React, { useState } from 'react';

import { Button } from '@/components/ui/button';
import { userDataApi } from '@/services/user-data-api';

/** #2213: one press asks the server for one level, then every open sheet refetches. */
export const LevelUpButton: React.FC<{ characterId: string; newLevel: number }> = ({
  characterId,
  newLevel,
}) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const levelUp = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      await userDataApi.levelUp(characterId);
      window.dispatchEvent(new CustomEvent('character-state-updated'));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Level up failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2">
      <Button type="button" className="min-h-11 w-full" disabled={busy} onClick={levelUp}>
        {busy ? 'Leveling up…' : `Level Up to ${newLevel}`}
      </Button>
      {error && (
        <p role="alert" className="mt-1 text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
};
