/* eslint-disable max-lines */

/**
 * Dice Roll Request Component
 * Displays when the DM requests a dice roll from the player
 */

import { Info } from 'lucide-react';
import React, { useCallback, useEffect, useRef } from 'react';

import { DEFAULT_TYPE_CONFIG, ROLL_TYPE_CONFIG } from './dice-roll-type-config';
import { DiceRollActionButtons } from './DiceRollActionButtons';
import { DiceRollManualEntrySection } from './DiceRollManualEntrySection';
import { DiceRollModifierControls } from './DiceRollModifierControls';
import { targetAcLabel } from '../../../shared/describe-attack-roll';
import { racialTraitsOf } from '../../../shared/racial-traits';

import type { RollRequest } from '@/types/roll-request';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useOptionalCharacter } from '@/contexts/CharacterContext';
import { DiceRollEmbed } from '@/features/game-session/components';
import { DeathSaveStanding } from '@/features/game-session/components/game/dying/DeathSaveStanding';
import { useInspirationArmed } from '@/features/game-session/contexts/inspiration-armed-context';
import { useShowTargetNumbers } from '@/features/game-session/hooks/use-show-target-numbers';
import { useDiceRollRequest, type RollResultHandler } from '@/hooks/game/use-dice-roll-request';
import logger from '@/lib/logger';
import { cn } from '@/lib/utils';
import { isSingleD20Formula } from '@/utils/roll-request/single-d20';

export type { RollRequest } from '@/types/roll-request';

/** Ticket #84 eyebrow copy by roll type; every other roll is the player's own. */
const ROLL_TRAY_EYEBROW: Record<string, string> = {
  initiative: 'Initiative',
  death_save: 'Death saving throw',
};

interface DiceRollRequestProps {
  request: RollRequest;
  /**
   * Receives every result the popup produces — the animated roll's total with its natural face,
   * or a hand-entered number with no details.
   */
  onResult: RollResultHandler;
  onRollCommit?: () => void;
  onCancel?: () => void;
  onRetry?: () => Promise<void>;
  isRetrying?: boolean;
  requestId?: string;
  pendingRollId?: string | null;
  rollError?: string | null;
  className?: string;
  /**
   * #160: the prompt is part of a card that has its own title and frame. The roll button is then
   * the card's yes, and Cancel is its no.
   */
  embedded?: { rollLabel: string; cancelLabel: string };
}

/**
 * Interactive Dice Roll Request Component
 * Shows when DM requests a roll, allows player to roll or input manually
 */
