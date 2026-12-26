import { beforeEach, describe, expect, it, mock } from 'bun:test';

import { noSpellEffects, noSpellEffectStore } from '../../__tests__/fixtures/no-spell-effects.js';

import type { TacticalMap } from '../../../tactical/types.js';

/**
 * #313 / GP-061: the sheet check must run before the combat-spell assessment, and before
 * the propose step that precedes area placement ("Confirm spell area").
 *
 * A L1 Wizard who does not know Fireball is refused as "not on your sheet"
 * (`spell_not_known`), not as "has no rule in a fight yet". A known spell outside
 * PLAYER_COMBAT_SPELL_ID_SET still gets the "has no rule in a fight yet" refusal.
 *
 * Through the real `proposeSpellAttack` (which calls the real `prepareSpellCast` first):
 * only the DB-facing leaves are stubbed. The two refusal cases are sufficient to prove
 * GP-061; a success-path test would exercise the full engine (slot claims, etc.). `resolveCatalogSpell` and
 * `assessPlayerCombatSpell` are the real producers, so the refusal reasons are the real
 * ones.
 */
mock.module('../spell-effect-store.js', noSpellEffectStore);
mock.module('../spell-effects.js', noSpellEffects);
// The Hide and Rage marks live in the session row, which this harness does not model: nothing is hidden
// or raging. The stub keeps every export the engine imports, so the module graph still links.
mock.module('../spell-turn-store.js', () => ({
  SPELL_TURN_KEY: 'spellsThisTurn',
  readSpellsThisTurn: async () => ({ bonusAction: false, action: false }),
  markSpellThisTurn: async () => {},
}));
mock.module('../next-attack-store.js', () => ({
  NEXT_ATTACK_KEY: 'nextAttackMarks',
  readNextAttackMarks: async () => ({ advantage: null, disadvantage: null }),
  markNextAttack: async () => {},
  clearNextAttackMarks: async () => {},
}));
mock.module('../combat-turn-flags.js', () => ({
  markHiddenAttacker: async () => {},
  isHiddenAttacker: async () => false,
  clearHiddenAttacker: async () => {},
  claimSneakAttack: async () => false,
  clearSneakAttackSpent: async () => {},
  clearReckless: async () => {},
  isReckless: async () => false,
  isRecklessOnCurrentTurn: async () => false,
  hasAttackedThisTurn: async () => false,
  markTurnAttack: async () => {},
  claimRage: async () => null,
  isRaging: async () => false,
  hasActiveRage: async () => false,
  clearRage: async () => {},
  markRageActive: async () => {},
  endRageIfIdle: async () => {},
  clearFightFlags: async () => {},
  combatTurnFlagsPreservingState: (incoming: unknown) => incoming,
  classLevelOfCharacter: async () => 0,
  rogueLevelOf: async () => 0,
  activeAlliesOf: async () => [],
  RAGE_DURATION_ROUNDS: 10,
  markLightAttack: async () => {},
  readLightAttackMark: async () => null,
}));
mock.module('../../../../../db/client', () => ({
  db: new Proxy(
    {},
    {
      get: () => {
        throw new Error('db.client used in test');
      },
    },
  ),
}));

mock.module('../concentration-service.js', () => ({
  getConcentration: async () => null,
  getConcentrationTargetingParticipant: async () => null,
}));

const CASTER_ID = 'caster-scholar-1';
const TARGET_ID = 'target-spider-1';
// The L1 Wizard's sheet: Fire Bolt (combat) and Mage Hand (utility). No Fireball.
const KNOWN_SPELL_IDS = ['fire-bolt', 'mage-hand'];

// #603: the propose success path reads the same geometry and conditions the commit would, so
// these are per-test inputs rather than constants baked into the module mocks below.
let activeTacticalMap: TacticalMap | null = null;
let attackerConditions: string[] = [];

/** Caster and target adjacent on a clear field: a ranged attack within 5 feet (#603). */
const adjacentMap = (): TacticalMap => ({
  id: 'map-603',
  sessionId: 'session-313-1',
  width: 6,
  height: 6,
  round: 1,
  sceneDescription: 'test',
  cells: Array.from({ length: 6 }, () =>
    Array.from({ length: 6 }, () => ({
      terrain: 'floor' as const,
      blocksMovement: false,
      blocksSight: false,
      cover: 0 as const,
      elevation: 0,
    })),
  ),
  entities: [
    {
      id: CASTER_ID,
      name: 'The Scholar',
      x: 1,
      y: 1,
      size: 'medium',
      type: 'pc',
      speedFeet: 30,
      movementRemaining: 30,
    },
    {
      id: TARGET_ID,
      name: 'The Spider',
      x: 2,
      y: 1,
      size: 'medium',
      type: 'monster',
      speedFeet: 30,
      movementRemaining: 30,
    },
  ],
});

const silentLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => silentLogger,
};
mock.module('../../../lib/logger.js', () => ({
  logger: silentLogger,
  combatLogger: silentLogger,
  spellLogger: silentLogger,
  progressionLogger: silentLogger,
  errorLogSerializers: {},
  default: silentLogger,
}));

