import React from 'react';

import { SavePips } from './SavePips';
import { useDyingHero } from './use-dying-hero';

/**
 * The count of the dying hero's saves on the roll tray (#2402). Below 1024 px the tray lies over
 * the dying panel, so the count and the last result stand on the tray too. From 1024 px up both are
 * in view, and the panel has it.
 */
export const DeathSaveStanding: React.FC = () => {
  const { player, successes, failures, lastSave } = useDyingHero();
  if (!player) return null;
  return (
    <div
      data-testid="death-save-standing"
      className="rounded-lg bg-[#121b30] px-3 py-2 text-[#eaeefa] lg:hidden"
    >
      <SavePips successes={successes} failures={failures} />
      <p className="mt-1 text-sm">
        {lastSave ?? '10 or higher saves. Three saves: you live. Three failures: you die.'}
      </p>
    </div>
  );
};
