/**
 * Combat Interface Component
 *
 * Main combat UI that integrates all combat components.
 * The player view is read-only (#2257): turn order, HP and the log. Nothing in it starts an
 * action or changes state.
 */

import { Shield, Users } from 'lucide-react';
import React, { useId } from 'react';

import ActionPanel from './ActionPanel';
import CombatLogSection from './CombatLogSection';
import { CombatReadyCard } from './CombatReadyCard';
import EnemyCard from './EnemyCard';
import HPTracker from './HPTracker';
import InitiativeTracker from './InitiativeTracker';

import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useOptionalCharacter } from '@/contexts/CharacterContext';
import {
  summarizeCombatTurn,
  turnBarTitle,
} from '@/features/game-session/components/game/overhaul/combat-turn-order';
import { useCombatActions } from '@/hooks/use-combat-actions';

interface CombatInterfaceProps {
  /** Engine lines for the log, latest first (the same lines the chat shows). */
  logLines?: readonly string[];
}

const CombatInterface: React.FC<CombatInterfaceProps> = ({ logLines = [] }) => {
  const trackerId = useId();
  const {
    activeEncounter,
    isInCombat,
    playerParticipants,
    enemyParticipants,
    isPlayersTurn,
    showCombatMode,
    localShowInitiativeTracker,
    setLocalShowInitiativeTracker,
  } = useCombatActions();

  const activeCharacterName = useOptionalCharacter()?.state.character?.name;

  // The dot's accessible name is the TurnBar copy (#85): the title the bar shows for
  // the current turn, or the loading title while no one holds the turn yet.
  const turnSummary = React.useMemo(() => summarizeCombatTurn(activeEncounter), [activeEncounter]);
  const playerDown = React.useMemo(() => {
    const playerParticipant = activeEncounter?.participants.find(
      (participant) => participant.participantType === 'player' && participant.isActive !== false,
    );
    return (playerParticipant?.currentHitPoints ?? 1) <= 0;
  }, [activeEncounter]);
  const combatStatusLabel = turnSummary
    ? turnBarTitle(turnSummary, null, playerDown)
    : 'Setting up the fight…';

  // Show the pre-combat card only if combat hasn't started
  if (!isInCombat && !showCombatMode) {
    return (
      <CombatReadyCard
        playerParticipants={playerParticipants}
        enemyParticipants={enemyParticipants}
        activeCharacterName={activeCharacterName}
      />
    );
  }

  return (
    <TooltipProvider>
      <div className="space-y-6">
        {/* Combat Header */}
        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-2 pb-2">
            <div className="flex items-center gap-3">
              <div
                className="w-3 h-3 bg-red-500 rounded-full animate-pulse"
                role="status"
                aria-label={combatStatusLabel}
              ></div>
              <CardTitle className="text-xl">
                Turn order · Round {activeEncounter?.currentRound || 1}
              </CardTitle>
            </div>

            <div className="flex items-center gap-2">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setLocalShowInitiativeTracker(!localShowInitiativeTracker)}
                    aria-label={
                      localShowInitiativeTracker
                        ? 'Hide initiative tracker'
                        : 'Show initiative tracker'
                    }
                    aria-expanded={localShowInitiativeTracker}
                    aria-controls={trackerId}
                  >
                    {localShowInitiativeTracker ? 'Hide' : 'Show'} Tracker
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <p>{localShowInitiativeTracker ? 'Hide' : 'Show'} initiative tracker</p>
                </TooltipContent>
              </Tooltip>
            </div>
          </CardHeader>
        </Card>

        {/* One column: this lives in a 420 px side sheet, so viewport breakpoints would cram it */}
        <div className="grid grid-cols-1 gap-6">
          {/* Initiative Tracker */}
          {localShowInitiativeTracker && (
            <div id={trackerId}>
              <InitiativeTracker />
            </div>
          )}

          {/* Main Combat Area */}
          <div>
            <div className="space-y-6">
              {activeEncounter?.currentTurnParticipantId && (
                <ActionPanel
                  activeEncounter={activeEncounter}
                  currentParticipantId={activeEncounter.currentTurnParticipantId}
                  isPlayersTurn={isPlayersTurn}
                />
              )}

              {/* Player Character Trackers */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Users className="w-5 h-5" />
                    Party Status
                  </CardTitle>
                </CardHeader>
                <CardContent className="grid grid-cols-1 gap-4">
                  {playerParticipants.map((participant) => (
                    <HPTracker key={participant.id} participant={participant} />
                  ))}
                </CardContent>
              </Card>

              {/* Enemy Cards */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Shield className="w-5 h-5" />
                    Enemies
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-1 gap-4">
                    {enemyParticipants.map((enemy) => (
                      <EnemyCard key={enemy.id} enemyId={enemy.id} />
                    ))}

                    {enemyParticipants.length === 0 && (
                      <div className="text-center py-8 text-muted-foreground">
                        <Users className="w-12 h-12 mx-auto mb-4 text-gray-400" />
                        <p>No enemies in combat</p>
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>

              <CombatLogSection lines={logLines} />
            </div>
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
};

export default CombatInterface;
