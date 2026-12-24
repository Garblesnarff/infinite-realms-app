/** #2179: the map does not send a travel turn while a fight is on. Real combat provider. */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TravelButton } from '../PlaceCard';

import type { StoryMapPlaceView } from '../useStoryMap';

import { CharacterProvider } from '@/contexts/CharacterContext';
import { CombatProvider } from '@/contexts/CombatContext';
import * as restClient from '@/infrastructure/api/rest-client';

const place = { key: 'barrow-gate', name: 'Barrow Gate' } as StoryMapPlaceView;

/** GET /v1/combat/sessions/:id/active, as the server sends it for one live fight. */
const liveFight = {
  combat: {
    encounter: {
      id: 'enc-1',
      sessionId: 'session-1',
      status: 'active',
      currentRound: 1,
      currentTurnOrder: 0,
      startedAt: '2026-12-24T00:00:00.000Z',
      endedAt: null,
    },
    participants: [],
  },
};

function show(body: unknown) {
  vi.spyOn(restClient, 'fetchWithAuth').mockResolvedValue(new Response(JSON.stringify(body)));
  const onTravel = vi.fn();
  render(
    <CharacterProvider>
      <CombatProvider sessionId="session-1">
        <TravelButton place={place} onTravel={onTravel} />
      </CombatProvider>
    </CharacterProvider>,
  );
  return onTravel;
}

describe('Travel here and a fight (#2179)', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('is off during a fight and says why', async () => {
    const onTravel = show(liveFight);
    const button = await screen.findByRole('button', {
      name: 'No travel during a fight: Barrow Gate',
    });

    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('No travel in a fight');
    await userEvent.click(button);
    expect(onTravel).not.toHaveBeenCalled();
  });

  it('travels outside a fight', async () => {
    const onTravel = show({ combat: null });
    await waitFor(() => expect(restClient.fetchWithAuth).toHaveBeenCalled());
    await userEvent.click(screen.getByRole('button', { name: 'Travel here: Barrow Gate' }));

    expect(onTravel).toHaveBeenCalledWith(place);
  });
});
