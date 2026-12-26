/* eslint-disable max-lines -- one reproduction of run M7 round 4 through the real route, the real
   intent gateway, and the real spell resolution, sharing one board and one set of data mocks. */
import { beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';

import {
  cantripAoECastWireBody,
  productionRefusedCantripBody,
} from '../../../../../shared/test-fixtures/cantrip-aoe-cast';

import type { MapEntity, TacticalMap } from '../../../tactical/types.js';

/**
 * Run M7 round 4 (#2304): the sheet's Cast sent "I cast Burning Hands [spell_id=burning-hands,
 * spell_level=level 1]." The DM declared it as an area spell, the client proposed it to this
 * route with the digest slug `the-apprentice` as the caster, and the route answered 422 "Casting
 * entity is not on the tactical map" — an exact-id `find` against a board keyed on participant
 * uuids. No engine line, no slot spent, and the DM narrated the previous turn's acid instead.
 *
 * Everything below the route is real except the storage: the aoe-cast service, the intent
 * gateway (reference resolution, turn check), `CombatAttackService.resolveSpellAttack` (save DC,
 * save roll, damage, half on a save, slot spend). Only rows and dice are faked.
 */
const SESSION_ID = '0a1b2c3d-0000-4000-8000-000000000001';
const ENCOUNTER_ID = '0a1b2c3d-0000-4000-8000-000000000002';
const APPRENTICE_ID = '1bc3932f-da2d-4525-84e5-77a31a4b3bef';
const GOLDWHISK_ID = '779792b2-aef0-4288-be43-19aba2530eba';
const IMP_ID = '5d1e0a44-1111-4222-8333-444444444444';
const CHARACTER_ID = '2733e680-0000-4000-8000-000000000003';
const USER_ID = 'user_owner';

const slots = new Map<number, number>();
const hp = new Map<string, number>();
const loggedWarnings: Array<Record<string, unknown>> = [];
const loggedErrors: Array<Record<string, unknown>> = [];

const noop = () => {};
const silentLogger = {
  debug: noop,
  info: noop,
  error: noop,
  warn: noop,
  child: () => silentLogger,
};
const record = (into: Array<Record<string, unknown>>) => (data: unknown) => {
  if (data && typeof data === 'object') into.push(data as Record<string, unknown>);
};
// The Hide and Rage marks live in the session row, which this harness does not model: nothing is hidden
// or raging. The stub keeps every export the engine imports, so the module graph still links.
mock.module('../../../services/combat/spell-turn-store.js', () => ({
  SPELL_TURN_KEY: 'spellsThisTurn',
  readSpellsThisTurn: async () => ({ bonusAction: false, action: false }),
  markSpellThisTurn: async () => {},
}));
// #2271: nor are the spells that hold a creature; no effect is live here.
const noSpellEffects = async () => ({
  encounterId: ENCOUNTER_ID,
  effects: [],
  lines: [],
  stoodUp: [],
});
mock.module('../../../services/combat/spell-effect-store.js', () => ({
  SPELL_EFFECTS_KEY: 'spellEffects',
  spellEffectsIn: () => ({ encounterId: ENCOUNTER_ID, effects: [], lines: [], stoodUp: [] }),
  readSpellEffects: noSpellEffects,
  writeSpellEffects: async () => {},
  takeSpellLines: async () => [],
  withSpellLines: (result: unknown) => result,
  withTurnNotes: (result: unknown) => result,
}));
mock.module('../../../services/combat/spell-effects.js', () => ({
  breakFree: async () => {},
  cannotActBecause: async () => null,
  castFightEffect: async () => [],
  endConcentrationSpells: async () => {},
  endFightSpells: async () => {},
  holdsFightEffect: async () => false,
  movementAtTurnStart: async (_id: string, movement: number) => movement,
  peopleOfCharacters: async () => new Map(),
  playSpellTurn: async () => null,
  rollSpellSave: async () => ({}),
  settleSpellsBetweenTurns: async () => {},
  speedIsZero: async () => false,
  spellHoldOn: async () => null,
  spellsAfterDamage: async () => {},
}));
mock.module('../../../services/combat/combat-turn-flags.js', () => ({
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
  db: {},
  withNpcActionTransaction: async (_id: string, work: () => Promise<unknown>) => work(),
}));
mock.module('../../../lib/env.js', () => ({
  env: { WORKOS_CLIENT_ID: 'test-client', NODE_ENV: 'test' },
}));
mock.module('../../../lib/logger.js', () => ({
  logger: { ...silentLogger, warn: record(loggedWarnings), error: record(loggedErrors) },
  combatLogger: silentLogger,
}));
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) =>
    request.headers.get('authorization') === 'Bearer valid-token'
      ? { user: { userId: USER_ID, email: 'owner@example.test', plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' },
}));

