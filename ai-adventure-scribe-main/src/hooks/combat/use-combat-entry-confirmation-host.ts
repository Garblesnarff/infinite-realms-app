import { useEffect, useRef, useState } from 'react';

import type {
  CombatEntryConfirmationSpec,
  CombatEntryConfirmationHost,
} from '@/services/combat/combat-entry-confirmation-bridge';

import {
  clearCombatEntryConfirmationHost,
  setCombatEntryConfirmationHost,
  settlePendingCombatEntryConfirmation,
} from '@/services/combat/combat-entry-confirmation-bridge';
import { dropEntryInitiative, throwEntryInitiative } from '@/services/combat/player-roll-bridge';

export interface PendingCombatEntryConfirmation {
  spec: CombatEntryConfirmationSpec;
  confirm: (target?: string) => void;
  /** #160: the player threw the initiative die. That is the yes; the card stays until it lands. */
  throwInitiative: () => void;
  /** The die of `throwInitiative` landed on this natural face. */
  landInitiative: (d20: number) => void;
  /** The die is in the air: the fight is confirmed, and the card takes no other answer. */
  rolling: boolean;
  decline: () => void;
}

/** Connects the async entry gate to the React confirmation surface. */
export function useCombatEntryConfirmationHost(
  ownerKey?: string,
): PendingCombatEntryConfirmation | null {
  const [pendingSpec, setPendingSpec] = useState<CombatEntryConfirmationSpec | null>(null);
  const [rollingSpec, setRollingSpec] = useState<CombatEntryConfirmationSpec | null>(null);
  const landRef = useRef<((d20: number | null) => void) | null>(null);

  useEffect(() => {
    const entryHost: CombatEntryConfirmationHost = {
      present: (spec, _settle) => {
        // A die still in the air belongs to the card before this one: the engine rolls that one.
        landRef.current?.(null);
        landRef.current = null;
        dropEntryInitiative();
        setRollingSpec(null);
        setPendingSpec(spec);
        return () => {
          setPendingSpec((current) => (current === spec ? null : current));
        };
      },
    };
    setCombatEntryConfirmationHost(entryHost, ownerKey);

    return () => {
      // The card is gone and its die with it: the engine rolls, as for any prompt that unmounts.
      landRef.current?.(null);
      landRef.current = null;
      setRollingSpec(null);
      // React can tear down and immediately remount this owner during a StrictMode pass or a
      // list refresh. Wait for the replacement host before treating the unmount as a real route
      // change/session leave; the bridge reattaches same-session pending UI to that replacement.
      queueMicrotask(() => {
        const stillOwnsHost = clearCombatEntryConfirmationHost(entryHost);
        if (stillOwnsHost) settlePendingCombatEntryConfirmation(false);
      });
    };
  }, [ownerKey]);

  const spec = pendingSpec ?? rollingSpec;
  if (!spec) return null;
  return {
    spec,
    rolling: pendingSpec === null,
    throwInitiative: () => {
      if (!pendingSpec) return;
      const thrown = pendingSpec;
      setRollingSpec(thrown);
      landRef.current = throwEntryInitiative(() =>
        setRollingSpec((current) => (current === thrown ? null : current)),
      );
      settlePendingCombatEntryConfirmation(true);
    },
    landInitiative: (d20) => {
      landRef.current?.(d20);
      landRef.current = null;
      setRollingSpec(null);
    },
    confirm: (target) => settlePendingCombatEntryConfirmation(true, target),
    decline: () => settlePendingCombatEntryConfirmation(false),
  };
}
