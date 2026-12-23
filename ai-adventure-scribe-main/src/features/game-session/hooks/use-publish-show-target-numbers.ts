import { useEffect } from 'react';

import { useShowTargetNumbers } from './use-show-target-numbers';

import { setSessionShowTargetNumbers } from '@/services/combat/session-target-numbers-store';

/** Publishes this session's "Show target numbers" value to the code that words DM text (#157). */
export function usePublishShowTargetNumbers(sessionId: string | null | undefined): void {
  const { showTargetNumbers } = useShowTargetNumbers();
  useEffect(() => {
    if (sessionId) setSessionShowTargetNumbers(sessionId, showTargetNumbers);
  }, [sessionId, showTargetNumbers]);
}
