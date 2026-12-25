import React, { useMemo } from 'react';

import type { ChatMessage } from '@/types/game';
import type { ActionOption } from '@/utils/parseMessageOptions';

import { ActionOptions } from '@/components/game/ActionOptions';
import { useCombat } from '@/contexts/CombatContext';
import { useCombatLegalActions } from '@/features/game-session/hooks/use-combat-legal-actions';
import logger from '@/lib/logger';
import {
  hasPendingCombatEntryConfirmation,
  onCombatEntryConfirmationPendingChange,
} from '@/services/combat/combat-entry-confirmation-bridge';
import { playerOptionForDisplay } from '@/utils/parseMessageOptions';

const MAX_STORY_OPTIONS = 3;

interface DynamicOptionsSectionProps {
  options: ActionOption[];
  onOptionSelect: (optionText: string) => Promise<void>;
  hasDynamicOverlay: boolean;
  onSendMessage?: (message: ChatMessage) => Promise<void>;
  /** False for a past message: it keeps its own options and never turns into the combat menu. */
  isLatest?: boolean;
  /**
   * A roll tray is open (#760). Option clicks must not start another action,
   * or the tray is set aside.
   */
  rollTrayOpen?: boolean;
  /**
   * GP-015 (#219): the DM's narration turn carried no action choices. Say why
   * instead of rendering nothing — but only on the latest message.
   */
  showNoOptionsNotice?: boolean;
  /**
   * The opening renders its choices with the scene text (#1023). Later
   * narration keeps the roleplay delay.
   */
  showImmediately?: boolean;
  /** A question of the engine: each choice is an answer, so none is left out (#2291). */
  showAll?: boolean;
}

/**
 * DynamicOptionsSection Component
 * Displays action suggestions parsed inline from the DM message text
 * (see parseMessageOptions / ActionOptions).
 *
 * ⚡ Bolt: Wrapped in React.memo to prevent redundant re-renders of the options
 * section when unrelated message list state changes.
 */
export const DynamicOptionsSection: React.FC<DynamicOptionsSectionProps> = React.memo(
  ({
    options,
    onOptionSelect,
    hasDynamicOverlay,
    onSendMessage,
    isLatest = true,
    showNoOptionsNotice = false,
    showImmediately = false,
    showAll = false,
    rollTrayOpen = false,
  }) => {
    const { state: combatState } = useCombat();
    const showCombatMenu = isLatest && combatState.isInCombat;
    const encounter = combatState.activeEncounter;
    // #1678: while the fight prompt is open, the option chips are disabled. The prompt is the
    // only way forward; typed words still decline it (#400).
    const [fightPromptOpen, setFightPromptOpen] = React.useState(hasPendingCombatEntryConfirmation);
    React.useEffect(() => onCombatEntryConfirmationPendingChange(setFightPromptOpen), []);
    const { actions, isPlayerTurn, isRefreshing, error, runAction } = useCombatLegalActions({
      enabled: showCombatMenu,
      onSendMessage,
      onSendText: onOptionSelect,
    });

    // A greyed Cast row is a description on the action bar, not a numbered choice (#1171).
    // The same filter feeds the click, so a later chip keeps the action it names.
    const choosableActions = useMemo(() => actions.filter((action) => !action.narrated), [actions]);
    React.useEffect(() => {
      if (!showCombatMenu && !showAll && isLatest && options.length > MAX_STORY_OPTIONS) {
        logger.info('[DynamicOptionsSection] Extra story options', { count: options.length });
      }
    }, [showCombatMenu, showAll, isLatest, options.length]);

    const renderedOptions = useMemo<ActionOption[]>(() => {
      if (!showCombatMenu) {
        // The engine's choices stand in the first person already, and a name can hold "You".
        if (showAll) return options;
        return options.slice(0, MAX_STORY_OPTIONS).map(playerOptionForDisplay);
      }
      if (!isPlayerTurn) return [];
      return choosableActions.map((action, index) => ({
        id: `combat-${action.type}-${index}`,
        number: index + 1,
        text: action.label,
        fullText: action.label,
      }));
    }, [showCombatMenu, isPlayerTurn, choosableActions, options, showAll]);

    if (!renderedOptions || renderedOptions.length === 0) {
      // GP-015 (#219): a narration turn with no suggested actions says why,
      // explicitly, on the latest message only — past turns stay quiet. Never
      // while the combat menu owns this slot (legal actions loading, or
      // another participant's turn): the "story is open" copy would be wrong
      // in a fight.
      if (showNoOptionsNotice && isLatest && !showCombatMenu) {
        return (
          <div
            data-testid="no-action-options-notice"
            className="mt-2 text-sm text-muted-foreground italic [body.ir-table-look_&]:!text-[color:var(--ir-ink)]"
          >
            No suggested actions for this beat — the story is open, so tell the DM what you do.
          </div>
        );
      }
      return null;
    }

    const handleSelection = async (option: ActionOption): Promise<void> => {
      // An open tray owns the turn. A click must not send, and must not run an engine action.
      if (rollTrayOpen || fightPromptOpen) return;
      if (!showCombatMenu || !encounter?.id) {
        await onOptionSelect(option.text);
        return;
      }
      const action = choosableActions[option.number - 1];
      if (!action) return;
      await runAction(action);
    };

    return (
      <div className="w-full mt-3">
        {error && <p role="alert">{error}</p>}
        {fightPromptOpen && (
          <p data-testid="fight-prompt-chip-reason" className="mb-2 text-sm text-muted-foreground">
            Answer the fight question first.
          </p>
        )}
        <ActionOptions
          options={renderedOptions}
          ideaCards={!showCombatMenu}
          disabled={!isLatest || rollTrayOpen || fightPromptOpen}
          onOptionSelect={handleSelection}
          resetSelectionAfterCompletion={showCombatMenu}
          delay={hasDynamicOverlay || showCombatMenu || showImmediately ? 0 : 10000}
          isLoading={isRefreshing}
        />
      </div>
    );
  },
);
