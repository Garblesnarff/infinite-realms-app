import React, { memo, useMemo } from 'react';

import { CampaignTrackerPanel } from './CampaignTrackerPanel';
import { useShowTargetNumbers } from '../../../hooks/use-show-target-numbers';

import CombatInterface from '@/components/combat/CombatInterface';
import { Sheet, SheetContent } from '@/components/ui/sheet';
import { useOptionalCombat } from '@/contexts/CombatContext';
import { useMessageContext } from '@/contexts/MessageContext';
import { combatLogLines } from '@/utils/combat-log-lines';

/**
 * GameCombatSheet Component
 *
 * Displays the combat tracker interface in a side sheet.
 * Only shown when combat is active and user opens the tracker.
 *
 * ⚡ Bolt: Wrapped in React.memo to prevent redundant re-renders of the combat
 * tracker sheet when parent game layout updates.
 */

interface GameCombatSheetProps {
  showTracker: boolean;
  setShowTracker: (show: boolean) => void;
  sessionId: string;
}

export const GameCombatSheet: React.FC<GameCombatSheetProps> = memo(
  ({ showTracker, setShowTracker, sessionId }) => {
    const { messages = [] } = useMessageContext();
    const { showTargetNumbers } = useShowTargetNumbers();
    // #1095: the sheet's combat/out-of-combat branch follows server
    // state — the combat context, authoritatively synced from
    // GET /v1/combat/sessions/:id/active on mount, on broadcast, and
    // at the top of a DM turn — not the local showCombatMode toggle
    // or the message-parsed combat flag. Out of combat the sheet shows
    // the campaign trackers, not the Combat Ready card: a campaign
    // with trackers and no fight running showed only 'Prepare for
    // battle!' and no tracker values at all. No provider means no
    // combat, so the trackers view is the safe default there too.
    const combatState = useOptionalCombat()?.state;
    const isInCombat = combatState?.isInCombat ?? false;
    // Only read the chat while the sheet is open; the log is the engine lines the chat shows.
    const logLines = useMemo(
      () => (showTracker ? combatLogLines(messages, undefined, showTargetNumbers) : []),
      [showTracker, messages, showTargetNumbers],
    );

    return (
      <Sheet open={showTracker} onOpenChange={setShowTracker}>
        <SheetContent side="right" className="w-full sm:w-[420px] sm:max-w-[480px] overflow-y-auto">
          {isInCombat ? (
            <CombatInterface logLines={logLines} />
          ) : (
            <CampaignTrackerPanel sessionId={sessionId} />
          )}
        </SheetContent>
      </Sheet>
    );
  },
);

GameCombatSheet.displayName = 'GameCombatSheet';
