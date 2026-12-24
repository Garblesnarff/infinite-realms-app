import { beforeEach, describe, expect, it, mock } from 'bun:test';

const info = mock((_payload: Record<string, unknown>) => {});

mock.module('../../../lib/logger.js', () => ({
  logger: { info, warn: mock(() => {}), debug: mock(() => {}), error: mock(() => {}) },
}));

const { detectDeclaredAttack } = await import('../combat-intent-gate.js');

const roster = [{ name: 'Professor Emil Darkwater' }, { name: 'Valerius' }, { name: 'Guard' }];
const alone = [{ name: 'Professor Emil Darkwater' }];

describe('a figurative use of an attack verb is not an attack (#39)', () => {
  beforeEach(() => {
    info.mockClear();
  });

  it.each([
    ['i shoot the professor a dirty look', 'shoot'],
    ['I shoot Professor Darkwater a quick warning glance.', 'shoot'],
    ['I shoot the old professor a look over my shoulder', 'shoot'],
    ['I shoot a glance at the professor', 'shoot'],
    ['I throw a dirty look at the guard', 'throw'],
    ["i kick the professor's argument apart", 'kick'],
    ['I attack the professor’s theory', 'attack'],
    ["I kick Valerius' argument to pieces", 'kick'],
    ['i hit the professor with a question', 'hit'],
    ['I hit Valerius with a hard question about the journal.', 'hit'],
    ['I strike the professor as odd', 'strike'],
  ])('%s', (input, verb) => {
    expect(detectDeclaredAttack(input, roster)).toBeNull();
    // One line that says why, so false negatives can be counted from the logs.
    const lines = info.mock.calls
      .map(([line]) => line)
      .filter((line) => line.msg === 'COMBAT_INTENT_NO_DECLARATION');
    expect(lines).toEqual([{ msg: 'COMBAT_INTENT_NO_DECLARATION', reason: 'figurative', verb }]);
  });

  it('reads a pronoun the same way', () => {
    expect(detectDeclaredAttack('I hit him with a question', alone)).toBeNull();
    expect(detectDeclaredAttack('I shoot him a dirty look', alone)).toBeNull();
  });

  it('never read "i give the professor a piercing look" as an attack', () => {
    expect(detectDeclaredAttack('i give the professor a piercing look', roster)).toBeNull();
  });

  it('keeps the attack that comes with the look, and logs no refusal', () => {
    expect(
      detectDeclaredAttack('I shoot the professor a dirty look and punch Valerius', roster),
    ).toMatchObject({ verb: 'punch', actorName: 'Valerius' });
    expect(
      detectDeclaredAttack('I punch Valerius and shoot the professor a dirty look', roster),
    ).toMatchObject({ verb: 'punch', actorName: 'Valerius' });
    expect(info).not.toHaveBeenCalled();
  });
});

describe('a real attack is never lost to the figurative guard (#39)', () => {
  it.each([
    ['i shoot the professor', 'Professor Emil Darkwater'],
    ['i kick the professor', 'Professor Emil Darkwater'],
    ['i hit the professor with my staff', 'Professor Emil Darkwater'],
    ["i kick the professor's knee", 'Professor Emil Darkwater'],
    ["i shoot the professor's hand", 'Professor Emil Darkwater'],
    ["I slash Valerius' throat", 'Valerius'],
    ["I kick the professor's argumentative face", 'Professor Emil Darkwater'],
    ["I attack the professor's theory student", 'Professor Emil Darkwater'],
    ["I strike the professor's idea board with my mace", 'Professor Emil Darkwater'],
    ['I hit the guard with a bottle', 'Guard'],
    ['I hit the guard with a chair', 'Guard'],
    ['I hit the guard with a question mark sign', 'Guard'],
    ['I hit the guard with the truth serum bottle', 'Guard'],
    ['I stab the guard with a smile', 'Guard'],
    ['I hit the guard with a grin', 'Guard'],
    ['I attack the guard with an insult', 'Guard'],
    ['I shoot the guard with a nasty look', 'Guard'],
    ['I shoot the guard giving me a dirty look', 'Guard'],
    ['I shoot the guard a second time', 'Guard'],
    ['I shoot the guard in the eye with my longbow', 'Guard'],
    ['I strike the guard as he turns', 'Guard'],
    ['I strike the guard as a distraction', 'Guard'],
    ['I strike the guard as odd lights flash', 'Guard'],
    ['I throw a dagger at the guard', 'Guard'],
    ['I throw a looking glass at the guard', 'Guard'],
    ['I fire a warning shot at the guard', 'Guard'],
    ['I cast Fire Bolt at the guard', 'Guard'],
    ['I hurl Acid Splash at Valerius', 'Valerius'],
    ['I cast Magic Missile at the professor', 'Professor Emil Darkwater'],
  ])('%s', (input, actorName) => {
    expect(detectDeclaredAttack(input, roster)).toMatchObject({ actorName });
  });

  it('shoots the guard who gives the look, even when the look is for a roster name', () => {
    expect(
      detectDeclaredAttack('I shoot the guard giving Valerius a dirty look', [
        { name: 'Guard' },
        { name: 'Valerius' },
      ]),
    ).toMatchObject({ actorName: 'Guard' });
  });

  it.each(['i hit him with a chair', 'I shoot him', 'I stab him'])('%s', (input) => {
    expect(detectDeclaredAttack(input, alone)).toMatchObject({
      actorName: 'Professor Emil Darkwater',
    });
  });
});
