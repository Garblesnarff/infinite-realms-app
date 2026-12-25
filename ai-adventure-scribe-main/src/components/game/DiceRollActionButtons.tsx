import { Dice6 } from 'lucide-react';
import React from 'react';

import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/**
 * The button names the die it rolls (#84: "Roll d20", not "Roll Dice").
 * A damage prompt rolls its own die, so the label follows the formula.
 * An unparseable formula falls back to a neutral "Roll", never a die lie.
 */
function rollButtonLabel(formula: string): string {
  const match = /^(\d*)d(\d+)/.exec(formula);
  if (!match) return 'Roll';
  const count = match[1] === '' ? 1 : Number(match[1]);
  return count === 1 ? `Roll d${match[2]}` : `Roll ${count}d${match[2]}`;
}

/** "Do something else" is longer than "Cancel": in a narrow tray the words take two lines. */
const WRAPS = 'h-auto min-w-0 whitespace-normal px-2 leading-tight';

interface DiceRollActionButtonsProps {
  formula: string;
  purpose: string;
  isRolling: boolean;
  onAutoRoll: () => void;
  onEnterManually: () => void;
  onCancel?: () => void;
  /** #160: words for a prompt whose roll also answers a question. */
  rollLabel?: string;
  cancelLabel?: string;
}

export const DiceRollActionButtons: React.FC<DiceRollActionButtonsProps> = React.memo(
  ({
    formula,
    purpose,
    isRolling,
    onAutoRoll,
    onEnterManually,
    onCancel,
    rollLabel,
    cancelLabel,
  }) => (
    <TooltipProvider>
      <div className="flex flex-wrap gap-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              onClick={onAutoRoll}
              disabled={isRolling}
              variant="ir-gold"
              className="ir-brass-btn ir-brass-sheen min-h-11 flex-[2_1_5rem] font-semibold max-[699px]:!min-w-max max-[699px]:!px-3"
              data-roll-button
              aria-label={rollLabel ? undefined : `Roll ${formula} for ${purpose}`}
            >
              <Dice6 className="w-4 h-4 mr-2 max-[699px]:hidden" aria-hidden="true" />
              {isRolling ? 'Rolling...' : (rollLabel ?? rollButtonLabel(formula))}
            </Button>
          </TooltipTrigger>
          {/* It opens on focus and takes the first Escape, which is the no of an embedded prompt. */}
          {!rollLabel && (
            <TooltipContent>
              <p>{`Roll ${formula} for ${purpose}`}</p>
            </TooltipContent>
          )}
        </Tooltip>

        <div className="flex flex-[3_1_11rem] gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="outline"
                onClick={onEnterManually}
                disabled={isRolling}
                className={cn(
                  'min-h-11 flex-1 max-[699px]:min-w-max max-[699px]:px-2 border-white/20 bg-white/[0.03] text-sm text-foreground hover:bg-white/10 [body.ir-table-look_&]:!text-[#2a1a0c]',
                  cancelLabel && WRAPS,
                )}
                aria-label="Enter my own roll: roll physical dice and enter result manually"
              >
                Enter my own roll
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              <p>Roll physical dice and enter result manually</p>
            </TooltipContent>
          </Tooltip>

          {onCancel && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={onCancel}
                  disabled={isRolling}
                  className={cn(
                    'min-h-11 flex-1 max-[699px]:min-w-max max-[699px]:px-2 text-sm text-foreground/80 hover:bg-white/10 hover:text-foreground [body.ir-table-look_&]:!text-[#2a1a0c]',
                    cancelLabel && WRAPS,
                  )}
                  aria-label={cancelLabel ? undefined : 'Dismiss roll request'}
                >
                  {cancelLabel ?? 'Cancel'}
                </Button>
              </TooltipTrigger>
              {!cancelLabel && (
                <TooltipContent>
                  <p>Dismiss roll request</p>
                </TooltipContent>
              )}
            </Tooltip>
          )}
        </div>
      </div>
    </TooltipProvider>
  ),
);
