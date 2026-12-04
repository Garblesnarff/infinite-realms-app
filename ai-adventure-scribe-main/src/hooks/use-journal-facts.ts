import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { userDataApi } from '@/services/user-data-api';

/**
 * The facts and items the DM memory holds for this playthrough (#318). The extraction job runs
 * after the turn, so a refetch also follows the journal-updated event and every mount of the
 * Journal tab.
 */
export function useJournalFacts(sessionId: string | null | undefined) {
  const queryClient = useQueryClient();
  useEffect(() => {
    const refresh = () =>
      void queryClient.invalidateQueries({ queryKey: ['journal-facts', sessionId] });
    window.addEventListener('campaign-journal-updated', refresh);
    return () => window.removeEventListener('campaign-journal-updated', refresh);
  }, [queryClient, sessionId]);
  return useQuery({
    queryKey: ['journal-facts', sessionId],
    queryFn: () => userDataApi.getJournalFacts(sessionId!),
    enabled: Boolean(sessionId),
  });
}
