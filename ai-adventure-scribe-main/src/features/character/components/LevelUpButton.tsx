import React, { useState } from 'react';

import { useHeroChanged } from '../hooks/use-hero-changed';

import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { userDataApi } from '@/services/user-data-api';

/** #2213: one press asks the server for one level, then every open sheet refetches. */
export const LevelUpButton: React.FC<{
  characterId: string;
  newLevel: number;
  /** This level owes a choice the button does not make (levelUpOwesChoice). */
  choicesLater: boolean;
  onLeveledUp?: () => void;
}> = ({ characterId, newLevel, choicesLater, onLeveledUp }) => {
  const heroChanged = useHeroChanged(characterId);
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const levelUp = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      await userDataApi.levelUp(characterId);
      heroChanged();
      onLeveledUp?.();
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : 'Level up failed';
      if (/not enough xp/i.test(message)) {
        // #2373: the page offered a level that the hero does not have the XP for, so its numbers are
        // old: he leveled up on another device. The button can go away with them, a toast does not.
        toast({
          title: 'This page showed old numbers',
          description: 'Your hero changed on another device or page. We read the sheet again.',
        });
        heroChanged();
        return;
      }
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2">
      <Button type="button" className="min-h-11 w-full" disabled={busy} onClick={levelUp}>
        {busy ? 'Leveling up…' : `Level Up to ${newLevel}`}
      </Button>
      {choicesLater && (
        <p className="mt-1 text-sm text-muted-foreground">
          This level gives you a choice. You make it here after you level up.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-1 text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
};
