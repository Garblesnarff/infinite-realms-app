/**
 * #2396: no press in a fight ends in silence. The bar leaves the page while the player rolls (see
 * GameMainContent, `!rollBlocksInput`), so a refusal that came after the die was written to a bar that
 * was gone. The bar, its hook, the die request and the intent client are real; only `fetch` is stubbed,
 * with the bodies that the intent route sends.
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CombatActionBarLive } from '../CombatActionBar';

import { mapAuthoritativeCombat } from '@/contexts/combat/authoritative-combat-state';
import { setPlayerRollHost, type PlayerRollOutcome } from '@/services/combat/player-roll-bridge';

const wire = (id: string, name: string, participantType: string, turnOrder: number) => ({
  id,
  name,
  participantType,
  turnOrder,
  characterId: participantType === 'player' ? 'char-1' : null,
  initiative: 20 - turnOrder,
  isActive: true,
  armorClass: 12,
  maxHp: 20,
  speed: 30,
  actionUsed: false,
  bonusActionUsed: false,
  status: { currentHp: 20, maxHp: 20, isConscious: true },
  vitalState: 'standing',
  conditions: [],
});
const combat = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock('@/contexts/CombatContext', () => ({
  useCombat: () => combat.value,
  useOptionalCombat: () => combat.value,
}));
vi.mock('../overhaul/useOverhaulViewModel', () => ({
  useOverhaulViewModel: () => ({
    character: {
      spells: {
        cantrips: [{ id: 'chill-touch', name: 'Chill Touch' }],
        known: [{ id: 'burning-hands', name: 'Burning Hands' }],
        prepared: [],
      },
      spellcasting: { ability: 'INT' },
      inventory: [],
      attacks: [],
    },
  }),
}));
vi.mock('../../tactical/TacticalMapProvider', () => ({ useTacticalMapContext: () => null }));

const FOE = ['goblin-1'];
const ACTIONS = [
  { type: 'attack', label: 'Attack with Longsword', weaponId: 'longsword', targetIds: FOE },
  { type: 'dash', label: 'Dash' },
  { type: 'dodge', label: 'Dodge' },
  {
    type: 'check',
    checkKind: 'grapple',
    targetId: 'goblin-1',
    label: 'Grapple Goblin',
    checkModifier: 3,
  },
  { type: 'spell', label: 'Cast Chill Touch', spellId: 'chill-touch', targetIds: FOE },
  {
    type: 'spell',
    label: 'Burning Hands',
    spellId: 'burning-hands',
    narrated: true,
    refusal: 'No foe is within 15 feet. Move closer first.',
  },
  { type: 'end_turn', label: 'End turn' },
];
const PROPOSAL = {
  movementOnly: false,
  legal: true,
  weaponName: 'Longsword',
  spellName: 'Chill Touch',
  kind: 'attack',
  attackBonus: 5,
  targetAc: 12,
};

let page: ReturnType<typeof render> | null = null;
let throwDie: ((outcome: PlayerRollOutcome) => void) | null = null;
const onSendMessage = vi.fn(async () => {});

/** The place of the bar on the game page: it goes while a roll is open. */
function BarSlot(): React.ReactElement {
  const [rolling, setRolling] = React.useState(false);
  React.useEffect(() => {
    setPlayerRollHost({
      present: (_spec, settle) => {
        setRolling(true);
        throwDie = (outcome) => {
          setRolling(false);
          settle(outcome);
        };
        return { rollId: 'roll-1', dismiss: () => setRolling(false) };
      },
    });
    return () => setPlayerRollHost(null);
  }, []);
  if (rolling) return <p>Your roll</p>;
  return (
    <CombatActionBarLive
      turnInFlight={false}
      onSendMessage={onSendMessage}
      onSendText={vi.fn()}
      onMove={vi.fn()}
    />
  );
}

/** Presses the bar; `answer` is what the server says to the commit. */
async function press(path: string[], answer: () => Response | Promise<Response>): Promise<void> {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (String(url).includes('/legal-actions'))
      return Response.json({ actorId: 'pc-1', actions: ACTIONS });
    if (String(url).endsWith('/status')) return Response.json({ encounter: { version: 1 } });
    if (!String(url).endsWith('/intent')) return Response.json({});
    return JSON.parse(String(init?.body)).phase === 'propose'
      ? Response.json({ accepted: true, proposal: PROPOSAL })
      : answer();
  });
  page = render(<BarSlot key="same" />);
  const user = userEvent.setup();
  for (const name of path) {
    const button = await screen.findByRole(path.indexOf(name) ? 'menuitem' : 'button', {
      name: new RegExp(`^${name}`),
    });
    await waitFor(() => expect(button).not.toBeDisabled());
    await user.click(button);
  }
}

