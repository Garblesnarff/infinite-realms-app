import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DYING_SCHOLAR_ENCOUNTER,
  DYING_SCHOLAR_PARTICIPANT,
} from '../../../../../../../shared/test-fixtures/dying-participant-wire';
import { DEATH_SAVE_TURN_TEXT, DyingComposerSlot } from '../DyingComposerSlot';

import { mapAuthoritativeCombat } from '@/contexts/combat/authoritative-combat-state';
import { useOptionalCombat } from '@/contexts/CombatContext';
import {
  markDeathSavePromptDismissed,
  setPlayerRollHost,
  settlePendingPlayerRoll,
} from '@/services/combat/player-roll-bridge';

vi.mock('@/contexts/CombatContext', () => ({ useOptionalCombat: vi.fn() }));

const SPIDER_ID = '99999999-1111-4222-8333-444444444444';
const spiderWire = {
  ...DYING_SCHOLAR_PARTICIPANT,
  id: SPIDER_ID,
  characterId: null,
  name: 'Vitruvian Spider',
  participantType: 'monster',
  turnOrder: 1,
  maxHp: 40,
  status: {
    ...DYING_SCHOLAR_PARTICIPANT.status,
    participantId: SPIDER_ID,
    currentHp: 40,
    maxHp: 40,
    isConscious: true,
    deathSavesFailures: 0,
  },
  vitalState: 'standing',
};

/** Each test is a fight of its own: the client remembers the saves of a fight. */
let fight = 0;

/** The board as the client holds it, mapped by the real hydration from the server's wire shape. */
const board = (options: {
  holder?: 'scholar' | 'spider';
  round?: number;
  scholar?: Record<string, unknown>;
  phase?: 'active' | 'completed';
}) =>
  mapAuthoritativeCombat({
    encounter: {
      ...DYING_SCHOLAR_ENCOUNTER,
      id: `fight-${fight}`,
      status: options.phase ?? 'active',
      currentRound: options.round ?? 3,
      currentTurnOrder: (options.holder ?? 'scholar') === 'scholar' ? 0 : 1,
    },
    participants: [options.scholar ?? DYING_SCHOLAR_PARTICIPANT, spiderWire],
  } as never);

const useCombatNow = (encounter: ReturnType<typeof board> | null) =>
  vi.mocked(useOptionalCombat).mockReturnValue({
    state: { isInCombat: encounter !== null, activeEncounter: encounter },
  } as never);

const renderSlot = (props: Partial<React.ComponentProps<typeof DyingComposerSlot>> = {}) => {
  const onSendMessage = vi.fn().mockResolvedValue(undefined);
  const view = render(
    <DyingComposerSlot
      onSendMessage={onSendMessage}
      isProcessing={false}
      promptOpen={false}
      {...props}
    >
      <textarea data-testid="composer" />
    </DyingComposerSlot>,
  );
  return { onSendMessage, ...view };
};