const participant = (id: string, name: string, participantType: 'player' | 'monster') => ({
  id,
  name,
  participantType,
  characterId: participantType === 'player' ? CHARACTER_ID : null,
  isActive: true,
  maxHp: participantType === 'player' ? 7 : 40,
  armorClass: participantType === 'player' ? 11 : 12,
  encounterId: ENCOUNTER_ID,
  damageImmunities: [],
  damageResistances: [],
  damageVulnerabilities: [],
  encounter: { sessionId: SESSION_ID, currentRound: 4 },
  get status() {
    return {
      currentHp: hp.get(id) ?? 0,
      isConscious: (hp.get(id) ?? 0) > 0,
      isDead: false,
      deathSavesSuccesses: 0,
      deathSavesFailures: 0,
    };
  },
});
const roster = () => [
  participant(APPRENTICE_ID, 'The Apprentice', 'player'),
  participant(GOLDWHISK_ID, 'Headmaster Goldwhisk', 'monster'),
  participant(IMP_ID, 'Kitchen Imp', 'monster'),
];

mock.module('../../../services/combat/combat-encounter-service.js', () => ({
  CombatEncounterService: {
    getActiveEncounter: async () => ({ id: ENCOUNTER_ID, sessionId: SESSION_ID }),
    getCombatState: async () => ({
      encounter: { id: ENCOUNTER_ID, sessionId: SESSION_ID, status: 'active', version: 7 },
      participants: roster(),
      turnOrder: [],
      currentParticipant: roster()[0],
      participantSizes: {},
    }),
    endCombat: async () => {},
  },
}));

// The Apprentice as the premade seed writes her (INT 16, Wizard 1) and every area spell the
// player combat scope admits, so the per-spell walk below casts from her own sheet.
let apprenticeSpellIds: string[] = [];
const profile = (entity: { id: string }) =>
  entity.id === APPRENTICE_ID
    ? {
        level: 1,
        className: 'Wizard',
        savingThrowProficiencies: ['int', 'wis'],
        scores: { str: 8, dex: 12, con: 12, int: 16, wis: 12, cha: 10 },
        saveBonuses: {},
        spellIds: apprenticeSpellIds,
      }
    : {
        level: 1,
        className: null,
        savingThrowProficiencies: [],
        scores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
        // The imp always makes its save, so every cast shows both branches: full and half.
        saveBonuses: entity.id === IMP_ID ? { dex: 30, con: 30, wis: 30, str: 30 } : {},
        spellIds: [],
      };