mock.module('../../combat-initiative-service.js', () => ({
  CombatInitiativeService: {
    getCurrentTurn: async () => ({ id: CASTER_ID }),
  },
}));

mock.module('../data-access.js', () => ({
  remainingSpellSlots: async () => null,
  getParticipantWithStats: async () => null,
  getParticipantsWithStatsBatch: async (ids: string[]) =>
    new Map(
      ids.map((id) => [
        id,
        {
          participant: {
            id,
            characterId: id === CASTER_ID ? 'char-scholar-1' : null,
            name: id === CASTER_ID ? 'The Scholar' : 'The Spider',
            encounter: { sessionId: 'session-313-1' },
          },
        },
      ]),
    ),
  getWeaponAttack: async () => null,
  getCharacterWeapons: async () => [],
  getCreatureStats: async () => null,
  getCreatureStatsBatch: async () => new Map(),
  createWeaponAttack: async () => null,
  getParticipantAbilityProfile: async () => ({
    spellIds: KNOWN_SPELL_IDS,
    level: 1,
    className: 'Wizard',
    scores: { str: 8, dex: 14, con: 13, int: 16, wis: 12, cha: 10 },
  }),
  getActiveConditionNames: async () => attackerConditions,
  getEquippedWeaponProfile: async () => null,
  monsterAttackSource: () => 'generic',
  // Not used by this suite, but `hp-data-access.js` imports it, and the death-save
  // machinery pulls the HP service into the import graph. A mocked module with a
  // missing export is a hard SyntaxError for every importer.
  verifyEncounterAccess: async () => {},
  // Same: combat-attack-service imports it for the mook pack bonus (#728).
  countStandingMooks: async () => 0,
}));

mock.module('../tactical-map-store.js', () => ({
  loadActiveTacticalMap: async () => activeTacticalMap,
  // Stubbed rather than omitted: an absent export is a hard "not found" for every
  // importer in the graph.
  loadLatestTacticalMapRow: async () => null,
  saveTacticalMap: async () => {},
  saveTacticalMapRow: async () => {},
  deactivateTacticalMap: async () => {},
}));

const { combatAttackService } = await import('../combat-attack-service.js');

const propose = (spellName: string, spellId?: string): Promise<unknown> =>
  combatAttackService.proposeSpellAttack(
    'encounter-313-1',
    {
      casterId: CASTER_ID,
      targetIds: [TARGET_ID],
      spellId: spellId ?? undefined,
      spellName,
      slotLevel: 3,
    },
    'user-313-1',
  );

describe('#313 GP-061 sheet check order through the real proposeSpellAttack', () => {
  it('refuses an unknown Fireball as spell_not_known before any proposal (no area is placed)', async () => {
    const error = await propose('Fireball', 'fireball').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    const err = error as Error & { details?: { reason?: string } };
    expect(err.details?.reason).toBe('spell_not_known');
  });

  it('still refuses a known-but-unresolved spell (Mage Hand) as a spell with no rule', async () => {
    const error = await propose('Mage Hand', 'mage-hand').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    const err = error as Error & { details?: { reason?: string } };
    expect(err.details?.reason).toBe('unsupported_spell');
  });
});

/**
 * #603: the spell popup opened "(disadvantage)" with no reason. The proposal now carries the
 * engine's reasons, so the tray can say why. These run Fire Bolt (an attack-roll cantrip on the
 * caster's sheet) through the real `proposeSpellAttack`.
 */
describe('#603 spell proposal disadvantage sources', () => {
  beforeEach(() => {
    activeTacticalMap = null;
    attackerConditions = [];
  });

  it('names a ranged attack within 5 feet of a hostile', async () => {
    activeTacticalMap = adjacentMap();
    const proposal = (await propose('Fire Bolt', 'fire-bolt')) as {
      disadvantage: boolean;
      disadvantageSources: string[];
    };
    expect(proposal.disadvantage).toBe(true);
    expect(proposal.disadvantageSources).toEqual(['ranged attack with a hostile within 5 ft']);
  });

  it('names an attacker condition', async () => {
    attackerConditions = ['poisoned'];
    const proposal = (await propose('Fire Bolt', 'fire-bolt')) as {
      disadvantage: boolean;
      disadvantageSources: string[];
    };
    expect(proposal.disadvantage).toBe(true);
    expect(proposal.disadvantageSources).toEqual(['you are poisoned']);
  });

  it('reports no sources with no geometry and no conditions', async () => {
    const proposal = (await propose('Fire Bolt', 'fire-bolt')) as {
      advantage: boolean;
      disadvantage: boolean;
      advantageSources: string[];
      disadvantageSources: string[];
    };
    expect(proposal.advantage).toBe(false);
    expect(proposal.disadvantage).toBe(false);
    expect(proposal.advantageSources).toEqual([]);
    expect(proposal.disadvantageSources).toEqual([]);
  });
});
