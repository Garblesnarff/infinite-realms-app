import { describe, expect, it } from 'bun:test';

import {
  deathSaveIntentWire,
  deathSaveIntentWireAutoRolled,
} from '../../../../../../shared/test-fixtures/death-save-intent';
import {
  fighterFeatureChipIntentBody,
  fighterFeaturePlayerIntentBody,
} from '../../../../../../shared/test-fixtures/fighter-feature-intent';
import { playerExitIntentBody } from '../../../../../../shared/test-fixtures/player-exit-intent';
import {
  typedAttackIntentWire,
  typedSpellIntentWire,
} from '../../../../../../shared/test-fixtures/typed-attack-intent';
import { combatIntentRequestValidator, describeIntentRejection } from '../intent-schema.js';

const cantrip = {
  type: 'spell' as const,
  actorId: 'caster-1',
  targetIds: ['target-1'],
  spellId: 'fire-bolt',
  spellName: 'Fire Bolt',
  expectedVersion: 4,
};

describe('playerInput length (#749)', () => {
  const endTurn = {
    source: 'player' as const,
    intent: { type: 'end_turn' as const, actorId: 'player-1' },
  };

  it('accepts 20000 characters', () => {
    expect(
      combatIntentRequestValidator.Check({ ...endTurn, playerInput: 'a'.repeat(20_000) }),
    ).toBe(true);
  });

  it('rejects 20001 characters', () => {
    expect(
      combatIntentRequestValidator.Check({ ...endTurn, playerInput: 'a'.repeat(20_001) }),
    ).toBe(false);
  });
});

describe('combat spell intent schema', () => {
  it.each([
    ['explicit null', { slotLevel: null }],
    ['absent', {}],
  ])('accepts a cantrip with slotLevel %s', (_label, fields) => {
    expect(
      combatIntentRequestValidator.Check({
        source: 'player',
        intent: { ...cantrip, ...fields },
      }),
    ).toBe(true);
  });

  it('accepts the optional player d20 on a spell intent', () => {
    expect(
      combatIntentRequestValidator.Check({
        source: 'player',
        intent: { ...cantrip, d20: 17 },
      }),
    ).toBe(true);
  });
});

describe("the popup's dropped die (#263 CB-028)", () => {
  const attack = {
    type: 'attack' as const,
    actorId: 'attacker-1',
    targetId: 'target-1',
    expectedVersion: 4,
  };

  it.each(['player', 'dm'] as const)(
    'accepts d20Rolls [kept, dropped] on an %s attack intent',
    (source) => {
      expect(
        combatIntentRequestValidator.Check({
          source,
          intent: { ...attack, d20: 8, d20Rolls: [8, 14] },
        }),
      ).toBe(true);
    },
  );

  it('accepts d20Rolls on a spell intent', () => {
    expect(
      combatIntentRequestValidator.Check({
        source: 'player',
        intent: { ...cantrip, d20: 8, d20Rolls: [8, 14] },
      }),
    ).toBe(true);
  });

  it.each([
    ['a single face', [8]],
    ['three faces', [8, 14, 3]],
    ['a face off the die', [8, 21]],
    ['a zero face', [0, 14]],
  ])('refuses d20Rolls with %s', (_label, d20Rolls) => {
    expect(
      combatIntentRequestValidator.Check({
        source: 'player',
        intent: { ...attack, d20: 8, d20Rolls },
      }),
    ).toBe(false);
  });
});

describe('combat death save intent schema (#2518)', () => {
  it('accepts the exact body the client sends, with the die the player rolled', () => {
    expect(combatIntentRequestValidator.Check(deathSaveIntentWire('player-1', 14, 'save-1'))).toBe(
      true,
    );
  });

  it('accepts the auto-rolled body: no die, the engine rolls it', () => {
    expect(
      combatIntentRequestValidator.Check(deathSaveIntentWireAutoRolled('player-1', 'save-1')),
    ).toBe(true);
  });

  it('needs no expectedVersion: the save is not an optimistic-concurrency action', () => {
    // `end_turn` has none either; a player-dialect save must not be refused for lacking one.
    expect(
      combatIntentRequestValidator.Check({
        source: 'player',
        intent: { type: 'death_save', actorId: 'player-1', d20: 3 },
      }),
    ).toBe(true);
  });

  it.each([0, 21, 40])('refuses a die that is not a d20 face (%s)', (d20) => {
    const body = deathSaveIntentWire('player-1', d20, 'save-1');
    expect(combatIntentRequestValidator.Check(body)).toBe(false);
    expect(describeIntentRejection(body).variant).toBe('death_save');
  });
});

