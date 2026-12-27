import { describe, expect, it, vi } from 'vitest';

import { barRefusalText, plainRefusal } from '../bar-refusal-text';
import { CombatIntentRefusedError } from '../combat-action-executor';
import { reportCombatIntentFailure } from '../combat-intent-failure';

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('@/hooks/use-toast', () => ({ toast }));
vi.mock('@/services/user-data-api', () => ({ userDataApi: { reportClientFailure: vi.fn() } }));

const refused = (message: string, status = 422, details = {}): Error =>
  new CombatIntentRefusedError(message, status, details);
const TRY_AGAIN = 'The game could not do that. Try again.';

describe('barRefusalText (#2396)', () => {
  // The messages are copied from the services that throw them.
  it.each([
    ['Action already used this turn', 'You have already used your action this turn.'],
    ['Bonus action already used this turn', 'You have already used your bonus action this turn.'],
    ['Actor is not the current-turn participant', 'It is not your turn now.'],
    ['Combat participant not found', 'That creature is not in the fight now.'],
    [
      'the 15-foot cone catches no creature from where it was aimed — move within 15 feet of a target and cast it again; no slot was spent',
      'The 15-foot cone catches no creature from where it was aimed. Move within 15 feet of a target and cast it again. No slot was spent.',
    ],
    [
      'Spell refused: Acid Splash: you cannot see Hollow Warden — move to where you can and cast it again',
      'Acid Splash: you cannot see Hollow Warden. Move to where you can and cast it again.',
    ],
    [
      'Second Wind has no uses remaining — it refreshes on a short rest',
      'Second Wind has no uses remaining. It refreshes on a short rest.',
    ],
    ['Attack refused: no_line_of_sight', 'You have no line of sight.'],
    ['Combat action rejected (422)', TRY_AGAIN],
  ])('%s', (message, words) => {
    expect(barRefusalText(refused(message))).toBe(words);
  });

  it.each([
    ['no connection', new TypeError('Failed to fetch'), /^The connection was lost\./],
    ['no answer in time', new DOMException('x', 'AbortError'), /took too long/],
    ['a server error', refused('Combat action failed', 500), /^The game could not do that\./],
    [
      'a bug of ours',
      new TypeError("Cannot read properties of undefined (reading 'id')"),
      /could not/,
    ],
    [
      'a body that the route cannot read',
      refused('Expected union value', 422, { reason: 'COMBAT_INTENT_SCHEMA_REJECTED' }),
      /could not/,
    ],
    ['a thrown string', 'boom', /could not/],
    [
      'a hero who is not on the board',
      refused("The caster 'f862e650' is not on the tactical map (on the map: goblin@7,5).", 422, {
        reason: 'caster_not_on_map',
      }),
      /^The board does not show you now\. Reload the page, then cast it again\.$/,
    ],
  ])('%s has words of its own', (_name, failure, words) => {
    expect(barRefusalText(failure)).toMatch(words);
  });

  it('takes odd messages: nothing, only marks, a name with a dash, very long', () => {
    expect(plainRefusal(undefined)).toBe(TRY_AGAIN);
    expect(plainRefusal('   ')).toBe(TRY_AGAIN);
    expect(plainRefusal('Glass-Hide Ape (Large) is out of reach (30 ft); stay near.')).toBe(
      'Glass-Hide Ape (Large) is out of reach (30 ft). Stay near.',
    );
    const long = 'a wall stands there — '.repeat(500);
    const started = performance.now();
    expect(plainRefusal(long)).toContain('A wall stands there. A wall stands there.');
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe('the notice of a refused press (#2396)', () => {
  it('gives the reason of the rules, not "try again"', () => {
    reportCombatIntentFailure('enc-1', refused('Lay on Hands has 0 of 15 points left, not 3'));
    expect(toast).toHaveBeenCalledWith({
      title: 'That did not work',
      description: 'Lay on Hands has 0 of 15 points left, not 3.',
      variant: 'destructive',
    });
  });
});
