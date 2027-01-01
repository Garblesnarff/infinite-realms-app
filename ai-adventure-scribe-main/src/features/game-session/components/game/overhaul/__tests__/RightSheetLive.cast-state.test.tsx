import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RightSheetLive } from '../RightSheetLive';

import {
  beginSheetCast,
  cancelSheetCast,
  finishSheetCast,
  resetSheetCastProgress,
} from '@/services/combat/sheet-cast-progress';

const rightSheetProps = vi.hoisted(() => ({
  latest: undefined as
    | undefined
    | { castingSpellId?: string; onCastSpell: (spell: unknown) => Promise<void> },
}));

vi.mock('../RightSheet', () => ({
  RightSheet: (props: {
    castingSpellId?: string;
    onCastSpell: (spell: unknown) => Promise<void>;
  }) => {
    rightSheetProps.latest = props;
    return null;
  },
}));
vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({ state: { character: { id: 'char-1' } }, dispatch: vi.fn() }),
}));
vi.mock('../useOverhaulViewModel', () => ({
  useOverhaulViewModel: () => ({
    character: {
      spells: {
        cantrips: [{ id: 'acid-splash', name: 'Acid Splash', level: 0, isPrepared: true }],
        known: [{ id: 'magic-missile', name: 'Magic Missile', level: 1, isPrepared: true }],
        prepared: [],
      },
    },
  }),
}));

describe('RightSheetLive cast state (#2418)', () => {
  afterEach(() => act(() => resetSheetCastProgress()));

  it('holds every Cast button while a cast from another mount of the sheet is in flight', () => {
    render(<RightSheetLive />);
    expect(rightSheetProps.latest?.castingSpellId).toBeUndefined();

    act(() => {
      beginSheetCast('Acid Splash');
    });
    expect(rightSheetProps.latest?.castingSpellId).toBe('acid-splash');

    act(() => finishSheetCast());
    expect(rightSheetProps.latest?.castingSpellId).toBeUndefined();
  });

  // #2291: the server takes the slot and heals before it asks the DM, so "Cast cancelled. No spell
  // slot was used." would be false.
  it.each([
    ['cure-wounds', 1, false],
    ['magic-missile', 1, true],
  ])('in the story, a cast of %s can be cancelled: %#', async (id, level, cancellable) => {
    let cancelled: boolean | undefined;
    const handler = vi.fn(async () => {
      cancelled = cancelSheetCast();
    });
    render(<RightSheetLive spellCastHandlerRef={{ current: handler }} />);
    await act(() => rightSheetProps.latest!.onCastSpell({ id, name: id, level }));
    expect(handler).toHaveBeenCalledTimes(1);
    expect(cancelled).toBe(cancellable);
  });
});
