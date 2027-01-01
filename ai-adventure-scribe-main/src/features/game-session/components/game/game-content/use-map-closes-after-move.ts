import { useEffect, useRef } from 'react';

import type { TacticalMapState } from '../../tactical/TacticalMapProvider';

/**
 * #2402: the fight map covers the whole story on a phone. When the hero has arrived on another
 * square the map closes, so the next hit or miss is in view. It waits for the token to arrive.
 */
export function useMapClosesAfterMove(tactical: TacticalMapState | null, close: () => void): void {
  const map = tactical?.map;
  const hero = map?.entities.find((entity) => entity.type === 'pc');
  const square = map && hero ? `${map.id} ${hero.id} ${hero.x},${hero.y}` : null;
  const arrived = !tactical?.animation;
  const last = useRef(square);
  useEffect(() => {
    if (!arrived || last.current === square) return;
    // A new fight puts the hero somewhere: that is no move.
    const samePiece = last.current?.split(' ').slice(0, 2).join(' ');
    if (samePiece && square?.startsWith(`${samePiece} `)) close();
    last.current = square;
  }, [arrived, square, close]);
}
