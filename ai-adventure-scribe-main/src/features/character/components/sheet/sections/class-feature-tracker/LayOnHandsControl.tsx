import React, { useId, useState } from 'react';

import { refusalToastText } from './refusal-toast-text';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useIsInCombatOptional } from '@/contexts/in-combat-flag';
import { useSheetHitPointsOptional } from '@/contexts/sheet-hit-points';
import { useToast } from '@/hooks/use-toast';
import logger from '@/lib/logger';
import { userDataApi } from '@/services/user-data-api';

interface LayOnHandsControlProps {
  characterId: string;
  /** The pool's remaining points, as the sheet shows them. */
  pool: number;
}

/**
 * #1554: Lay on Hands out of combat. Heal the paladin from the pool, or cure a poison for 5 points.
 * The engine draws the pool; this control only names the amount. A disease exists only in the story,
 * so a button for it took 5 points for nothing (#2261).
 */
export const LayOnHandsControl: React.FC<LayOnHandsControlProps> = ({ characterId, pool }) => {
  const { toast } = useToast();
  const [amount, setAmount] = useState('1');
  const [busy, setBusy] = useState(false);
  const fullHealthHintId = useId();
  // In combat the Lay on Hands is an Action: the sheet control steps aside for the combat chips.
  const inCombat = useIsInCombatOptional();
  // #1643: at full HP a heal is refused, so Heal self is disabled with the reason beside it.
  const hitPoints = useSheetHitPointsOptional();
  const atFullHealth = hitPoints !== null && hitPoints.current >= hitPoints.maximum;
  const parsed = Math.trunc(Number(amount));
  const validAmount = Number.isInteger(parsed) && parsed >= 1 && parsed <= pool;

  const run = async (body: { amount?: number; cure?: 'poison' }) => {
    setBusy(true);
    try {
      const result = await userDataApi.layOnHands(characterId, body);
      toast({ title: 'Lay on Hands', description: result.message });
      window.dispatchEvent(new CustomEvent('character-state-updated'));
    } catch (error) {
      logger.error('Lay on Hands failed', error);
      toast({
        title: 'Lay on Hands',
        description: refusalToastText(error),
        variant: 'destructive',
      });
    } finally {
      setBusy(false);
    }
  };

  if (inCombat) {
    return (
      <p className="mt-2 text-xs text-muted-foreground">
        In combat, use Lay on Hands from the combat actions.
      </p>
    );
  }

  return (
    <div className="mt-2 space-y-2" aria-label="Lay on Hands controls">
      <div className="flex items-center gap-2">
        <Input
          type="number"
          min={1}
          max={pool}
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
          aria-label="Lay on Hands points to spend"
          className="h-11 w-24"
        />
        <Button
          size="sm"
          className="min-h-11"
          disabled={busy || !validAmount || atFullHealth}
          aria-describedby={atFullHealth ? fullHealthHintId : undefined}
          onClick={() => run({ amount: parsed })}
        >
          Heal self
        </Button>
      </div>
      {atFullHealth && (
        <p id={fullHealthHintId} className="text-xs text-muted-foreground">
          You are already at full health.
        </p>
      )}
      <Button
        size="sm"
        variant="outline"
        className="min-h-11"
        disabled={busy || pool < 5}
        onClick={() => run({ cure: 'poison' })}
      >
        Cure poison (5)
      </Button>
      <p className="text-xs text-muted-foreground">
        For a disease, type &quot;I use Lay on Hands to cure the disease&quot; in the chat.
      </p>
    </div>
  );
};
