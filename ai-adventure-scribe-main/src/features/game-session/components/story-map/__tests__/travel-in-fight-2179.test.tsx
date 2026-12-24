/** #2179: the map does not send a travel turn while a fight is on. */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { TravelButton } from '../PlaceCard';

import type { StoryMapPlaceView } from '../useStoryMap';

const combat = vi.hoisted(() => ({ isInCombat: false }));
vi.mock('@/contexts/CombatContext', () => ({ useOptionalCombat: () => ({ state: combat }) }));

const place = { key: 'barrow-gate', name: 'Barrow Gate' } as StoryMapPlaceView;

describe('Travel here and a fight (#2179)', () => {
  it('is off during a fight and says why', async () => {
    combat.isInCombat = true;
    const onTravel = vi.fn();
    render(<TravelButton place={place} onTravel={onTravel} />);
    const button = screen.getByRole('button', { name: 'No travel during a fight: Barrow Gate' });

    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('No travel in a fight');
    await userEvent.click(button);
    expect(onTravel).not.toHaveBeenCalled();
  });

  it('travels outside a fight', async () => {
    combat.isInCombat = false;
    const onTravel = vi.fn();
    render(<TravelButton place={place} onTravel={onTravel} />);
    await userEvent.click(screen.getByRole('button', { name: 'Travel here: Barrow Gate' }));

    expect(onTravel).toHaveBeenCalledWith(place);
  });
});