mock.module('../../../services/combat/data-access.js', () => ({
  remainingSpellSlots: async () => null,
  listHealingConsumables: async () => [],
  getParticipantWithStats: async (id: string) => ({
    participant: roster().find((p) => p.id === id),
    stats: null,
  }),
  getParticipantsWithStatsBatch: async (ids: string[]) =>
    new Map(ids.map((id) => [id, { participant: roster().find((p) => p.id === id), stats: null }])),
  getParticipantAbilityProfile: async (entity: { id: string }) => profile(entity),
  getActiveConditionNames: async () => [],
  listEquippedWeaponProfiles: async () => [],
  listCarriedWeaponProfiles: async () => [],
  getEquippedWeaponProfile: async () => null,
  getWeaponAttack: async () => null,
  getCharacterWeapons: async () => [],
  getCreatureStats: async () => null,
  getCreatureStatsBatch: async () => new Map(),
  createWeaponAttack: async () => null,
  monsterAttackSource: () => 'none',
  claimEncounterVersion: async () => {},
  verifyCharacterOwnership: async () => {},
  verifyEncounterAccess: async () => {},
  getParticipantInEncounter: async () => null,
  // combat-attack-service imports it for the mook pack bonus (#728); a mocked
  // module missing an export is a hard SyntaxError for every importer.
  countStandingMooks: async () => 0,
}));
mock.module('../../../services/combat/combat-turn-resources.js', () => ({
  consumeAction: async () => {},
  claimTurnAction: async () => {},
  claimTurnBonusAction: async () => {},
  releaseTurnAction: async () => {},
  releaseTurnBonusAction: async () => {},
  resetTurnResources: async () => {},
  setDefensiveAction: async () => {},
  claimTurnActionAndResolve: async (
    _participantId: string,
    _encounterId: string,
    version: number,
    resolve: (version: number) => Promise<unknown>,
  ) => resolve(version),
  claimTurnBonusActionAndResolve: async (
    _participantId: string,
    _encounterId: string,
    version: number,
    resolve: (version: number) => Promise<unknown>,
  ) => resolve(version),
  // #2580: the reaction claim an opportunity attack resolves under. A mocked module with a
  // missing export is a hard "Export named ... not found" for every importer in the run, so
  // the whole surface is stubbed here, not just the claims this suite exercises.
  claimTurnVersion: async () => 1,
  // #975: session-service imports withPreservedActionSurgeMark (the armed
  // Action Surge mark survives whole-blob session_state writes) and the
  // fighter-features resolver imports readActionSurgeMark. No session in this
  // suite arms a surge, so the incoming blob passes through unchanged and the
  // mark reads as absent, exactly as the real helpers behave with no mark.
  withPreservedActionSurgeMark: (_session: unknown, nextState: unknown) => nextState,
  readActionSurgeMark: () => null,
  // The fighter-features resolver arms the mark through this name; no AoE
  // case in this suite declares Action Surge, so it is never called — it
  // exists so the real resolver's imports resolve against this mock.
  armActionSurge: async () => {},
  // Round 4: session-service folds the surge-mark preservation into its
  // UPDATE through this name. No mark can be stored in this suite's world
  // (armActionSurge above is a no-op), so the merge reduces to stripping the
  // key from the incoming blob, which is what the real expression computes
  // when no valid mark is stored.
  actionSurgePreservingState: (incoming: unknown) => {
    const next =
      incoming && typeof incoming === 'object' ? { ...(incoming as Record<string, unknown>) } : {};
    delete next.actionSurgeArmed;
    return next;
  },
  claimTurnReactionAndResolve: async (
    _participantId: string,
    _encounterId: string,
    resolve: () => Promise<unknown>,
  ) => resolve(),
}));
mock.module('../../../services/combat-hp-service.js', () => ({
  CombatHPService: {
    applyDamage: async (id: string, _encounterId: string, options: { damageAmount: number }) => {
      const next = Math.max(0, (hp.get(id) ?? 0) - Number(options.damageAmount));
      hp.set(id, next);
      return {
        damageDealt: Number(options.damageAmount),
        newCurrentHp: next,
        isConscious: next > 0,
        isDead: false,
      };
    },
    healDamage: async () => ({}),
  },
}));
mock.module('../../../services/combat-initiative-service.js', () => ({
  CombatInitiativeService: {
    getCurrentTurn: async () => roster()[0],
    advanceTurn: async () => ({ currentParticipant: roster()[1] }),
  },
}));
// The character's slots, as the sheet shows them: 2/2 at level 1 before the cast.
mock.module('../../../services/spell-slots-service.js', () => ({
  SpellSlotsService: {
    useSpellSlot: async (input: { slotLevelUsed: number; characterId: string }) => {
      if (input.characterId !== CHARACTER_ID) throw new Error('wrong character');
      const left = slots.get(input.slotLevelUsed) ?? 0;
      if (left < 1) throw new Error(`No level ${input.slotLevelUsed} spell slots remaining`);
      slots.set(input.slotLevelUsed, left - 1);
      return { success: true, remainingSlots: left - 1 };
    },
  },
}));
mock.module('../../../services/combat/npc-provocation.js', () => ({
  markPlayerDamageProvocation: async () => [],
}));
mock.module('../../../services/combat/combat-sync-service.js', () => ({
  publishCombatState: async () => {},
}));
mock.module('../../../services/combat/combat-events.js', () => ({ trackCombatEvent: noop }));
// #902: the roll paths now read concentration for Bless's 1d4 (blessDieFor), so the module
// is stubbed with the whole surface the attack service imports — nobody here concentrates,
// so every read answers null and no cast is recorded.
mock.module('../../../services/combat/concentration-service.js', () => ({
  getConcentration: async () => null,
  getConcentrationTargetingParticipant: async () => null,
  startConcentration: async () => {},
  dropConcentration: async () => null,
  checkConcentrationOnDamage: async () => ({ hadConcentration: false, saveTriggered: false }),
  describeConcentrationBroken: (name: string, spellName: string) =>
    `${name} loses concentration on ${spellName}.`,
  describeConcentrationMaintained: (name: string, spellName: string) =>
    `${name} maintains concentration on ${spellName}.`,
  concentrationSaveDc: (damage: number) => Math.max(10, Math.floor(damage / 2)),
}));