/**
 * #2580: the player's own exits have to survive the route's own contract, in the exact body the
 * client sends. The union is the first thing a `flee` chip meets, and a schema that rejected the
 * player's way out of a fight would leave them where the issue found them: stuck, and told so.
 */
describe('the player exit intents (flee / yield)', () => {
  it.each(['flee', 'yield'] as const)('accepts the exact %s body the client posts', (type) => {
    expect(combatIntentRequestValidator.Check(playerExitIntentBody(type))).toBe(true);
  });

  it.each(['player', 'dm'] as const)(
    'accepts the playerInput the client adds for a typed exit, as %s (#749)',
    (source) => {
      const body = playerExitIntentBody('flee');
      expect(
        combatIntentRequestValidator.Check({
          ...body,
          source,
          ...(source === 'dm' ? { intent: { type: 'flee', actorId: body.intent.actorId } } : {}),
          playerInput: 'I disengage and run for the door',
        }),
      ).toBe(true);
    },
  );

  it.each(['flee', 'yield'] as const)(
    'refuses %s without expectedVersion, like every versioned player intent',
    (type) => {
      const { expectedVersion: _omitted, ...intent } = playerExitIntentBody(type).intent;
      expect(combatIntentRequestValidator.Check({ ...playerExitIntentBody(type), intent })).toBe(
        false,
      );
    },
  );

  it('accepts a DM-sourced flee without a version, as the DM dialect allows', () => {
    const body = playerExitIntentBody('flee');
    expect(
      combatIntentRequestValidator.Check({
        ...body,
        source: 'dm',
        intent: { type: 'flee', actorId: body.intent.actorId },
      }),
    ).toBe(true);
  });
});

/**
 * #975: the Fighter's short-rest features ride the same contract as every other
 * intent, in the exact bodies the producers post (see the fixture header: the
 * clicked option posts the DM dialect, versionless; the player dialect is the
 * executor's other call shape). Each spends a tracked use on the sheet, so the
 * player dialect versions them like dash; a schema that rejected either body
 * would strand the declaration at "not supported yet" again.
 */
describe('the class feature intents (second_wind / action_surge / divine_sense)', () => {
  it.each(['second_wind', 'action_surge', 'divine_sense', 'rage'] as const)(
    'accepts the exact %s body the clicked option posts',
    (type) => {
      expect(combatIntentRequestValidator.Check(fighterFeatureChipIntentBody(type))).toBe(true);
    },
  );

  it.each(['second_wind', 'action_surge', 'divine_sense', 'rage'] as const)(
    'accepts the player-dialect %s body with its version',
    (type) => {
      expect(combatIntentRequestValidator.Check(fighterFeaturePlayerIntentBody(type))).toBe(true);
    },
  );

  it.each(['second_wind', 'action_surge', 'divine_sense', 'rage'] as const)(
    'refuses a player-dialect %s without expectedVersion, like every versioned player intent',
    (type) => {
      const { expectedVersion: _omitted, ...intent } = fighterFeaturePlayerIntentBody(type).intent;
      expect(
        combatIntentRequestValidator.Check({ ...fighterFeaturePlayerIntentBody(type), intent }),
      ).toBe(false);
    },
  );
});

describe('the player typed attack and spell carry the action id (#2160)', () => {
  const attack = typedAttackIntentWire({
    actorId: 'player-1',
    targetId: 'enemy-1',
    weaponId: 'quarterstaff',
    d20: 15,
    actionId: '7f0d8a7e-3c5b-4d3e-9a53-0a1b2c3d4e5f',
  });
  const spell = typedSpellIntentWire({
    actorId: 'player-1',
    targetIds: ['enemy-1'],
    spellId: 'fire-bolt',
    spellName: 'Fire Bolt',
    d20: 15,
    actionId: '7f0d8a7e-3c5b-4d3e-9a53-0a1b2c3d4e5f',
  });

  it.each([
    ['attack', attack],
    ['spell', spell],
  ])('accepts the %s body the client sends', (_label, body) => {
    expect(combatIntentRequestValidator.Check({ ...body, dmStartedAt: 1_000 })).toBe(true);
  });
});
