import React from 'react';

import type { CombatEncounter as Encounter } from '@/types/combat';

import { Card, CardContent } from '@/components/ui/card';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

interface ActionPanelProps {
  activeEncounter: Encounter;
  currentParticipantId: string;
  /** Player view: whether the engine's turn pointer is on the signed-in player. */
  isPlayersTurn?: boolean;
}

/**
 * ⚡ Bolt: Wrapped in React.memo to prevent unnecessary re-renders of the combat action panel
 * when unrelated combat state changes occur. This is a high-frequency component
 * during active encounters.
 */
const ActionPanel: React.FC<ActionPanelProps> = React.memo(
  ({ activeEncounter, currentParticipantId, isPlayersTurn = false }) => {
    const currentParticipant = activeEncounter.participants.find(
      (p) => p.id === currentParticipantId,
    );

    if (!currentParticipant) {
      return null;
    }

    // The name the result cards show: a creature seated under a DM label reads by its
    // bestiary heading here too (#876).
    const currentLabel = currentParticipant.displayName ?? currentParticipant.name;
    const turnLabel = isPlayersTurn ? 'Your turn' : `${currentLabel}'s turn`;

    return (
      <Card>
        <CardContent className="p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <Tooltip>
                <TooltipTrigger asChild>
                  <div
                    className="w-3 h-3 bg-amber-500 rounded-full animate-pulse cursor-help focus-visible:ring-2 focus-visible:ring-amber-500 outline-none"
                    role="status"
                    aria-label="Current turn indicator"
                    tabIndex={0}
                  ></div>
                </TooltipTrigger>
                <TooltipContent>
                  <p>Current Turn</p>
                </TooltipContent>
              </Tooltip>
              <span className="font-semibold text-foreground">{turnLabel}</span>
            </div>
          </div>
        </CardContent>
      </Card>
    );
  },
);

ActionPanel.displayName = 'ActionPanel';

export default ActionPanel;