let board: TacticalMap;
mock.module('../../../services/combat/tactical-map-store.js', () => ({
  loadActiveTacticalMap: async () => board,
  loadLatestTacticalMapRow: async () => ({ rowId: 'row', state: board, active: true }),
  saveTacticalMap: async () => {},
  saveTacticalMapRow: async () => {},
  deactivateTacticalMap: async () => {},
}));

const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
const { requireAuth } = await import('../../../middleware/auth.js');
const { createTacticalMapRoutes } = await import('../tactical-maps.js');
const { assignEntitySlugs } = await import('../../../tactical/identity.js');
const { PLAYER_COMBAT_SPELL_IDS, getSpellById } = await import('../../../data/spellData.js');
// The client's own transcript formatter: the line the player reads is built from this response.
const transcriptModule = '../../../../../src/services/combat/combat-outcome-transcript';
const { formatCombatEngineOutcome } = (await import(transcriptModule)) as {
  formatCombatEngineOutcome(action: Record<string, unknown>, value: unknown): string | null;
};

// Mounted on the real request pipeline, so the error body, the request id, and the refusal log
// are the ones production produces.
const app = createRequestPipelineApp().use(
  createTacticalMapRoutes({
    auth: requireAuth,
    sessionOwnership: (async () => ({
      success: true as const,
      session: { id: SESSION_ID },
    })) as never,
  }),
);

const entity = (id: string, name: string, x: number, type: 'pc' | 'monster'): MapEntity => ({
  id,
  name,
  x,
  y: 4,
  size: 'medium',
  type,
  speedFeet: 30,
  movementRemaining: 30,
});

function freshBoard(): TacticalMap {
  // The Apprentice at (2,4), Goldwhisk adjacent at (3,4), the imp one cell further at (4,4):
  // both inside a 15-foot cone pointed east.
  const entities = assignEntitySlugs([
    entity(APPRENTICE_ID, 'The Apprentice', 2, 'pc'),
    entity(GOLDWHISK_ID, 'Headmaster Goldwhisk', 3, 'monster'),
    entity(IMP_ID, 'Kitchen Imp', 4, 'monster'),
  ]);
  return {
    id: 'map',
    sessionId: SESSION_ID,
    width: 12,
    height: 9,
    round: 4,
    sceneDescription: 'the feast hall',
    cells: Array.from({ length: 9 }, () =>
      Array.from({ length: 12 }, () => ({
        terrain: 'floor' as const,
        blocksMovement: false,
        blocksSight: false,
        cover: 0 as const,
        elevation: 0,
      })),
    ),
    entities,
  };
}

const castArea = (body: Record<string, unknown>) =>
  app.handle(
    new Request(`http://localhost/v1/sessions/${SESSION_ID}/tactical-map/aoe-cast`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer valid-token',
        'x-request-id': 'req-m7-round-4',
      },
      body: JSON.stringify({ phase: 'propose', direction: null, ...body }),
    }),
  );

type CastResponse = {
  delta?: { actorId: string; targets: Array<{ entityId: string; saved: boolean | null }> };
  result?: { results?: Array<Record<string, unknown>> };
  error?: string;
  details?: { reason?: string };
};

/** The engine line the client prints, built from the route's answer the way the client builds it. */
const engineLine = (payload: CastResponse, spellId: string) =>
  formatCombatEngineOutcome(
    {
      actor_id: payload.delta!.actorId,
      action_type: 'cast_spell',
      target_ids: payload.delta!.targets.map((target) => target.entityId),
      spell_id: spellId,
    },
    payload.result,
  );

