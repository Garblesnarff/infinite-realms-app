import React, { useEffect, useId, useRef } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

interface DiceRollManualEntrySectionProps {
  manualMode: boolean;
  manualResult: string;
  resolvedFormula: string | null;
  /** The lowest and the highest total that this roll can give, when they are known. */
  totalRange?: { min: number; max: number } | null;
  onManualResultChange: (value: string) => void;
  onSubmit: () => void;
  onBackToRoll: () => void;
  onCancel?: () => void;
  faceOnly?: boolean;
  error?: string | null;
}

export const DiceRollManualEntrySection: React.FC<DiceRollManualEntrySectionProps> = React.memo(
  ({
    manualMode,
    manualResult,
    resolvedFormula,
    totalRange,
    onManualResultChange,
    onSubmit,
    onBackToRoll,
    onCancel,
    faceOnly = false,
    error = null,
  }) => {
    const manualInputId = useId();
    const errorId = useId();
    const inputRef = useRef<HTMLInputElement>(null);

    // The button that opened this is gone and had the focus. In the box, the player can type at
    // once and Escape reaches the prompt (#160).
    useEffect(() => {
      if (manualMode) inputRef.current?.focus();
    }, [manualMode]);

    return (
      <div className="space-y-3">
        <div>
          <label
            htmlFor={manualInputId}
            className="text-sm text-slate-600 mb-1 block [body.ir-table-look_&]:!text-[#2a1a0c]"
          >
            {faceOnly
              ? 'Enter the number on the d20 (1–20):'
              : resolvedFormula === null && !manualMode
                ? 'Roll formula could not be resolved — enter your dice result:'
                : 'Enter your roll result:'}
          </label>
          <Input
            ref={inputRef}
            id={manualInputId}
            type="number"
            value={manualResult}
            onChange={(e) => onManualResultChange(e.target.value)}
            placeholder={faceOnly ? 'd20 face, 1–20' : 'Enter total result...'}
            className="text-center text-lg font-mono [body.ir-table-look_&]:!border-[#6b4a24] [body.ir-table-look_&]:!bg-[#fffaf0] [body.ir-table-look_&]:!text-[#2a1a0c] [body.ir-table-look_&]:placeholder:!text-[#5a4028]"
            min={faceOnly ? 1 : (totalRange?.min ?? 1)}
            max={faceOnly ? 20 : (totalRange?.max ?? 100)}
            aria-describedby={error ? errorId : undefined}
            aria-invalid={error ? true : undefined}
          />
          {error ? (
            <p
              id={errorId}
              role="alert"
              className="mt-1 text-sm font-medium text-red-300 [body.ir-table-look_&]:!text-[#7a1016]"
            >
              {error}
            </p>
          ) : null}
        </div>

        <div className="flex gap-2">
          <Button
            type="button"
            onClick={onSubmit}
            disabled={!manualResult || isNaN(parseInt(manualResult))}
            className="min-h-11 flex-1"
          >
            Submit
          </Button>
          {/* Only show "Back to Roll" when user voluntarily entered manual mode */}
          {manualMode && resolvedFormula !== null && (
            <Button
              type="button"
              variant="outline"
              onClick={onBackToRoll}
              className="min-h-11 flex-1 border-white/20 bg-white/[0.03] text-foreground hover:bg-white/10 [body.ir-table-look_&]:!text-[#2a1a0c]"
            >
              Back to Roll
            </Button>
          )}
          {onCancel && !manualMode && (
            <Button
              type="button"
              variant="ghost"
              onClick={onCancel}
              className="min-h-11 flex-1 text-xs"
              size="sm"
            >
              Cancel
            </Button>
          )}
        </div>
      </div>
    );
  },
);
