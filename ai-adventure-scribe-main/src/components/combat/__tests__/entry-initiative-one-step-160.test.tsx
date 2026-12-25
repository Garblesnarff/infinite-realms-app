/**
 * #160: the card that asks for the fight also throws the initiative die.
 *
 * Real here: the card, its host, the roll prompt, both bridges and the entry delivery. Stand-ins:
 * the dice animation (a button that lands it) and the server calls.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CombatEntryConfirmation } from '../CombatEntryConfirmation';

import { useCombatEntryConfirmationHost } from '@/hooks/combat/use-combat-entry-confirmation-host';
import {
  hasPendingCombatEntryConfirmation,
  settlePendingCombatEntryConfirmation,
} from '@/services/combat/combat-entry-confirmation-bridge';
import {
  startCombatEntryDelivery,
  type CombatEntryDeliveryResult,
  type DeliverableCombatEntry,
} from '@/services/combat/combat-entry-delivery';
import {
  PLAYER_INITIATIVE_ROLL_TIMEOUT_MS,
  releasePlayerRollHost,
  setPlayerRollHost,
  hasPendingPlayerRoll,
  settlePendingPlayerRoll,
} from '@/services/combat/player-roll-bridge';
import { userDataApi } from '@/services/user-data-api';

vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({ state: { character: null }, dispatch: vi.fn() }),
  useOptionalCharacter: () => undefined,
}));
vi.mock('@/features/game-session/components', () => ({
  DiceRollEmbed: ({ onRoll }: { onRoll: (result: unknown) => void }) => (
    <button type="button" onClick={() => onRoll({ total: 16, naturalRoll: 14 })}>
      land the die
    </button>
  ),
}));
vi.mock('@/services/user-data-api', () => ({
  userDataApi: {
    getActiveCombat: vi.fn(),
    enterCombat: vi.fn(),
    declinePendingCombatEntry: vi.fn(),
  },
}));

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200 });
/** The second dialog of the old flow opens here. */
const secondDialog = vi.fn(() => ({ rollId: 'dialog', dismiss: vi.fn() }));

function Table(): JSX.Element {
  return <CombatEntryConfirmation confirmation={useCombatEntryConfirmationHost('session-1')} />;
}

const deliver = (name = 'Owlbear'): Promise<CombatEntryDeliveryResult> =>
  startCombatEntryDelivery({
    sessionId: 'session-1',
    pending: { combatants: [{ name, count: 1 }] } as unknown as DeliverableCombatEntry,
    player: { name: 'Vance', initiativeModifier: 2 } as never,
    confirm: undefined,
  });
const press = (name: string): void => {
  fireEvent.click(screen.getByRole('button', { name }));
};
const enteredWith = (): unknown => vi.mocked(userDataApi.enterCombat).mock.calls[0]?.[1];