async function rollTheDie(): Promise<void> {
  await screen.findByText('Your roll');
  expect(screen.queryByTestId('combat-action-bar')).toBeNull();
  await act(async () => throwDie!({ d20: 12, rollId: 'roll-1' }));
}

const refuse =
  (error: string, details = {}) =>
  () =>
    Response.json({ error, details }, { status: 422 });

describe('every refused press leaves words at the bar (#2396)', () => {
  beforeEach(() => {
    onSendMessage.mockClear();
    combat.value = {
      state: {
        isInCombat: true,
        activeEncounter: mapAuthoritativeCombat({
          encounter: {
            id: 'enc-1',
            sessionId: 'sess-1',
            status: 'active',
            currentRound: 1,
            currentTurnOrder: 0,
          },
          participants: [
            wire('pc-1', 'Mira', 'player', 0),
            wire('goblin-1', 'Goblin', 'monster', 1),
          ],
        } as never),
      },
      refreshCombatState: vi.fn(),
    };
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['Attack', ['Attack']],
    ['Grapple', ['More', 'Grapple Goblin']],
    ['a spell with an attack roll', ['Cast', 'Cast Chill Touch']],
  ])('%s, refused after the die', async (_name, path) => {
    await press(path, refuse('Action already used this turn'));
    await rollTheDie();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You have already used your action this turn.',
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'End turn' })).toBeEnabled());
  });

  it('the words go with the next press and do not come back after a roll', async () => {
    await press(['Dodge'], refuse('Action already used this turn'));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    const attack = screen.getByRole('button', { name: /^Attack/ });
    await waitFor(() => expect(attack).toBeEnabled());
    vi.mocked(globalThis.fetch).mockImplementation(async (url, init) =>
      String(url).includes('/legal-actions')
        ? Response.json({ actorId: 'pc-1', actions: ACTIONS })
        : String(init?.body ?? '').includes('"phase":"propose"')
          ? Response.json({ accepted: true, proposal: PROPOSAL })
          : Response.json({ accepted: true, result: {} }),
    );
    await userEvent.setup().click(attack);
    await rollTheDie();
    await screen.findByTestId('combat-action-bar');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('the words of one turn stay while the foe acts and do not stand in the next turn', async () => {
    await press(['Dodge'], refuse('Action already used this turn'));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    const turnOf = async (round: number, participantId: string): Promise<void> => {
      const value = combat.value as { state: { activeEncounter: object } };
      const { state } = value;
      combat.value = {
        ...value,
        state: {
          ...state,
          activeEncounter: {
            ...state.activeEncounter,
            currentRound: round,
            currentTurnParticipantId: participantId,
          },
        },
      };
      page!.rerender(<BarSlot key="same" />);
      await act(async () => {});
    };
    await turnOf(1, 'goblin-1');
    await turnOf(2, 'pc-1');
    await screen.findByRole('button', { name: /^Attack/ });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['Dodge', false],
    ['Attack', true],
  ])(
    '%s in a fight that something else ended says so in the story, for the bar goes with the fight',
    async (name, isRolled) => {
      await press([name], () =>
        Response.json({
          accepted: true,
          result: { encounterAlreadyConcluded: true, encounterId: 'enc-1', status: 'completed' },
          engineRows: [],
        }),
      );
      if (isRolled) await rollTheDie();
      await waitFor(() => expect(onSendMessage).toHaveBeenCalledTimes(1));
      expect(onSendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          text: 'The fight is already over.',
          sender: 'system',
          persist: true,
        }),
      );
    },
  );

  it('a spell that reaches no foe is grey in the Cast menu, with the reason', async () => {
    await press(['Cast'], refuse('not asked'));
    const row = await screen.findByRole('menuitem', { name: /^Burning Hands/ });
    expect(row).toHaveAttribute('aria-disabled', 'true');
    expect(row).toHaveTextContent('No foe is within 15 feet. Move closer first.');
  });
});
