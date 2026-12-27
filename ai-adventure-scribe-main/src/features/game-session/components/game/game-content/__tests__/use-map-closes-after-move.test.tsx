import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useMapClosesAfterMove } from '../use-map-closes-after-move';

import type { TacticalMapState } from '../../../tactical/TacticalMapProvider';

const state = (
  x: number,
  { walking = false, foe = 5, map = 'fight-1' } = {},
): TacticalMapState | null =>
  ({
    map: {
      id: map,
      entities: [
        { id: 'foe', type: 'monster', x: foe, y: 1 },
        { id: 'hero', type: 'pc', x, y: 1 },
      ],
    },
    animation: walking ? { entityId: 'hero', path: [], step: 0 } : null,
  }) as unknown as TacticalMapState;
const mount = (first: TacticalMapState | null) => {
  const close = vi.fn();
  const view = renderHook(({ tactical }) => useMapClosesAfterMove(tactical, close), {
    initialProps: { tactical: first },
  });
  return { close, show: (tactical: TacticalMapState | null) => view.rerender({ tactical }) };
};

describe('useMapClosesAfterMove (#2402)', () => {
  it('closes when the hero has arrived, not while the token walks', () => {
    const { close, show } = mount(state(1));
    show(state(3, { walking: true }));
    expect(close).not.toHaveBeenCalled();
    show(state(3));
    expect(close).toHaveBeenCalledTimes(1);
    show(state(3));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('stays open when a foe moves', () => {
    const { close, show } = mount(state(1));
    show(state(1, { foe: 2 }));
    expect(close).not.toHaveBeenCalled();
  });

  it('stays open when the map loads, and when a new fight places the hero', () => {
    const { close, show } = mount(null);
    show(state(1));
    show(state(7, { map: 'fight-2' }));
    show(null);
    expect(close).not.toHaveBeenCalled();
  });
});
