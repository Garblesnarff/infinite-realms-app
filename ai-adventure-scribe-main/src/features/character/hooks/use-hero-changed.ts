import { QueryClientContext } from '@tanstack/react-query';
import { useCallback, useContext } from 'react';

/**
 * #2232: call it after the server changed the hero's level or a choice of it. Every open sheet reads
 * the hero again, and the Features tab, which caches its rows for 5 minutes, does too.
 */
export function useHeroChanged(characterId: string): () => void {
  const queryClient = useContext(QueryClientContext);
  return useCallback(() => {
    void queryClient?.invalidateQueries({ queryKey: ['class-features', characterId] });
    window.dispatchEvent(new CustomEvent('character-state-updated'));
  }, [queryClient, characterId]);
}