describe('DyingComposerSlot (#2518)', () => {
  beforeEach(() => {
    fight += 1;
    vi.clearAllMocks();
    settlePendingPlayerRoll({ d20: null });
    setPlayerRollHost(null);
    // The engine has not answered the save yet; what follows it is not this file's subject.
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {})),
    );
  });

  it('replaces the composer with the dying panel: there is nothing to type into', () => {
    useCombatNow(board({ holder: 'spider' }));
    renderSlot();

    expect(screen.queryByTestId('composer')).toBeNull();
    expect(screen.getByTestId('dying-panel')).toBeTruthy();
    expect(screen.getByRole('img', { name: '0 of 3 successes, 2 of 3 failures' })).toBeTruthy();
  });

  it('shows the tally the engine printed on the save card, not a snapshot that has not caught up (#906)', () => {
    // The snapshot still reads the turn before the save: 0 successes, 2 failures. The card the
    // engine just printed says 1 success, 2 failures. The tray must agree with the card.
    vi.mocked(useOptionalCombat).mockReturnValue({
      state: {
        isInCombat: true,
        activeEncounter: board({ holder: 'scholar' }),
        deathSaveTallies: { [DYING_SCHOLAR_PARTICIPANT.id]: { successes: 1, failures: 2 } },
      },
    } as never);
    renderSlot();

    expect(screen.getByRole('img', { name: '1 of 3 successes, 2 of 3 failures' })).toBeTruthy();
    expect(screen.queryByRole('img', { name: '0 of 3 successes, 2 of 3 failures' })).toBeNull();
  });

  it('three successes printed on the card are three on the tray (#906)', () => {
    vi.mocked(useOptionalCombat).mockReturnValue({
      state: {
        isInCombat: true,
        activeEncounter: board({ holder: 'spider' }),
        deathSaveTallies: { [DYING_SCHOLAR_PARTICIPANT.id]: { successes: 3, failures: 0 } },
      },
    } as never);
    renderSlot();

    expect(screen.getByRole('img', { name: '3 of 3 successes, 0 of 3 failures' })).toBeTruthy();
  });

  it('three failures printed on the card are three on the tray (#906)', () => {
    vi.mocked(useOptionalCombat).mockReturnValue({
      state: {
        isInCombat: true,
        activeEncounter: board({ holder: 'spider' }),
        deathSaveTallies: { [DYING_SCHOLAR_PARTICIPANT.id]: { successes: 0, failures: 3 } },
      },
    } as never);
    renderSlot();

    expect(screen.getByRole('img', { name: '0 of 3 successes, 3 of 3 failures' })).toBeTruthy();
  });

  it('recording a printed tally does not re-send the death save before the turn moves (#906)', () => {
    // Snapshot: the player's turn, 0 successes and 2 failures. The auto-send fires once for it.
    useCombatNow(board({ holder: 'scholar' }));
    const { onSendMessage, rerender } = renderSlot();
    expect(onSendMessage).toHaveBeenCalledTimes(1);

    // The save's card records its tally. The snapshot has not moved yet: the turn is still the
    // player's. A changed key here would send a second death save.
    vi.mocked(useOptionalCombat).mockReturnValue({
      state: {
        isInCombat: true,
        activeEncounter: board({ holder: 'scholar' }),
        deathSaveTallies: { [DYING_SCHOLAR_PARTICIPANT.id]: { successes: 1, failures: 2 } },
      },
    } as never);
    rerender(
      <DyingComposerSlot onSendMessage={onSendMessage} isProcessing={false} promptOpen={false}>
        <textarea data-testid="composer" />
      </DyingComposerSlot>,
    );

    expect(onSendMessage).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('img', { name: '1 of 3 successes, 2 of 3 failures' })).toBeTruthy();
  });

  it('starts the dying turn on its own when the order reaches the player at 0 HP, once', () => {
    useCombatNow(board({ holder: 'scholar' }));
    const { onSendMessage, rerender } = renderSlot();

    expect(onSendMessage).toHaveBeenCalledTimes(1);
    expect(onSendMessage).toHaveBeenCalledWith(DEATH_SAVE_TURN_TEXT, {
      intent: 'death_save_turn',
      actionId: expect.any(String),
    });
    // A re-render of the same turn (a roll tray opening, a refresh) never sends it again.
    rerender(
      <DyingComposerSlot onSendMessage={onSendMessage} isProcessing={false} promptOpen>
        <textarea data-testid="composer" />
      </DyingComposerSlot>,
    );
    expect(onSendMessage).toHaveBeenCalledTimes(1);
  });

  it('waits for the turn in flight to finish before sending the next one', () => {
    useCombatNow(board({ holder: 'scholar' }));
    const { onSendMessage, rerender } = renderSlot({ isProcessing: true });
    expect(onSendMessage).not.toHaveBeenCalled();

    rerender(
      <DyingComposerSlot onSendMessage={onSendMessage} isProcessing={false} promptOpen={false}>
        <textarea data-testid="composer" />
      </DyingComposerSlot>,
    );
    expect(onSendMessage).toHaveBeenCalledTimes(1);
  });

  it('never sends on another participant’s turn while the player is dying', () => {
    // The death save belongs to the player's own turn. Sending on the spider's turn
    // dispatched a spurious out-of-turn save every round.
    useCombatNow(board({ holder: 'spider' }));
    const { onSendMessage, rerender } = renderSlot();
    expect(onSendMessage).not.toHaveBeenCalled();
    // A re-render on the same foreign turn still sends nothing.
    rerender(
      <DyingComposerSlot onSendMessage={onSendMessage} isProcessing={false} promptOpen={false}>
        <textarea data-testid="composer" />
      </DyingComposerSlot>,
    );
    expect(onSendMessage).not.toHaveBeenCalled();
  });

  it('sends again for the next round: a new round is a new save', () => {
    useCombatNow(board({ holder: 'scholar', round: 3 }));
    const { onSendMessage, rerender } = renderSlot();
    expect(onSendMessage).toHaveBeenCalledTimes(1);

    useCombatNow(board({ holder: 'scholar', round: 4 }));
    rerender(
      <DyingComposerSlot onSendMessage={onSendMessage} isProcessing={false} promptOpen={false}>
        <textarea data-testid="composer" />
      </DyingComposerSlot>,
    );
    expect(onSendMessage).toHaveBeenCalledTimes(2);
  });

  it('the panel’s Roll button is hidden while the auto-send is in flight: no duplicate turn', async () => {
    useCombatNow(board({ holder: 'scholar' }));
    // The send takes a moment; during that window the old button dispatched a duplicate
    // turn the server refused (#261 CB-025).
    let resolveSend!: () => void;
    const slowSend = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSend = resolve;
        }),
    );
    renderSlot({ onSendMessage: slowSend });
    expect(slowSend).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('dying-panel-roll')).toBeNull();
    await act(async () => {
      resolveSend();
    });
    expect(slowSend).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('dying-panel-roll')).toBeNull();
  });

  it('the panel’s Roll button is the retry when the auto-send failed', async () => {
    useCombatNow(board({ holder: 'scholar' }));
    const failingSend = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(undefined);
    renderSlot({ onSendMessage: failingSend });
    expect(failingSend).toHaveBeenCalledTimes(1);

    // The failed send brings the button back as the retry path.
    await screen.findByTestId('dying-panel-roll');
    await act(async () => {
      fireEvent.click(screen.getByTestId('dying-panel-roll'));
    });
    expect(failingSend).toHaveBeenCalledTimes(2);
    // The retry succeeded: the button is gone again, not a second roller.
    expect(screen.queryByTestId('dying-panel-roll')).toBeNull();
  });

  it('after the death-save prompt is dismissed the Roll button stays so the player can roll when ready', async () => {
    // The panel opened the prompt itself (#2178), and the bridge holds it with its 45 s timer
    // running; the player dismissed the popup (RG-019: dismiss alone never rolls).
    const present = vi.fn(() => ({ rollId: 'death-roll-1', dismiss: vi.fn() }));
    setPlayerRollHost({ present });

    useCombatNow(board({ holder: 'scholar' }));
    const { onSendMessage, rerender } = renderSlot({ promptOpen: false });
    const redraw = (promptOpen: boolean) =>
      rerender(
        <DyingComposerSlot
          onSendMessage={onSendMessage}
          isProcessing={false}
          promptOpen={promptOpen}
        >
          <textarea data-testid="composer" />
        </DyingComposerSlot>,
      );
    redraw(true);
    markDeathSavePromptDismissed();
    redraw(false);

    // The auto-send still went out once for the turn; the button is not a second send.
    expect(onSendMessage).toHaveBeenCalledTimes(1);
    const rollButton = await screen.findByTestId('dying-panel-roll');
    expect(rollButton).toBeTruthy();
    expect(screen.getByTestId('dying-panel-countdown').textContent).toMatch(/Auto-roll in 4[45]s/);

    // Clicking it re-opens the waiting prompt; the turn is not sent again.
    await act(async () => {
      fireEvent.click(rollButton);
    });
    expect(present).toHaveBeenCalledTimes(2);
    expect(onSendMessage).toHaveBeenCalledTimes(1);

    settlePendingPlayerRoll({ d20: 10 });
  });

  it('a player on their feet keeps the composer and sends nothing', () => {
    useCombatNow(
      board({
        scholar: {
          ...DYING_SCHOLAR_PARTICIPANT,
          vitalState: 'standing',
          status: {
            ...DYING_SCHOLAR_PARTICIPANT.status,
            currentHp: 7,
            isConscious: true,
            deathSavesFailures: 0,
          },
        },
      }),
    );
    const { onSendMessage } = renderSlot();

    expect(screen.getByTestId('composer')).toBeTruthy();
    expect(screen.queryByTestId('dying-panel')).toBeNull();
    expect(onSendMessage).not.toHaveBeenCalled();
  });

  it('a stable player gets the stable panel and no save to roll', () => {
    useCombatNow(
      board({
        holder: 'spider',
        scholar: {
          ...DYING_SCHOLAR_PARTICIPANT,
          vitalState: 'stabilized',
          status: {
            ...DYING_SCHOLAR_PARTICIPANT.status,
            deathSavesSuccesses: 3,
            deathSavesFailures: 0,
          },
        },
      }),
    );
    const { onSendMessage } = renderSlot();

    expect(screen.getByTestId('dying-panel-title').textContent).toContain('is stable');
    expect(onSendMessage).not.toHaveBeenCalled();
  });

  it('once the fight has ended the composer is back (the woken hero is on their feet)', () => {
    useCombatNow(null);
    const { onSendMessage } = renderSlot();

    expect(screen.getByTestId('composer')).toBeTruthy();
    expect(onSendMessage).not.toHaveBeenCalled();
  });

  it('renders the composer when no combat provider is mounted', () => {
    vi.mocked(useOptionalCombat).mockReturnValue(undefined);
    renderSlot();

    expect(screen.getByTestId('composer')).toBeTruthy();
  });
});
