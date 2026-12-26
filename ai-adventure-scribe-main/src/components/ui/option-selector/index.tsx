/**
 * Option Selector Component
 *
 * Reusable UI component for selecting enhancement options during
 * character and campaign creation.
 */

import React from 'react';

import { MechanicalEffectsDisplay } from './MechanicalEffectsDisplay';
import { OptionInput } from './OptionInput';

import type { EnhancementOption, OptionSelection, OptionType } from '@/types/enhancement-options';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { validateOptionSelection } from '@/types/enhancement-options';

interface OptionSelectorProps<T extends OptionType = OptionType> {
  option: EnhancementOption<T>;
  value?: OptionSelection<T>;
  onChange: (selection: OptionSelection<T>) => void;
  disabled?: boolean;
  showMechanicalEffects?: boolean;
  /** For an option with `byChance`: one of its ready-made texts, not the one it has now. */
  onPickByChance?: (optionId: string, current?: unknown) => string;
  compact?: boolean;
  itemLayout?: 'list' | 'cards';
}

/**
 * Main OptionSelector component.
 * Orchestrates the selection of enhancement options using sub-components.
 */
export function OptionSelector<T extends OptionType = OptionType>({
  option,
  value,
  onChange,
  disabled = false,
  showMechanicalEffects = true,
  onPickByChance,
  compact = false,
  itemLayout = 'list',
}: OptionSelectorProps<T>) {
  const [customValue, setCustomValue] = React.useState(value?.customValue || '');
  const headerId = React.useId();

  const handleValueChange = (newValue: OptionSelection<T>['value']) => {
    const selection: OptionSelection<T> = {
      optionId: option.id,
      value: newValue,
      customValue: customValue || undefined,
      timestamp: new Date().toISOString(),
    };

    if (validateOptionSelection(option, selection)) {
      onChange(selection);
    }
  };

  const handleCustomValueChange = (newCustomValue: string) => {
    setCustomValue(newCustomValue);
    if (value) {
      onChange({
        ...value,
        customValue: newCustomValue || undefined,
      });
    }
  };

  const pickByChance = (): void => {
    if (!onPickByChance) return;
    onChange({
      optionId: option.id,
      value: onPickByChance(option.id, value?.value) as OptionSelection<T>['value'],
      customValue: customValue || undefined,
      timestamp: new Date().toISOString(),
    });
  };

  return (
    <Card
      className={`transition-all duration-200 ${disabled ? 'opacity-60' : 'hover:shadow-md'} ${compact ? 'p-2' : ''}`}
    >
      <CardHeader className={compact ? 'py-2' : 'pb-3'}>
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-2">
            {option.icon && <span className="text-lg">{option.icon}</span>}
            <CardTitle className={compact ? 'text-sm' : 'text-base'}>{option.name}</CardTitle>
          </div>
        </div>
        <CardDescription className={compact ? 'text-xs' : 'text-sm'}>
          {option.description}
        </CardDescription>
      </CardHeader>

      <CardContent className={compact ? 'space-y-2 pt-0' : 'space-y-4'}>
        <OptionInput
          option={option}
          value={value}
          disabled={disabled}
          itemLayout={itemLayout}
          compact={compact}
          headerId={headerId}
          handleValueChange={handleValueChange}
          pickByChance={pickByChance}
        />

        {/* Custom value input for additional details */}
        {option.type !== 'text' && (
          <div className="space-y-2">
            <Label
              htmlFor={`${option.id}-custom`}
              className={compact ? 'text-xs font-medium' : 'text-sm font-medium'}
            >
              Additional Notes (Optional)
            </Label>
            <Input
              id={`${option.id}-custom`}
              value={customValue}
              onChange={(e) => handleCustomValueChange(e.target.value)}
              disabled={disabled}
              placeholder="Add custom details or modifications..."
              className={compact ? 'text-xs h-8' : 'text-sm'}
            />
          </div>
        )}

        <MechanicalEffectsDisplay option={option} showMechanicalEffects={showMechanicalEffects} />
      </CardContent>
    </Card>
  );
}
