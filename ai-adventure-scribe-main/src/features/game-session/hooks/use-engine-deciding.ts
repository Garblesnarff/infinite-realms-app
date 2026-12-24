import { useEffect, useState, useSyncExternalStore } from 'react';

import { useCombat } from '@/contexts/CombatContext';
import {
  heldUntoldTurn,
  subscribeUntoldTurn,
  type UntoldTurn,
} from '@/services/combat/untold-turn';

/** The turn the engine has decided and the DM may still be telling. Every send clears it first. */
export const useDecidedTurn = (): UntoldTurn | null =>
  useSyncExternalStore(subscribeUntoldTurn, heldUntoldTurn);

/**
 * #2178, the one rule for the bar: it follows the engine, never the prose. True from the send until
 * the engine has decided the player's turn and the fight has been read again. A turn with nothing
 * for the engine to decide counts as deciding until its reply is here.
 */
export function useEngineDeciding(turnInFlight: boolean): boolean {
  const { refreshCombatState } = useCombat();
  const decided = useDecidedTurn();
  const [readFor, setReadFor] = useState<UntoldTurn | null>(null);

  useEffect(() => {
    if (!turnInFlight || !decided) return;
    let current = true;
    // The turn's own read of the fight comes after the prose. Without this one the buttons would
    // open on the fight as it was before the action.
    refreshCombatState().then(
      () => {
        if (current) setReadFor(decided);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [turnInFlight, decided, refreshCombatState]);

  return turnInFlight && !(decided && readFor === decided);
}
