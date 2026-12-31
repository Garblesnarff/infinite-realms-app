/**
 * #2354: a refused attack says why. The hook, the die request and the proposal client are real;
 * only `fetch` is stubbed, with the body that the intent route sends for a refusal
 * (`mapIntentError`: the error's message and its details).
 */
import { renderHook, act, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useCombatLegalActions, type LegalAction } from '../use-combat-legal-actions';

vi.mock('@/features/game-session/contexts/inspiration-armed-context', () => ({
  useInspirationArmed: () => ({ armed: false, arm: vi.fn(), disarm: vi.fn() }),
}));
vi.mock('@/contexts/CombatContext', () => ({
  useCombat: () => ({
    state: {
      isInCombat: true,
      activeEncounter: {
        id: 'enc-1',
        sessionId: 'session-1',
        currentTurnParticipantId: 'pc-1',
        currentRound: 1,
        participants: [
          { id: 'pc-1', name: 'The Exile', participantType: 'player' },
          { id: 'ape-1', name: 'Ape', participantType: 'monster' },
        ],
      },
    },
    refreshCombatState: vi.fn(),
  }),
}));

const CROSSBOW = {
  type: 'attack',
  label: 'Crossbow, Hand',
  weaponId: 'crossbow-hand',
  targetIds: ['ape-1'],
} as LegalAction;

const FIRE_BOLT = {
  type: 'spell',
  label: 'Cast Fire Bolt',
  spellId: 'fire-bolt',
  targetIds: ['ape-1'],
} as LegalAction;

const errorAfter = (status: number, answer: unknown): Promise<string | null> =>
  errorOf(CROSSBOW, async () => new Response(JSON.stringify(answer), { status }));

async function errorOf(
  action: LegalAction,
  answer: () => Promise<Response>,
): Promise<string | null> {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
    String(url).includes('/legal-actions')
      ? new Response(JSON.stringify({ actorId: 'pc-1', actions: [action] }))
      : answer(),
  );
  const hook = renderHook(() =>
    useCombatLegalActions({
      enabled: true,
      onSendMessage: vi.fn(async () => {}),
      onSendText: vi.fn(async () => {}),
      onFightEnded: vi.fn(),
    }),
  );
  await waitFor(() => expect(hook.result.current.actions).toHaveLength(1));
  vi.useFakeTimers();
  await act(async () => {
    const run = hook.result.current.runAction(action);
    // A request without an answer is sent again for some seconds.
    await vi.advanceTimersByTimeAsync(60_000);
    await run;
  });
  vi.useRealTimers();
  return hook.result.current.error;
}

describe('the attack button says why the attack was refused (#2354)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('names the bolts that are missing', async () => {
    expect(
      await errorAfter(422, {
        error:
          'Cannot use Crossbow, Hand: no bolts — add ammunition or choose another weapon. Which weapon do you use?',
        details: {
          reason: 'no_ammunition',
          ammunition: 'bolts',
          requestedWeaponId: 'crossbow-hand',
        },
      }),
    ).toBe('You have no bolts for that weapon. Choose another weapon. Nothing was spent.');
  });

  it('says that the target is behind full cover', async () => {
    expect(
      await errorAfter(200, {
        proposal: { movementOnly: false, legal: false, refusal: 'total_cover' },
      }),
    ).toBe('The target is behind full cover. Nothing was spent.');
  });

  // An attack can walk before it is lost, so its line does not say that nothing was spent.
  it.each([
    [CROSSBOW, 'The connection was lost. Check it, then try again.'],
    [FIRE_BOLT, 'The connection was lost. Check it, then try again. Nothing was spent.'],
  ])('says that the connection was lost (#2396, %#)', async (action, line) => {
    const noConnection = async () => {
      throw new TypeError('Failed to fetch');
    };
    expect(await errorOf(action, noConnection)).toBe(line);
  });

  it('keeps the general line for a reason that is not written for players', async () => {
    expect(
      await errorAfter(422, {
        error: 'Actor is not the current-turn participant',
        details: { currentParticipantId: 'ape-1' },
      }),
    ).toBe('The attack could not be made. Nothing was spent.');
  });
});