const random = spyOn(Math, 'random');

beforeEach(() => {
  board = freshBoard();
  slots.clear();
  slots.set(1, 2);
  hp.clear();
  hp.set(APPRENTICE_ID, 5);
  hp.set(GOLDWHISK_ID, 40);
  hp.set(IMP_ID, 40);
  loggedWarnings.length = 0;
  loggedErrors.length = 0;
  apprenticeSpellIds = ['acid-splash', 'chill-touch', 'burning-hands'];
  // Every d20 lands on 11 and every damage die on its middle face.
  random.mockReturnValue(0.5);
});

describe('run M7 round 4: the sheet-Cast Burning Hands at level 1', () => {
  it('resolves through the route as a DEX save for fire damage, half on a save, and spends one slot (2 → 1)', async () => {
    const response = await castArea({
      // The digest slug the DM copies — the token that was refused in production.
      actorId: 'the-apprentice',
      spellId: 'burning-hands',
      // The DM aimed the cone at Goldwhisk's cell.
      origin: { x: 3, y: 4 },
      slotLevel: 1,
      // The sheet's Cast button, forwarded to the intent gateway (#2305).
      actionOrigin: 'sheet_cast',
    });
    const payload = (await response.json()) as CastResponse;

    expect({ status: response.status, error: payload.error }).toEqual({
      status: 200,
      error: undefined,
    });
    expect(payload.delta?.actorId).toBe(APPRENTICE_ID);
    expect(payload.delta?.targets.map((target) => target.entityId).sort()).toEqual(
      [GOLDWHISK_ID, IMP_ID].sort(),
    );
    const outcomes = payload.result?.results ?? [];
    expect(outcomes).toHaveLength(2);
    for (const outcome of outcomes) {
      expect(outcome).toMatchObject({
        spellName: 'Burning Hands',
        saveAbility: 'dexterity',
        saveDC: 13,
        damageType: 'fire',
      });
    }
    const byTarget = new Map(
      payload.delta!.targets.map((target, index) => [target.entityId, outcomes[index]]),
    );
    // 3d6 on the middle face = 12. Goldwhisk (DEX +0) rolls 11 vs DC 13 and takes all of it;
    // the imp saves and takes half, rounded down.
    expect(byTarget.get(GOLDWHISK_ID)).toMatchObject({ saved: false, finalDamage: 12 });
    expect(byTarget.get(IMP_ID)).toMatchObject({ saved: true, finalDamage: 6 });
    expect(hp.get(GOLDWHISK_ID)).toBe(28);
    expect(hp.get(IMP_ID)).toBe(34);
    expect(slots.get(1)).toBe(1);

    const line = engineLine(payload, 'burning-hands');
    expect(line).toContain('DEX save 11 vs DC 13 — FAIL. 12 fire damage.');
    // The imp stands behind Goldwhisk: a creature gives half cover (SRD 5.1), to a Dexterity save too.
    expect(line).toContain('— PASS (half cover +2). 6 fire damage.');
    expect(line?.match(/Burning Hands/g)).toHaveLength(2);
  });

  it('resolves a single creature in the cone with a save, damage, and slot spend', async () => {
    board.entities = board.entities.filter((entity) => entity.id !== IMP_ID);

    const response = await castArea({
      actorId: 'the-apprentice',
      spellId: 'burning-hands',
      origin: { x: 3, y: 4 },
      slotLevel: 1,
      actionOrigin: 'sheet_cast',
    });
    const payload = (await response.json()) as CastResponse;

    expect(response.status).toBe(200);
    expect(payload.delta?.targets.map((target) => target.entityId)).toEqual([GOLDWHISK_ID]);
    expect(payload.result?.results).toHaveLength(1);
    expect(payload.result?.results?.[0]).toMatchObject({
      spellName: 'Burning Hands',
      saveAbility: 'dexterity',
      saved: false,
      finalDamage: 12,
      damageType: 'fire',
    });
    expect(hp.get(GOLDWHISK_ID)).toBe(28);
    expect(slots.get(1)).toBe(1);
  });

  it('accepts the participant uuid and the display name as the caster too', async () => {
    for (const actorId of [APPRENTICE_ID, 'The Apprentice']) {
      const response = await castArea({
        actorId,
        spellId: 'burning-hands',
        origin: { x: 2, y: 4 },
        direction: { x: 1, y: 0 },
        slotLevel: 1,
      });
      expect(response.status).toBe(200);
    }
    expect(slots.get(1)).toBe(0);
  });

  it('refuses a cone that catches nobody with a reason the player can act on, and keeps the slot', async () => {
    const response = await castArea({
      actorId: 'the-apprentice',
      spellId: 'burning-hands',
      // Aimed west, away from everyone.
      origin: { x: 1, y: 4 },
      slotLevel: 1,
    });
    const payload = (await response.json()) as CastResponse;

    expect(response.status).toBe(422);
    expect(payload.details?.reason).toBe('aoe_no_targets');
    expect(payload.error).toContain('move within 15 feet of a target and cast it again');
    expect(slots.get(1)).toBe(2);
    expect(hp.get(GOLDWHISK_ID)).toBe(40);
    // The reason is in the server log now, not only in a response body nginx never records,
    // and it carries the request id the pipeline hands back to the client.
    expect(response.headers.get('x-request-id')).toBe('req-m7-round-4');
    expect(loggedWarnings.find((entry) => entry.event === 'AOE_CAST_REFUSED')).toMatchObject({
      requestId: 'req-m7-round-4',
      sessionId: SESSION_ID,
      actorId: 'the-apprentice',
      spellId: 'burning-hands',
      // The code is a field of its own, so telemetry can count it without parsing `details`.
      reason: 'aoe_no_targets',
      details: { reason: 'aoe_no_targets' },
    });
  });

  it('refuses a cone aimed from the caster cell with no direction, saying to name the aim', async () => {
    // origin = the caster's own cell and direction null: the template would be empty.
    const response = await castArea({
      actorId: 'the-apprentice',
      spellId: 'burning-hands',
      origin: { x: 2, y: 4 },
      direction: null,
      slotLevel: 1,
    });
    const payload = (await response.json()) as CastResponse;

    expect(response.status).toBe(422);
    expect(payload.details?.reason).toBe('aoe_no_direction');
    expect(payload.error).toContain('say which way you aim it');
    expect(slots.get(1)).toBe(2);
    expect(hp.get(GOLDWHISK_ID)).toBe(40);
  });

  it('refuses a player area spell no player input produced, before any slot or damage', async () => {
    for (const actionOrigin of ['dm', 'repair']) {
      const response = await castArea({
        actorId: 'the-apprentice',
        spellId: 'burning-hands',
        origin: { x: 3, y: 4 },
        slotLevel: 1,
        actionOrigin,
      });
      const payload = (await response.json()) as CastResponse;

      expect(response.status).toBe(422);
      expect(payload.details?.reason).toBe('player_action_without_input');
    }
    expect(slots.get(1)).toBe(2);
    expect(hp.get(GOLDWHISK_ID)).toBe(40);
    expect(loggedWarnings.filter((entry) => entry.event === 'AOE_CAST_REFUSED')).toHaveLength(2);
  });

  it('refuses a caster the board does not have and names who is on it', async () => {
    const response = await castArea({
      actorId: 'the-sorcerer',
      spellId: 'burning-hands',
      origin: { x: 3, y: 4 },
      slotLevel: 1,
    });
    const payload = (await response.json()) as CastResponse;

    expect(response.status).toBe(422);
    expect(payload.details?.reason).toBe('caster_not_on_map');
    expect(payload.error).toContain('the-apprentice');
    expect(slots.get(1)).toBe(2);
  });

  it('refuses a level-1 cast with no slot left, through the engine, without damage', async () => {
    slots.set(1, 0);
    const response = await castArea({
      actorId: 'the-apprentice',
      spellId: 'burning-hands',
      origin: { x: 3, y: 4 },
      slotLevel: 1,
    });
    const payload = (await response.json()) as CastResponse;

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(payload.error).toBeTruthy();
    expect(hp.get(GOLDWHISK_ID)).toBe(40);
  });
});

