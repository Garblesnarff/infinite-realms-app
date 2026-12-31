import { barRefusalText } from './bar-refusal-text';

import { toast } from '@/hooks/use-toast';
import { userDataApi } from '@/services/user-data-api';

export const reportCombatIntentFailure = (encounterId: string, error: unknown): void => {
  const detail = error instanceof Error ? error.message : String(error);
  userDataApi.reportClientFailure(
    'combat_intent_failed',
    undefined,
    `encounter=${encounterId}; ${detail}`,
  );
  // The engine said no for a reason of the rules, so "please try again" is not true (#2396).
  const { name, status } = (error ?? {}) as { name?: string; status?: number };
  if (name === 'CombatIntentRefusedError' && (status === 404 || status === 422)) {
    toast({
      title: 'That did not work',
      description: barRefusalText(error),
      variant: 'destructive',
    });
    return;
  }
  toast({
    title: 'Combat action failed',
    description: 'The server could not complete that action. Please try again.',
    variant: 'destructive',
  });
};
