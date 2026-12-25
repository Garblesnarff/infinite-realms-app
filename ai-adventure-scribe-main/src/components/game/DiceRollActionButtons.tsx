import { Dice6 } from 'lucide-react';
import React from 'react';

import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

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

interface DiceRollActionButtonsProps {
  formula: string;
  purpose: string;
  isRolling: boolean;
  onAutoRoll: () => void;
  onEnterManually: () => void;
  onCancel?: () => void;
}

export const DiceRollActionButtons: React.FC<DiceRollActionButtonsProps> = React.memo(
  ({ formula, purpose, isRolling, onAutoRoll, onEnterManually, onCancel }) => (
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
              aria-label={`Roll ${formula} for ${purpose}`}
            >
              <Dice6 className="w-4 h-4 mr-2 max-[699px]:hidden" aria-hidden="true" />
              {isRolling ? 'Rolling...' : rollButtonLabel(formula)}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            <p>{`Roll ${formula} for ${purpose}`}</p>
          </TooltipContent>
        </Tooltip>

        <div className="flex flex-[3_1_11rem] gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="outline"
                onClick={onEnterManually}
                disabled={isRolling}
                className="min-h-11 flex-1 max-[699px]:min-w-max max-[699px]:px-2 border-white/20 bg-white/[0.03] text-sm text-foreground hover:bg-white/10 [body.ir-table-look_&]:!text-[#2a1a0c]"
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
                  className="min-h-11 flex-1 max-[699px]:min-w-max max-[699px]:px-2 text-sm text-foreground/80 hover:bg-white/10 hover:text-foreground [body.ir-table-look_&]:!text-[#2a1a0c]"
                  aria-label="Dismiss roll request"
                >
                  Cancel
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <p>Dismiss roll request</p>
              </TooltipContent>
            </Tooltip>
          )}
        </div>
      </div>
    </TooltipProvider>
  ),
);