describe('run M9 (#2374, #2375): the sheet-Cast Acid Splash', () => {
  it('reads the body the client sends for a cantrip, and refuses it as what it is: not an area spell', async () => {
    const response = await castArea(cantripAoECastWireBody);
    const payload = (await response.json()) as CastResponse;

    // Past the schema now. Acid Splash names creatures, not an area, so the route says so with a
    // code the client acts on (it casts the spell at the one hostile) — nothing rolled or spent.
    expect(response.status).toBe(422);
    expect(payload.details?.reason).toBe('no_area_of_effect');
    expect(payload.error).toContain('name its target and cast it again');
    expect(loggedWarnings.find((entry) => entry.event === 'AOE_CAST_REFUSED')).toMatchObject({
      spellId: 'acid-splash',
      slotLevel: null,
      reason: 'no_area_of_effect',
    });
    expect(slots.get(1)).toBe(2);
    expect(hp.get(GOLDWHISK_ID)).toBe(40);
  });

  it('refuses the body production refused: a cantrip is not a slot level, so slotLevel 0 is a 422', async () => {
    const response = await castArea(productionRefusedCantripBody);
    const payload = (await response.json()) as {
      error: string;
      issues?: Array<{ path: string; message: string }>;
    };

    expect(response.status).toBe(422);
    expect(payload.error).toBe('Validation failed');
    expect(payload.issues?.map((issue) => issue.path)).toContain('/slotLevel');
    expect(hp.get(GOLDWHISK_ID)).toBe(40);
    expect(hp.get(IMP_ID)).toBe(40);
    // `request.error` names the failing field and rule, not only that validation failed.
    expect(loggedErrors.find((entry) => entry.msg === 'request.error')).toMatchObject({
      requestId: 'req-m7-round-4',
      issues: [expect.objectContaining({ path: '/slotLevel' })],
    });
  });
});