describe('one step into a fight (#160)', () => {
  let opponent = 0;
  // Another creature each time: a finished delivery is remembered for its creature.
  const next = (): string => `Owlbear ${(opponent += 1)}`;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(userDataApi.getActiveCombat).mockImplementation(async () => json({ combat: null }));
    vi.mocked(userDataApi.enterCombat).mockImplementation(async () =>
      json({ encounter: { id: 'encounter-1' } }),
    );
    vi.mocked(userDataApi.declinePendingCombatEntry).mockImplementation(async () => json({}));
    setPlayerRollHost({ present: secondDialog });
  });
  afterEach(() => {
    vi.useRealTimers();
    settlePendingCombatEntryConfirmation(false);
    settlePendingPlayerRoll({ d20: null });
    setPlayerRollHost(null);
    cleanup();
  });

  it('seats the fight with the die thrown on the card, and opens no second dialog', async () => {
    render(<Table />);
    const delivered = deliver(next());
    await screen.findByRole('button', { name: 'Roll initiative' });

    press('Roll initiative');
    expect(hasPendingCombatEntryConfirmation()).toBe(false);
    expect(screen.getByRole('button', { name: 'Do something else' })).toBeDisabled();
    expect(userDataApi.enterCombat).not.toHaveBeenCalled();
    press('land the die');

    await expect(delivered).resolves.toMatchObject({ kind: 'seated' });
    // The natural face: the engine adds the bonus.
    expect(enteredWith()).toMatchObject({ playerInitiativeRoll: 14 });
    expect(secondDialog).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('takes the number of a real die', async () => {
    render(<Table />);
    const delivered = deliver(next());
    fireEvent.click(await screen.findByRole('button', { name: /Enter my own roll/ }));
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: /submit/i }));

    await expect(delivered).resolves.toMatchObject({ kind: 'seated' });
    expect(enteredWith()).toMatchObject({ playerInitiativeRoll: 9 });
    expect(secondDialog).not.toHaveBeenCalled();
  });

  it.each([/Back to Roll/, 'number box'])(
    'goes back to the roll, and does not decline, on Escape at %s',
    async (at) => {
      render(<Table />);
      void deliver(next());
      fireEvent.click(await screen.findByRole('button', { name: /Enter my own roll/ }));
      const focused =
        typeof at === 'string'
          ? screen.getByRole('spinbutton')
          : screen.getByRole('button', { name: at });
      fireEvent.keyDown(focused, { key: 'Escape' });

      expect(screen.getByRole('button', { name: 'Roll initiative' })).toBeInTheDocument();
      expect(hasPendingCombatEntryConfirmation()).toBe(true);
      expect(userDataApi.declinePendingCombatEntry).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['one press of Escape', 0],
    ['a held Escape', 5],
  ])('opens the number box with the focus in it, and %s only goes back', async (_name, repeats) => {
    const user = userEvent.setup();
    render(<Table />);
    void deliver(next());
    await user.click(await screen.findByRole('button', { name: /Enter my own roll/ }));
    expect(screen.getByRole('spinbutton')).toHaveFocus();

    // Each event goes to the element with the focus, as in a browser. user-event does not mark the
    // repeats of a held key.
    for (let press = 0; press <= repeats; press += 1) {
      fireEvent.keyDown(document.activeElement!, { key: 'Escape', repeat: press > 0 });
    }

    expect(screen.queryByRole('spinbutton')).toBeNull();
    expect(screen.getByRole('button', { name: 'Roll initiative' })).toBeInTheDocument();
    expect(hasPendingCombatEntryConfirmation()).toBe(true);
    expect(userDataApi.declinePendingCombatEntry).not.toHaveBeenCalled();

    // A new press is the card's no again.
    await user.keyboard('{Escape}');
    expect(hasPendingCombatEntryConfirmation()).toBe(false);
  });

  it('offers a die in the air to no other dice host ("Show target numbers" makes a new one)', async () => {
    const before = { present: secondDialog };
    setPlayerRollHost(before);
    render(<Table />);
    const delivered = deliver(next());
    await screen.findByRole('button', { name: 'Roll initiative' });
    press('Roll initiative');
    await waitFor(() => expect(hasPendingPlayerRoll()).toBe(true));

    // What usePlayerRollHost does when the setting changes.
    act(() => {
      releasePlayerRollHost(before);
      setPlayerRollHost({ present: secondDialog });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(secondDialog).not.toHaveBeenCalled();
    press('land the die');

    await expect(delivered).resolves.toMatchObject({ kind: 'seated' });
    expect(enteredWith()).toMatchObject({ playerInitiativeRoll: 14 });
    // No prompt is left to hide the next one.
    expect(hasPendingPlayerRoll()).toBe(false);
  });

  it('opens no second prompt when the list mounts again with the die in the air', async () => {
    const before = { present: secondDialog };
    setPlayerRollHost(before);
    const view = render(<Table key="first" />);
    const delivered = deliver(next());
    await screen.findByRole('button', { name: 'Roll initiative' });
    press('Roll initiative');
    await waitFor(() => expect(hasPendingPlayerRoll()).toBe(true));
    act(() => {
      releasePlayerRollHost(before);
      view.rerender(<Table key="second" />);
      setPlayerRollHost({ present: secondDialog });
    });

    await expect(delivered).resolves.toMatchObject({ kind: 'seated' });
    expect(enteredWith()).not.toHaveProperty('playerInitiativeRoll');
    expect(secondDialog).not.toHaveBeenCalled();
    expect(hasPendingPlayerRoll()).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('gives a second card with the same words its own prompt', async () => {
    render(<Table />);
    const { requestCombatEntryConfirmation } =
      await import('@/services/combat/combat-entry-confirmation-bridge');
    const ask = (): void => {
      act(() => {
        void requestCombatEntryConfirmation({
          actorLabel: 'Vance',
          combatantLabels: ['Wolf'],
          initiativeRoll: null,
          initiativeModifier: 2,
        });
      });
    };
    ask();
    press('Roll initiative');
    ask();

    expect(screen.queryByRole('button', { name: 'land the die' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Roll initiative' })).toBeEnabled();
  });

  it('rolls nothing and seats nothing on "Do something else"', async () => {
    render(<Table />);
    const delivered = deliver(next());
    await screen.findByRole('button', { name: 'Roll initiative' });
    press('Do something else');

    await expect(delivered).resolves.toEqual({ kind: 'declined' });
    expect(userDataApi.enterCombat).not.toHaveBeenCalled();
    expect(secondDialog).not.toHaveBeenCalled();
  });

  it('keeps the yes when the player types or presses Escape while the die is in the air', async () => {
    render(<Table />);
    const delivered = deliver(next());
    await screen.findByRole('button', { name: 'Roll initiative' });
    press('Roll initiative');
    fireEvent.keyDown(document, { key: 'Escape' });
    // What a typed message does to an open card.
    act(() => {
      expect(settlePendingCombatEntryConfirmation(false)).toBe(false);
    });
    press('land the die');

    await expect(delivered).resolves.toMatchObject({ kind: 'seated' });
    expect(enteredWith()).toMatchObject({ playerInitiativeRoll: 14 });
  });

  it('lets the engine roll when the screen goes away with the die in the air', async () => {
    const view = render(<Table />);
    const delivered = deliver(next());
    await screen.findByRole('button', { name: 'Roll initiative' });
    press('Roll initiative');
    view.unmount();

    await expect(delivered).resolves.toMatchObject({ kind: 'seated' });
    expect(enteredWith()).not.toHaveProperty('playerInitiativeRoll');
  });

  it('lets the engine roll, and closes the card, when the die never lands', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<Table />);
    const delivered = deliver(next());
    await screen.findByRole('button', { name: 'Roll initiative' });
    press('Roll initiative');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PLAYER_INITIATIVE_ROLL_TIMEOUT_MS + 100);
    });

    await expect(delivered).resolves.toMatchObject({ kind: 'seated' });
    expect(enteredWith()).not.toHaveProperty('playerInitiativeRoll');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not use the die of a card that led to no fight for the next one', async () => {
    render(<Table />);
    const { requestCombatEntryConfirmation } =
      await import('@/services/combat/combat-entry-confirmation-bridge');
    let held: Promise<unknown> | undefined;
    act(() => {
      held = requestCombatEntryConfirmation({
        actorLabel: 'Vance',
        combatantLabels: ['Wolf'],
        initiativeRoll: null,
        initiativeModifier: 2,
      });
    });
    press('Roll initiative');
    press('land the die');
    await expect(held).resolves.toBe('confirmed');
    // Another tab has seated it, so this tab never asks for the die.
    vi.mocked(userDataApi.getActiveCombat).mockImplementationOnce(async () =>
      json({ combat: { encounter: { id: 'other' } } }),
    );
    await expect(deliver(next())).resolves.toMatchObject({ kind: 'already-seated' });

    const delivered = deliver(next());
    await screen.findByRole('button', { name: 'Roll initiative' });
    // A typed answer confirms with no die, so the engine's own prompt must open.
    act(() => {
      settlePendingCombatEntryConfirmation(true);
    });
    await waitFor(() => expect(secondDialog).toHaveBeenCalledTimes(1));
    settlePendingPlayerRoll({ d20: 3 });
    await expect(delivered).resolves.toMatchObject({ kind: 'seated' });
    expect(enteredWith()).toMatchObject({ playerInitiativeRoll: 3 });
  });
});