export const DiceRollRequest: React.FC<DiceRollRequestProps> = React.memo(
  ({
    request,
    onResult,
    onRollCommit,
    onCancel,
    onRetry,
    isRetrying = false,
    requestId,
    pendingRollId,
    rollError,
    className,
    embedded,
  }) => {
    const promptRef = useRef<HTMLDivElement>(null);
    const {
      manualMode,
      manualResult,
      setManualResult,
      manualError,
      hasAdvantage,
      hasDisadvantage,
      showDiceAnimation,
      isRolling,
      isSubmitting,
      character,
      rollCalculation,
      resolvedFormula,
      totalRange,
      effectiveManualMode,
      handleAutoRoll,
      handleDiceRollComplete,
      handleManualSubmit,
      handleEnterManually,
      handleBackToRoll,
      resetAfterFailedSubmit,
      toggleAdvantage,
      toggleDisadvantage,
    } = useDiceRollRequest({ request, onResult, onRollCommit });
    // #2327: an attack, a check or a save of a Halfling. Damage has no luck.
    const rollsLucky =
      request.type !== 'damage' &&
      request.type !== 'damage_taken' &&
      isSingleD20Formula(request.formula) &&
      racialTraitsOf(character?.race?.name, character?.subrace?.name).lucky;
    const { showTargetNumbers, setShowTargetNumbers } = useShowTargetNumbers();
    const hasInspiration = useOptionalCharacter()?.state.character?.inspiration === true;
    const { armed: inspirationArmed } = useInspirationArmed();
    // The hint teaches the coin. It is hidden once the coin is armed, or when advantage is already on.
    // Advantage is for a d20 roll only (#2107).
    const showInspirationHint =
      hasInspiration &&
      !inspirationArmed &&
      !hasAdvantage &&
      request.type !== 'damage' &&
      request.type !== 'damage_taken' &&
      isSingleD20Formula(request.formula);

    const config = ROLL_TYPE_CONFIG[request.type] || DEFAULT_TYPE_CONFIG;
    const isRollPending = Boolean(requestId && pendingRollId === requestId);
    const isRollInFlight = isRolling || isSubmitting || isRollPending;
    // #2137: once the dice are thrown on a phone, the choices made before the roll give their
    // height to the dice, so the total and the buttons are in the tray's 70dvh with no scroll.
    const beforeRollOnly = showDiceAnimation && (embedded ? 'hidden' : 'max-[699px]:hidden');

    useEffect(() => {
      const prompt = promptRef.current;
      (embedded ? prompt?.querySelector<HTMLElement>('[data-roll-button]') : prompt)?.focus();
      logger.info('ROLL_PROMPT_SHOWN', {
        requestId: requestId ?? 'unknown',
        check: request.purpose,
      });
      // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each prompt
    }, [requestId, request.purpose]);

    // A failed submission must leave the prompt usable (#2280).
    useEffect(() => {
      if (rollError) resetAfterFailedSubmit();
    }, [rollError, resetAfterFailedSubmit]);

    const handleRollClick = useCallback(() => {
      if (isRollInFlight) return;
      logger.info('ROLL_SUBMITTED', { requestId: requestId ?? 'unknown' });
      handleAutoRoll();
    }, [handleAutoRoll, isRollInFlight, requestId]);

    const handleManualSubmitClick = useCallback(() => {
      if (isRollInFlight) return;
      logger.info('ROLL_SUBMITTED', { requestId: requestId ?? 'unknown' });
      handleManualSubmit();
    }, [handleManualSubmit, isRollInFlight, requestId]);

    const handleBackToRollClick = useCallback(() => {
      handleBackToRoll();
      // The button that had focus is gone; without this the tray would not hear Escape.
      promptRef.current?.focus();
    }, [handleBackToRoll]);

    // Escape is the Cancel button (#84): it works only where that button shows and can be used.
    const isLoadingCharacter =
      !character && resolvedFormula === null && !rollCalculation.modifierUnknown;
    const canCancel =
      !isRollInFlight && !manualMode && !isLoadingCharacter && !(rollError && onRetry);
    const handleKeyDown = (event: React.KeyboardEvent): void => {
      // On a card, Escape in the number entry goes back one step: it is not the card's no.
      if (event.key === 'Escape' && embedded && manualMode && !isRollInFlight) {
        event.preventDefault();
        event.stopPropagation();
        handleBackToRollClick();
        return;
      }
      if (event.key !== 'Escape' || event.repeat || !onCancel || !canCancel) return;
      event.stopPropagation();
      onCancel();
    };

    // Docked in the roll tray between the story and the chat box (#2252), so it is compact:
    // at 390 px the Roll button, the chat box and the newest story line all have to fit.
    return (
      <Card
        ref={promptRef}
        tabIndex={-1}
        role={embedded ? 'group' : 'dialog'}
        aria-modal={embedded ? undefined : 'false'}
        aria-label={`${request.purpose} roll request`}
        data-testid="dice-roll-request"
        onKeyDown={handleKeyDown}
        className={cn(
          'w-full rounded-none border-0 text-foreground shadow-none outline-none',
          embedded
            ? 'bg-transparent'
            : 'ir-parchment border-t border-infinite-gold/50 bg-infinite-dark/95',
          className,
        )}
      >
        <div
          className={cn('space-y-2', !embedded && 'mx-auto max-w-3xl px-3 py-2.5 sm:px-4 sm:py-3')}
        >
          {/* Header */}
          {!embedded && (
            <div className="flex items-center gap-2 text-infinite-gold [body.ir-table-look_&]:!text-[#2a1a0c]">
              {config.icon}
              <span className="ir-text-min font-semibold uppercase tracking-[.12em]">
                {ROLL_TRAY_EYEBROW[request.type] ?? 'Your roll'}
              </span>
            </div>
          )}

          {/* Roll details: purpose, formula, breakdown, advantage */}
          <div
            data-testid="roll-details"
            // The embedded prompt puts the modifiers beside the formula where the card is wide.
            className={embedded ? 'flex flex-wrap items-center gap-x-4 gap-y-2' : 'space-y-2'}
          >
            <div
              className={cn(
                'flex flex-wrap items-baseline gap-x-3 gap-y-1',
                embedded && 'min-w-[10rem] flex-1',
              )}
            >
              {/* #1973: in the narrow Table tray the label takes its own row; beside the formula it
                  wrapped one word a line and pushed the card past the column's bottom edge. */}
              <p
                className={cn(
                  'min-w-0 flex-1 text-sm font-semibold leading-snug text-foreground [body.ir-table-look_&]:!text-[#2a1a0c]',
                  !embedded && 'lg:[body.ir-table-look_.ir-table-roll-host_&]:basis-full',
                )}
              >
                {embedded
                  ? 'Initiative'
                  : request.type === 'initiative'
                    ? 'Roll initiative'
                    : request.purpose}
              </p>{' '}
              <span className="font-mono text-lg font-bold tabular-nums text-foreground [body.ir-table-look_&]:!text-[#2a1a0c]">
                {rollCalculation.formula}
              </span>
              {showTargetNumbers && (request.dc != null || request.ac != null) && (
                <Badge
                  variant="outline"
                  className="text-xs text-muted-foreground [body.ir-table-look_&]:!text-[#2a1a0c]"
                >
                  {request.dc != null
                    ? `DC ${request.dc}`
                    : targetAcLabel(request.ac ?? 0, request.coverBonus)}
                </Badge>
              )}
            </div>

            {request.type === 'death_save' && <DeathSaveStanding />}

            {/* A death save has no hidden number: 10 is the rule for everybody. */}
            {request.type !== 'death_save' && (request.dc != null || request.ac != null) && (
              <div
                className={cn(
                  'flex flex-wrap items-center gap-2 text-sm [body.ir-table-look_&]:!text-[#2a1a0c]',
                  beforeRollOnly,
                )}
              >
                {!showTargetNumbers && (
                  <span>
                    {request.dc != null
                      ? 'DC hidden · the DM knows the number'
                      : 'AC hidden · the DM knows the number'}
                  </span>
                )}
                <button
                  type="button"
                  role="switch"
                  aria-checked={showTargetNumbers}
                  className="min-h-11 min-w-11 rounded border px-3"
                  onClick={() => setShowTargetNumbers(!showTargetNumbers)}
                >
                  Show target numbers: {showTargetNumbers ? 'On' : 'Off'}
                </button>
                {showInspirationHint && (
                  <span className="text-sm [body.ir-table-look_&]:!text-[#2a1a0c]">
                    Tap the Inspiration coin to roll with advantage (2d20, keep the higher).
                  </span>
                )}
              </div>
            )}
            {showInspirationHint && request.dc == null && request.ac == null && (
              <p className={cn('text-sm [body.ir-table-look_&]:!text-[#2a1a0c]', beforeRollOnly)}>
                Tap the Inspiration coin to roll with advantage (2d20, keep the higher).
              </p>
            )}

            {/* Modifier Breakdown */}
            {rollCalculation.breakdown.length > 1 && (
              <div
                className={cn(
                  'flex flex-wrap items-center gap-1 text-xs text-muted-foreground [body.ir-table-look_&]:!text-[#2a1a0c]',
                  beforeRollOnly,
                )}
              >
                <Info className="h-3 w-3" aria-hidden="true" />
                {rollCalculation.breakdown.map((part, index) => (
                  <span
                    key={`${part}-${index}`}
                    className="rounded border border-current px-2 py-1"
                  >
                    {part.replace(
                      / ([+-])(?=\d)/,
                      (_match, sign: string) => ` ${sign === '-' ? '−' : '+'} `,
                    )}
                  </span>
                ))}
                {rollCalculation.isProficient && (
                  <Badge variant="secondary" className="px-1 py-0 text-xs">
                    Proficient
                  </Badge>
                )}
              </div>
            )}

            {/* Advantage/Disadvantage Controls */}
            {request.type !== 'damage' && isSingleD20Formula(request.formula) && (
              <div className={cn(beforeRollOnly, embedded && 'max-w-full [&>div]:mt-0')}>
                <DiceRollModifierControls
                  hasAdvantage={hasAdvantage}
                  hasDisadvantage={hasDisadvantage}
                  onToggleAdvantage={toggleAdvantage}
                  onToggleDisadvantage={toggleDisadvantage}
                />
              </div>
            )}
          </div>

          {/* Roll Actions */}
          {rollError && onRetry ? (
            <Button onClick={() => void onRetry()} disabled={isRetrying}>
              {isRetrying ? 'Retrying…' : 'Retry'}
            </Button>
          ) : !effectiveManualMode ? (
            <div className="space-y-2">
              {rollCalculation.modifierUnknown ? (
                <div className="space-y-2">
                  <p
                    role="status"
                    className="py-2 text-center text-sm text-muted-foreground [body.ir-table-look_&]:!text-[#2a1a0c]"
                  >
                    Could not calculate your bonus.
                  </p>
                  {onCancel && (
                    <div className="flex justify-center">
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={onCancel}
                        className="min-h-11 text-sm text-foreground/80 hover:bg-white/10 hover:text-foreground"
                        aria-label="Dismiss roll request"
                      >
                        Cancel
                      </Button>
                    </div>
                  )}
                </div>
              ) : !character && resolvedFormula === null ? (
                <div className="flex items-center justify-center gap-2 py-2 text-sm text-muted-foreground">
                  <div className="h-4 w-4 animate-spin rounded-full border-b-2 border-muted-foreground" />
                  Loading character data…
                </div>
              ) : (
                <>
                  {showDiceAnimation && resolvedFormula && (
                    // The dice card repeats the purpose shown above, so that line goes (#2107).
                    <div className="rounded-lg border border-white/10 p-2 max-[699px]:p-0 [&_[title^='Purpose:']]:hidden">
                      <DiceRollEmbed
                        expression={resolvedFormula}
                        purpose={request.purpose}
                        onRoll={handleDiceRollComplete}
                        autoRoll={true}
                        showAnimation={true}
                        advantage={hasAdvantage && !hasDisadvantage}
                        disadvantage={hasDisadvantage && !hasAdvantage}
                        lucky={rollsLucky}
                        isAttack={request.type === 'attack'}
                      />
                    </div>
                  )}
                  <DiceRollActionButtons
                    formula={rollCalculation.formula}
                    purpose={request.purpose}
                    isRolling={isRollInFlight}
                    onAutoRoll={handleRollClick}
                    onEnterManually={handleEnterManually}
                    onCancel={onCancel}
                    {...embedded}
                  />
                </>
              )}
            </div>
          ) : (
            <DiceRollManualEntrySection
              manualMode={manualMode}
              manualResult={manualResult}
              resolvedFormula={resolvedFormula}
              totalRange={totalRange}
              onManualResultChange={setManualResult}
              onSubmit={handleManualSubmitClick}
              onBackToRoll={handleBackToRollClick}
              onCancel={onCancel}
              faceOnly={request.engineOwned === true}
              error={manualError}
            />
          )}

          {rollError && (
            <p
              role="alert"
              className="text-center text-sm font-medium text-red-300 [body.ir-table-look_&]:!text-[#7a1016]"
            >
              {rollError}
            </p>
          )}

          {/* Hint Text: the buttons say it at phone width, where every line costs story. */}
          {!rollCalculation.modifierUnknown && !embedded && (
            <p className="hidden text-center text-xs text-muted-foreground sm:block [body.ir-table-look_&]:!text-[#2a1a0c]">
              {effectiveManualMode
                ? request.engineOwned
                  ? 'Enter the number on the d20 (1–20). Your bonus is added automatically.'
                  : 'Enter the total result of your dice roll'
                : "Roll here, or 'Enter my own roll' if you roll physical dice"}
            </p>
          )}
        </div>
      </Card>
    );
  },
);
