import { Weight } from 'lucide-react';
import React from 'react';

import type { Currency } from './CurrencyCard';
import type { Character } from '@/types/character';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { calculateEncumbrance } from '@/utils/character-calculations';

interface WeightCardProps {
  character: Character;
  currency: Currency;
}

/**
 * Displays carrying capacity and weight status
 */
export const WeightCard: React.FC<WeightCardProps> = ({ character, currency }) => {
  // SRD 5.1: a hero carries 15 lb for each point of Strength, and is not slowed below that. The
  // "encumbered" steps are a variant rule that the game does not play (#2373).
  const { totalWeight, carryingCapacity } = calculateEncumbrance(character, currency);
  const tooHeavy = totalWeight > carryingCapacity;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Weight className="w-5 h-5 text-blue-500" />
          Carrying Capacity
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="space-y-3">
          <div className="flex justify-between items-center">
            <span className="text-sm">Current Weight</span>
            <span className={`font-bold ${tooHeavy ? 'text-red-600' : 'text-green-600'}`}>
              {Number(totalWeight.toFixed(2))} lbs
            </span>
          </div>

          <div className="space-y-1">
            <div className="flex justify-end text-xs text-muted-foreground">
              <span>Max: {carryingCapacity} lbs</span>
            </div>
            <Progress
              value={Math.min(100, (totalWeight / carryingCapacity) * 100)}
              className="h-2"
              indicatorClassName={tooHeavy ? 'bg-red-500' : 'bg-green-500'}
              aria-label="Carrying capacity"
            />
          </div>

          {tooHeavy && (
            <p className="text-sm text-muted-foreground">
              This is more than {character.name || 'your hero'} can carry.
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
};