const areaSpells = PLAYER_COMBAT_SPELL_IDS.map((id) => getSpellById(id)).filter(
  (spell): spell is NonNullable<ReturnType<typeof getSpellById>> => !!spell?.areaOfEffect,
);

describe('every area spell in the player combat scope resolves through the route', () => {
  it('has at least Burning Hands in scope', () => {
    expect(areaSpells.map((spell) => spell.id)).toContain('burning-hands');
  });

  it.each(areaSpells.map((spell) => [spell.id, spell] as const))(
    '%s: one engine line per caught creature, its save, its damage type, and the slot',
    async (spellId, spell) => {
      apprenticeSpellIds = [spellId];
      const slotLevel = spell.level > 0 ? spell.level : null;
      if (slotLevel) slots.set(slotLevel, 2);
      const response = await castArea({
        // Confirmed: a burst at a distance waits for the player's yes, a spell from Self does not.
        phase: 'resolve',
        actorId: 'the-apprentice',
        spellId,
        // The edge of a burst is on the imp (x 4), so the Apprentice stands outside it.
        origin: /^self/i.test(spell.range)
          ? { x: 3, y: 4 }
          : { x: 4 + spell.areaOfEffect!.sizeFeet / 5, y: 4 },
        slotLevel,
      });
      const payload = (await response.json()) as CastResponse;

      expect(response.status).toBe(200);
      const line = engineLine(payload, spellId) ?? '';
      expect(line).toContain(spell.name);
      if (spell.saveAbility)
        expect(line).toContain(`${spell.saveAbility.toUpperCase().slice(0, 3)} save`);
      if (spell.damageType) expect(line).toContain(`${spell.damageType} damage`);
      if (slotLevel) expect(slots.get(slotLevel)).toBe(1);
    },
  );
});

describe('#918 D2-011: a downed caster’s queued Burning Hands', () => {
  it('refuses the cast at 0 HP: no damage, no slot spent', async () => {
    // The Apprentice declared Burning Hands, the drained NPC turn dropped her to 0 HP, and
    // the queued cast reached the route afterwards. A caster at 0 HP cannot act: the intent
    // gateway's downed-actor gate refuses it, so nothing is rolled and no slot is spent.
    hp.set(APPRENTICE_ID, 0);

    const response = await castArea({
      actorId: 'the-apprentice',
      spellId: 'burning-hands',
      origin: { x: 3, y: 4 },
      slotLevel: 1,
      actionOrigin: 'sheet_cast',
    });
    const payload = (await response.json()) as CastResponse;

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(payload.delta).toBeUndefined();
    expect(hp.get(GOLDWHISK_ID)).toBe(40);
    expect(hp.get(IMP_ID)).toBe(40);
    expect(slots.get(1)).toBe(2);
  });
});
