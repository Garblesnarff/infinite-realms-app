/* eslint-disable max-lines -- two #918 replays (Hark D2-011/012) sharing one mock setup:
   the real intent route, the real intent gateway, the REAL CombatAttackService, the real
   client resolution step and handler, and the route's real pre/post-drain sequencing. The
   NPC runner itself is replaced by a canned result shaped like the real
   AdvanceNpcTurnsResult; storage leaves and the LLM are stubbed. The sibling suite
   (player-spell-turn-http.test.ts) mocks CombatAttackService itself, so the resolver's
   real output shape was never composed with the route and the client formatter before
   this file. */
import { beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { Elysia } from 'elysia';

import { describeAttackRoll } from '../../../../../../shared/describe-attack-roll';
import { buildNpcEngineMessage } from '../../../../../../shared/npc-engine-message';
import {
  ACTION_BAR_CAST_INTENT,
  ACTION_BAR_ACTOR_ID,
  ACTION_BAR_TARGET_ID,
} from '../../../../../../shared/test-fixtures/combat-action-bar-intent';
import { QUICKENED_SPELL_PROPOSAL } from '../../../../../../shared/test-fixtures/quickened-spell-proposal';
import { setRngSeed } from '../../../../lib/rng.js';
import {
  noSpellEffects,
  noSpellEffectStore,
} from '../../../../services/__tests__/fixtures/no-spell-effects.js';

import type { MapEntity, TacticalMap } from '../../../../tactical/types.js';

const SESSION_ID = '235c24e4-f776-43fa-8f70-4b8478317953';
const ENCOUNTER_ID = 'e570e444-197c-43c9-a43b-edbd61e11792';
const MERLIN_ID = ACTION_BAR_ACTOR_ID;
const BALTHAZAR_ID = ACTION_BAR_TARGET_ID;
const ENCOUNTER_VERSION = 3;

const hp = new Map<string, number>([
  [MERLIN_ID, 20],
  [BALTHAZAR_ID, 34],
]);
const damageCalls: Array<{ participantId: string; amount: number }> = [];

let merlinActionUsed = false;
const participantRow = (
  id: string,
  name: string,
  participantType: 'player' | 'npc',
  armorClass: number,
  maxHp: number,
) => ({
  id,
  name,
  participantType,
  actionUsed: id === MERLIN_ID && merlinActionUsed,
  isActive: true,
  characterId: participantType === 'player' ? 'char-merlin' : null,
  armorClass,
  maxHp,
  damageImmunities: [] as string[],
  damageResistances: [] as string[],
  damageVulnerabilities: [] as string[],
  encounterId: ENCOUNTER_ID,
  encounter: { sessionId: SESSION_ID, currentRound: 1 },
  status: {
    currentHp: hp.get(id) ?? maxHp,
    isConscious: true,
    deathSavesSuccesses: 0,
    deathSavesFailures: 0,
  },
});
const merlinRow = () => participantRow(MERLIN_ID, 'Merlin Swift', 'player', 12, 20);
const balthazarRow = () => participantRow(BALTHAZAR_ID, 'Head Chef Balthazar', 'npc', 15, 34);

const entity = (id: string, name: string, x: number, type: 'pc' | 'monster') =>
  ({
    id,
    name,
    x,
    y: 1,
    size: 'medium',
    type,
    speedFeet: 30,
    movementRemaining: 30,
  }) satisfies MapEntity;

// #1143: the action-bar range cases move Balthazar; every other case keeps him at x=4 (15 ft).
let balthazarX = 4;
function board(): TacticalMap {
  const entities = [
    entity(MERLIN_ID, 'Merlin Swift', 1, 'pc'),
    entity(BALTHAZAR_ID, 'Head Chef Balthazar', balthazarX, 'monster'),
  ];
  const width = Math.max(10, balthazarX + 2);
  return {
    id: 'map',
    sessionId: SESSION_ID,
    width,
    height: 10,
    round: 1,
    sceneDescription: 'the feast hall',
    cells: Array.from({ length: 10 }, () =>
      Array.from({ length: width }, () => ({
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

const trackedEvents: Array<Record<string, unknown>> = [];
const serverLogs: Array<{ level: string; data: unknown; msg?: unknown }> = [];
const clientWarnings: Array<{ msg: unknown; data: unknown }> = [];
const narrationCalls: Array<Record<string, unknown>> = [];

const serverLog = (level: string) => (data: unknown, msg?: unknown) => {
  serverLogs.push({ level, data, msg });
};
mock.module('../../../../services/combat/spell-effect-store.js', noSpellEffectStore);
mock.module('../../../../services/combat/spell-effects.js', noSpellEffects);
// The Hide and Rage marks live in the session row, which this harness does not model: nothing is hidden
// or raging. The stub keeps every export the engine imports, so the module graph still links. (A spread
// of the real module would load the database client, which needs DATABASE_URL.)
mock.module('../../../../services/combat/spell-turn-store.js', () => ({
  SPELL_TURN_KEY: 'spellsThisTurn',
  readSpellsThisTurn: async () => ({ bonusAction: false, action: false }),
  markSpellThisTurn: async () => {},
}));
mock.module('../../../../services/combat/next-attack-store.js', () => ({
  NEXT_ATTACK_KEY: 'nextAttackMarks',
  readNextAttackMarks: async () => ({ advantage: null, disadvantage: null }),
  markNextAttack: async () => {},
  clearNextAttackMarks: async () => {},
}));
mock.module('../../../../services/combat/combat-turn-flags.js', () => ({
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
mock.module('../../../../../../db/client', () => ({
  withNpcActionTransaction: async (_id: string, work: () => Promise<unknown>) => work(),
  db: {},
}));
mock.module('../../../../services/combat/npc-engine-row.js', () => ({
  // #2160: the row's words come from the real builder; only the insert is stubbed.
  writeNpcEngineRow: async (
    state: { participants: never; encounter: { currentRound: number } },
    intent: { type: string; actorId: string },
    actionId: string,
    result: unknown,
  ) => {
    const { text, context } = buildNpcEngineMessage(
      state.participants,
      state.encounter.currentRound,
      intent,
      result,
    );
    const kind = context.combatEngineBlocks[0].source;
    return [{ id: `row-${actionId}`, text, kind, actionId, context }];
  },
  writeNpcCapRow: async () => [],
  readNpcEngineResult: async () => undefined,
}));
// #2261: the proposal checks the option like the cast does, so Merlin knows Quickened Spell and can pay.
const ledger = await import('../../../../services/combat/resource-ledger.js');
mock.module('../../../../services/combat/resource-ledger.js', () => ({
  ...ledger,
  metamagicOptionsLedger: async () => ['quickened'],
  sorceryPointsLedger: async () => ({ max: 3, remaining: 3 }),
}));
const order: string[] = [];
let drainDropsMerlin = false;
mock.module('../../../../services/combat/npc-turn-runner.js', () => ({
  isProvoked: () => false,
  nonHostileDisposition: () => false,
  advanceNpcTurns: async () => {
    order.push('drain');
    if (drainDropsMerlin) hp.set(MERLIN_ID, 0);
    holderId = MERLIN_ID;
    return {
      results: [
        {
          action: {
            actor_id: BALTHAZAR_ID,
            action_type: 'attack',
            target_ids: [MERLIN_ID],
            weapon_id: null,
            spell_id: null,
            slot_level: null,
            movement_feet: 0,
          },
          round: 2,
          outcomes: [{ participantId: MERLIN_ID, hit: true, finalDamage: 20 }],
          engineResult: {
            actorName: 'Head Chef Balthazar',
            targetName: 'Merlin Swift',
            hit: true,
            d20: 18,
          },
          actorIsPlayer: false,
          transcriptLines: [],
        },
      ],
      currentParticipant: merlinRow(),
      round: 2,
      combatEnded: false,
      iterationCount: 1,
      iterationCap: 4,
      capReached: false,
      transcriptLines: ['Balthazar strikes Merlin down.'],
      engineRows: [],
    };
  },
}));
mock.module('../../../../lib/env.js', () => ({
  env: { WORKOS_CLIENT_ID: 'test-client', NODE_ENV: 'test' },
}));
mock.module('../../../../lib/logger.js', () => ({
  logger: {
    debug: () => {},
    info: () => {},
    warn: serverLog('warn'),
    error: serverLog('error'),
    child: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }),
  },
  combatLogger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
}));
mock.module('../../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) =>
    request.headers.get('authorization') === 'Bearer <redacted>'
      ? { user: { userId: 'user_owner', email: 'owner@example.test', plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' },
}));
mock.module(import.meta.resolve('../helpers.js'), () => ({
  verifySessionOwnership: async () => ({ success: true, session: { id: SESSION_ID } }),
  verifyEncounterOwnership: async () => ({ success: true, session: { id: SESSION_ID } }),
}));
let holderId = MERLIN_ID;
// #1143: Chill Touch is added to Merlin's sheet only for the action-bar range cases.
let extraSpellIds: string[] = [];
mock.module('../../../../services/combat/combat-encounter-service.js', () => ({
  CombatEncounterService: {
    getCombatState: async () => ({
      encounter: {
        id: ENCOUNTER_ID,
        sessionId: SESSION_ID,
        status: 'active',
        version: ENCOUNTER_VERSION,
      },
      participants: [merlinRow(), balthazarRow()],
      turnOrder: [],
      currentParticipant: holderId === MERLIN_ID ? merlinRow() : balthazarRow(),
      participantSizes: {},
    }),
    getActiveEncounter: async () => ({ id: ENCOUNTER_ID, sessionId: SESSION_ID }),
    getLatestConcludedEncounter: async () => null,
    endCombat: async () => {},
  },
}));
mock.module('../../../../services/combat-initiative-service.js', () => ({
  CombatInitiativeService: class {
    static async advanceTurn() {
      holderId = BALTHAZAR_ID;
      return { currentParticipant: balthazarRow(), round: 2 };
    }
    static async getCurrentTurn() {
      return { id: MERLIN_ID };
    }
  },
}));
// The union data-access mock: the intent gateway's leaves plus the real attack service's.
mock.module('../../../../services/combat/data-access.js', () => ({
  remainingSpellSlots: async () => null,
  listHealingConsumables: async () => [],
  listEquippedWeaponProfiles: async () => [],
  listCarriedWeaponProfiles: async () => [],
  getEquippedWeaponProfile: async () => null,
  getParticipantWithStats: async (id: string) => {
    const participant = id === MERLIN_ID ? merlinRow() : balthazarRow();
    return { participant, stats: null };
  },
  getParticipantsWithStatsBatch: async (ids: string[]) =>
    new Map(
      ids.map((id) => {
        const participant = id === MERLIN_ID ? merlinRow() : balthazarRow();
        return [id, { participant, stats: null }] as const;
      }),
    ),
  getWeaponAttack: async () => null,
  getCharacterWeapons: async () => [],
  getCreatureStats: async () => null,
  getCreatureStatsBatch: async () => new Map(),
  createWeaponAttack: async () => null,
  getParticipantAbilityProfile: async (participant: { id: string }) =>
    participant.id === MERLIN_ID
      ? {
          level: 3,
          className: 'Wizard',
          savingThrowProficiencies: [],
          scores: { str: 8, dex: 14, con: 12, int: 16, wis: 12, cha: 10 },
          saveBonuses: {},
          spellIds: [
            ...extraSpellIds,
            'fire-bolt',
            'burning-hands',
            'magic-missile',
            'bless',
            'dancing-lights',
            'mage-hand',
          ],
        }
      : {
          level: 1,
          className: null,
          savingThrowProficiencies: [],
          scores: { str: 14, dex: 12, con: 14, int: 10, wis: 10, cha: 12 },
          saveBonuses: {},
          spellIds: [],
        },
  getActiveConditionNames: async () => [],
  monsterAttackSource: () => 'generic',
  countStandingMooks: async () => 0,
  verifyEncounterAccess: async () => {},
  // #1143: read by the legal-action list's lazy imports; Merlin's sheet is the owner's.
  verifyCharacterOwnership: async () => {},
}));
mock.module('../../../../services/combat/tactical-action-service.js', () => ({
  recordDmTacticalFact: async () => {},
  applyTacticalMapAction: async () => ({ applied: true }),
}));
// #2261: reads the hero from the database. This suite's heroes add nothing to a save.
mock.module('../../../../services/combat/hero-save.js', () => ({
  heroSave: async () => ({ bonus: 0, auraBonus: 0, advantage: false }),
}));
mock.module('../../../../services/combat/tactical-combat-lifecycle.js', () => ({
  destroyTacticalCombatMap: async () => {},
  grantTacticalDash: async () => ({ applied: true }),
  resetTacticalMovementForTurn: async () => {},
}));
mock.module('../../../../services/combat/tactical-map-store.js', () => ({
  loadActiveTacticalMap: async () => board(),
  loadLatestTacticalMapRow: async () => ({ rowId: 'row', state: board(), active: true }),
  saveTacticalMap: async () => {},
  saveTacticalMapRow: async () => {},
  deactivateTacticalMap: async () => {},
}));
mock.module('../../../../services/combat/combat-sync-service.js', () => ({
  publishCombatState: async () => {},
}));
mock.module('../../../../services/combat/combat-events.js', () => ({
  trackCombatEvent: (name: string, payload: Record<string, unknown>) => {
    trackedEvents.push({ name, ...payload });
  },
}));
// Leaves under the REAL CombatAttackService.
mock.module('../../../../services/combat-hp-service.js', () => ({
  CombatHPService: {
    applyDamage: async (
      participantId: string,
      _encounterId: string,
      options: { damageAmount: number },
    ) => {
      const amount = Number(options.damageAmount);
      damageCalls.push({ participantId, amount });
      const next = Math.max(0, (hp.get(participantId) ?? 0) - amount);
      hp.set(participantId, next);
      return {
        damageDealt: amount,
        newCurrentHp: next,
        isConscious: next > 0,
        isDead: next <= 0,
      };
    },
    healDamage: async () => ({}),
  },
}));
mock.module('../../../../services/spell-slots-service.js', () => ({
  SpellSlotsService: {
    getCharacterSpellSlots: async () => ({
      slots: availableSlotLevels.map((spellLevel) => ({ spellLevel, remainingSlots: 1 })),
    }),
    useSpellSlot: async (input: unknown) => {
      slotSpends.push(input);
      return { used: true };
    },
  },
}));
const actionClaims: string[] = [];
mock.module('../../../../services/combat/combat-turn-resources.js', () => ({
  consumeAction: async () => {},
  claimTurnAction: async () => {},
  claimTurnVersion: async (
    _participantId: string,
    _encounterId: string,
    version: number,
    resolve: (version: number) => Promise<unknown>,
  ) => resolve(version),
  claimTurnBonusAction: async () => {},
  releaseTurnAction: async () => {},
  releaseTurnBonusAction: async () => {},
  resetTurnResources: async () => {},
  setDefensiveAction: async () => {},
  claimTurnActionAndResolve: async (
    participantId: string,
    _encounterId: string,
    version: number,
    resolve: (version: number) => Promise<unknown>,
  ) => {
    actionClaims.push(participantId);
    return resolve(version);
  },
  claimTurnBonusActionAndResolve: async (
    _participantId: string,
    _encounterId: string,
    version: number,
    resolve: (version: number) => Promise<unknown>,
  ) => resolve(version),
  claimTurnReactionAndResolve: async (
    _participantId: string,
    _encounterId: string,
    version: number,
    resolve: (version: number) => Promise<unknown>,
  ) => resolve(version),
  // #975: session-service imports withPreservedActionSurgeMark and the
  // fighter-features resolver imports readActionSurgeMark / armActionSurge
  // from this module. No case in this suite arms a surge, so the incoming
  // blob passes through unchanged and the mark reads as absent, exactly as
  // the real helpers behave with no mark.
  withPreservedActionSurgeMark: (_session: unknown, nextState: unknown) => nextState,
  readActionSurgeMark: () => null,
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
}));
let concentration: any = null;
let availableSlotLevels = [1];
const slotSpends: any[] = [];
mock.module('../../../../services/combat/concentration-service.js', () => ({
  getConcentration: async (id: string) =>
    concentration?.characterId === id ? concentration : null,
  getConcentrationTargetingParticipant: async () => null,
  checkConcentrationOnDamage: async () => ({ hadConcentration: false }),
  startConcentration: async (
    characterId: string,
    spell: { id: string; name: string },
    targets: string | null | readonly string[],
  ) => {
    concentration = {
      characterId,
      spellId: spell.id,
      spellName: spell.name,
      targetParticipantId: Array.isArray(targets) ? null : targets,
      blessTargetParticipantIds: Array.isArray(targets) ? targets : null,
    };
  },
}));
mock.module('../../../../services/combat/npc-provocation.js', () => ({
  markPlayerDamageProvocation: async () => [],
}));
// #1143: the legal-action list reads the Fighter feature rows from the DB; Merlin is a Wizard
// with none, which is what the real query returns for him (null = no row).
const realFighterFeatures = await import('../../../../services/combat/fighter-features-service.js');
mock.module('../../../../services/combat/fighter-features-service.js', () => ({
  ...realFighterFeatures,
  fighterFeatureUses: async () => ({ secondWind: null, actionSurge: null }),
}));

// ---- The client side: real resolution step and spell popup; only its edges are stubbed. ----
const CLIENT = '../../../../../../src';
mock.module(`${CLIENT}/services/auth/TokenService`, () => ({
  TokenRefreshTransportError: class TokenRefreshTransportError extends Error {},
  getAuthHeaders: () => ({ authorization: 'Bearer <redacted>' }),
  configureHeadlessSession: () => {},
  loadCachedSession: () => null,
  persistSession: () => {},
  refreshAccessTokenOnce: async () => null,
}));
const clientLogger = {
  debug: () => {},
  info: () => {},
  error: () => {},
  warn: (msg: unknown, data?: unknown) => {
    clientWarnings.push({ msg, data });
  },
};
mock.module(`${CLIENT}/lib/logger`, () => ({ default: clientLogger, logger: clientLogger }));
mock.module(`${CLIENT}/services/ai-service`, () => ({
  AIService: {
    chatWithDM: async (request: { message: string }) => {
      narrationCalls.push(JSON.parse(request.message));
      return { text: 'The mote of fire streaks across the hall.', narrationSegments: [] };
    },
  },
  formatConversationHistoryMessage: (message: unknown) => message,
}));
mock.module(`${CLIENT}/services/combat/combat-repair`, () => ({
  repairRefusedCombatAction: async () => null,
}));
const ENTER_PAYLOAD = {
  encounter: { id: ENCOUNTER_ID },
  first_action: {
    type: 'spell',
    actor: MERLIN_ID,
    actorLabel: 'Merlin Swift',
    target: BALTHAZAR_ID,
    targetLabel: 'Head Chef Balthazar',
    source: 'spell',
    attackSource: 'spell',
    weaponId: null,
    weaponName: null,
    spellId: 'fire-bolt',
    slotLevel: null,
    combat_action: {
      actor_id: MERLIN_ID,
      action_type: 'cast_spell',
      target_ids: [BALTHAZAR_ID],
      weapon_id: null,
      spell_id: 'fire-bolt',
      slot_level: null,
      movement_feet: 0,
    },
  },
};
mock.module(`${CLIENT}/services/user-data-api`, () => ({
  userDataApi: {
    enterCombat: async () => ({
      ok: true,
      status: 200,
      json: async () => ENTER_PAYLOAD,
    }),
    endTacticalMap: async () => ({ ok: true }),
    applyDmTacticalActions: async () => ({ ok: true, json: async () => ({}) }),
    applyDmHandoutActions: async () => ({ ok: true, json: async () => ({}) }),
    resolveAoECast: async () => ({ ok: true, json: async () => ({}) }),
    setPendingCombatIntent: async () => ({ ok: true, json: async () => ({}) }),
    clearPendingCombatIntent: async () => ({ ok: true, json: async () => ({}) }),
    promotePendingCombatIntent: async () => ({ ok: true, json: async () => ({}) }),
  },
}));

const { createRequestPipelineApp } = await import('../../../../http-pipeline.js');
const { intentRoutes } = await import('../intents.js');

type ClientAction = {
  actor_id: string;
  action_type: 'cast_spell';
  target_ids: string[];
  weapon_id: null;
  spell_id: string;
  slot_level: null;
  movement_feet: number;
};
type RollHost = {
  present: (
    spec: Record<string, unknown>,
    settle: (outcome: { d20: number | null }) => void,
  ) => { rollId: string; dismiss: () => void };
};
const resolutionModule = `${CLIENT}/hooks/ai/combat-resolution-step`;
const { resolveDeclaredCombatActions } = (await import(resolutionModule)) as {
  resolveDeclaredCombatActions(params: Record<string, unknown>): Promise<{ text: string }>;
};
const handlerModule = `${CLIENT}/hooks/ai/dm-actions-handler`;
const { handleDmActionsAndTransitions } = (await import(handlerModule)) as {
  handleDmActionsAndTransitions(params: Record<string, unknown>): Promise<Record<string, unknown>>;
};
const rollBridgeModule = `${CLIENT}/services/combat/player-roll-bridge`;
const { setPlayerRollHost } = (await import(rollBridgeModule)) as {
  setPlayerRollHost(host: RollHost | null): void;
};

const app = createRequestPipelineApp().use(new Elysia({ prefix: '/v1/combat' }).use(intentRoutes));

const exchanges: Array<{ url: string; body: Record<string, unknown>; status: number }> = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const response = await app.handle(new Request(String(input), init));
  exchanges.push({
    url: String(input),
    body: init?.body ? JSON.parse(String(init.body)) : {},
    status: response.status,
  });
  if (String(input).endsWith('/intent') && response.ok) {
    const payload = (await response.clone().json()) as {
      result?: { engineRows?: Array<{ kind: string; text: string }> };
    };
    savedLines.push(
      ...(payload.result?.engineRows ?? []).flatMap((row) =>
        row.kind === 'player' ? row.text : [],
      ),
    );
  }
  return response;
}) as typeof globalThis.fetch;

const prompts: Array<Record<string, unknown>> = [];
const playerRolls = (d20: number): RollHost => ({
  present: (spec, settle) => {
    prompts.push(spec);
    settle({ d20 });
    return { rollId: `roll-${prompts.length}`, dismiss: () => {} };
  },
});

const PARTICIPANTS = [
  { id: MERLIN_ID, name: 'Merlin Swift', participantType: 'player', turnOrder: 1 },
  { id: BALTHAZAR_ID, name: 'Head Chef Balthazar', participantType: 'npc', turnOrder: 0 },
];

const fireBolt = (): ClientAction => ({
  actor_id: MERLIN_ID,
  action_type: 'cast_spell',
  target_ids: [BALTHAZAR_ID],
  weapon_id: null,
  spell_id: 'fire-bolt',
  slot_level: null,
  movement_feet: 0,
});

const resolveTurn = () =>
  resolveDeclaredCombatActions({
    encounterId: ENCOUNTER_ID,
    sessionId: SESSION_ID,
    combatActions: [fireBolt()],
    declarationText: 'I cast Fire Bolt at Balthazar.',
    participants: PARTICIPANTS,
    aiContext: { sessionId: SESSION_ID, gameState: { isInCombat: true } },
    conversationHistory: [],
    combatRound: 1,
    playerInputOrigin: 'typed',
  });

const intentExchanges = () => exchanges.filter((exchange) => exchange.url.endsWith('/intent'));
/** #2160: the engine lines that the route saved and returned, which the player reads as rows. */
const savedLines: string[] = [];

const postIntent = (body: unknown) =>
  app.handle(
    new Request(`http://localhost/v1/combat/${ENCOUNTER_ID}/intent`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer <redacted>',
        'x-request-id': 'req-918',
      },
      body: JSON.stringify(body),
    }),
  );

const spellIntent = () => ({
  intent: {
    type: 'spell',
    actorId: MERLIN_ID,
    targetIds: [BALTHAZAR_ID],
    spellId: 'fire-bolt',
    spellName: 'Fire Bolt',
    d20: 14,
  },
  source: 'dm',
  origin: 'typed',
});

beforeEach(() => {
  setRngSeed(902);
  merlinActionUsed = false;
  balthazarX = 4;
  extraSpellIds = [];
  concentration = null;
  availableSlotLevels = [1];
  slotSpends.length = 0;
  actionClaims.length = 0;
  holderId = MERLIN_ID;
  drainDropsMerlin = false;
  order.length = 0;
  hp.set(MERLIN_ID, 20);
  hp.set(BALTHAZAR_ID, 34);
  damageCalls.length = 0;
  trackedEvents.length = 0;
  serverLogs.length = 0;
  clientWarnings.length = 0;
  narrationCalls.length = 0;
  exchanges.length = 0;
  savedLines.length = 0;
  prompts.length = 0;
  setPlayerRollHost(null);
});

// Warm-up: the first resolution pays the one-time lazy module-graph cost of the client
// resolution step, the DM-actions handler, and the executor chain. Under load that cost
// once pushed this file's first test past the default timeout; paying it here, outside
// any test, keeps each test's budget for its own assertions. beforeEach resets all state
// the warm-up touches before the first test runs.
beforeAll(async () => {
  setPlayerRollHost(playerRolls(10));
  await resolveTurn();
});

describe('#918 D2-012: a tray-rolled Fire Bolt through the real resolver', () => {
  it('prints the hit line with the player d20 for a tray-rolled Fire Bolt (hit)', async () => {
    setPlayerRollHost(playerRolls(14));

    const result = await resolveTurn();

    expect(intentExchanges().every((exchange) => exchange.status < 400)).toBe(true);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({ kind: 'spell-attack', weaponName: 'Fire Bolt' });
    expect(result.text).not.toContain('cast Fire Bolt');
    const castLines = savedLines.filter((line) => line.includes('cast Fire Bolt'));
    expect(castLines).toHaveLength(1);
    expect(castLines[0]).toMatch(
      /Merlin Swift cast Fire Bolt at Head Chef Balthazar — spell attack 14 \+ 5 = 19 vs AC 15 — HIT\. \d+ fire damage\./,
    );
    expect(damageCalls).toHaveLength(1);
  }, 30_000);

  it('prints the miss line with the player d20 for a tray-rolled Fire Bolt (miss)', async () => {
    setPlayerRollHost(playerRolls(4));

    const result = await resolveTurn();

    expect(intentExchanges().every((exchange) => exchange.status < 400)).toBe(true);
    expect(result.text).not.toContain('cast Fire Bolt');
    const castLines = savedLines.filter((line) => line.includes('cast Fire Bolt'));
    expect(castLines).toHaveLength(1);
    expect(castLines[0]).toContain(
      'Merlin Swift cast Fire Bolt at Head Chef Balthazar — spell attack 4 + 5 = 9 vs AC 15 — MISS.',
    );
    expect(damageCalls).toHaveLength(0);
  }, 30_000);

  it('still prints the line when the tray never answers and the engine rolls the die', async () => {
    // The popup's 45 s timer (or a missing dice host) settles { d20: null }: the cast commits
    // with no player die and the engine rolls — the line must print with the engine's die.
    setPlayerRollHost({
      present: (_spec, settle) => {
        settle({ d20: null });
        return { rollId: 'roll-timeout', dismiss: () => {} };
      },
    });

    const result = await resolveTurn();

    expect(intentExchanges().every((exchange) => exchange.status < 400)).toBe(true);
    expect(result.text).not.toContain('cast Fire Bolt');
    const castLines = savedLines.filter((line) => line.includes('cast Fire Bolt'));
    expect(castLines).toHaveLength(1);
    expect(castLines[0]).toMatch(
      /Merlin Swift cast Fire Bolt at Head Chef Balthazar — spell attack \d+ \+ 5 = \d+ vs AC 15 — (HIT|MISS)\./,
    );
  }, 30_000);
});

describe('#918 D2-011: the drain, the gate, and the cast on the real route', () => {
  it('a caster dropped to 0 HP by the pre-drain has the queued cast refused, not resolved', async () => {
    holderId = BALTHAZAR_ID; // Balthazar holds the turn; Merlin's cast was declared ahead.
    drainDropsMerlin = true; // His drained attack drops Merlin to 0 HP.

    const response = await postIntent(spellIntent());
    const body = (await response.json()) as {
      error?: string;
      details?: { reason?: string };
      result?: unknown;
    };

    expect(order).toEqual(['drain']); // the creatures ran first, as the route is built to do
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(body.result).toBeUndefined();
    expect(JSON.stringify(body)).toMatch(/downed|actor_unconscious/);
    expect(hp.get(BALTHAZAR_ID)).toBe(34); // the cast never resolved: no damage
    expect(damageCalls).toHaveLength(0);
  }, 30_000);

  it('on the caster turn the cast resolves first; the drain runs only at the boundary', async () => {
    holderId = MERLIN_ID;

    const castResponse = await postIntent(spellIntent());
    const castBody = (await castResponse.json()) as {
      result?: { results?: Array<{ hit?: boolean }> };
    };
    expect(castResponse.status).toBe(200);
    expect(castBody.result?.results?.[0]?.hit).toBe(true);
    expect(order).toEqual([]); // no creature ran before the player's own action

    const endResponse = await postIntent({
      intent: { type: 'end_turn', actorId: MERLIN_ID, actionId: '918-end-turn-1' },
      source: 'dm',
      origin: 'typed',
    });
    expect(endResponse.status).toBe(200);
    expect(order).toEqual(['drain']); // Balthazar's turn is drained after the boundary
  }, 30_000);
});

const entryRolls: RollHost = {
  present: (spec, settle) => {
    prompts.push(spec);
    settle({ d20: 'initiativeModifier' in spec ? 16 : 14 });
    return { rollId: `roll-${prompts.length}`, dismiss: () => {} };
  },
};

describe('#918 D2-012: Fire Bolt as the combat-entry first action (full handler)', () => {
  it('prints the hit line after entry seating, the tray roll, and the real route', async () => {
    setPlayerRollHost(entryRolls);
    const refreshedEncounter = {
      id: ENCOUNTER_ID,
      phase: 'active',
      currentTurnParticipantId: MERLIN_ID,
      currentRound: 1,
      participants: [
        {
          id: MERLIN_ID,
          characterId: 'char-merlin',
          name: 'Merlin Swift',
          participantType: 'player',
          isActive: true,
        },
        { id: BALTHAZAR_ID, name: 'Head Chef Balthazar', participantType: 'npc', isActive: true },
      ],
    };
    const returned = await handleDmActionsAndTransitions({
      sessionId: SESSION_ID,
      result: {
        text: 'The chef whirls around, cleaver raised!',
        combat_transition: 'none',
        combat_entry_pending: {
          trigger: 'tactical_action',
          detail: 'combat_action cast_spell',
          combatants: [{ name: 'Head Chef Balthazar', count: 1 }],
          sceneSpec: { environment: 'dungeon_room' },
          sceneSpecSynthesized: true,
        },
        combat_actions: [
          {
            actor_id: BALTHAZAR_ID,
            action_type: 'attack',
            target_ids: [MERLIN_ID],
            weapon_id: null,
            spell_id: null,
            slot_level: null,
            movement_feet: 0,
          },
        ],
      },
      characterRecord: {
        id: 'char-merlin',
        name: 'Merlin Swift',
        dexterity: 14,
        currentHitPoints: 20,
        maxHitPoints: 20,
      },
      activeEncounter: null,
      isInCombat: false,
      refreshCombatState: async () => refreshedEncounter,
      aiContext: { sessionId: SESSION_ID, gameState: {} },
      conversationHistory: [],
      playerMessage: 'I cast Fire Bolt at Balthazar!',
      playerInputOrigin: 'typed',
      entryConfirmed: true,
    });

    const allText = savedLines.join('\n');
    expect(JSON.stringify(returned)).not.toContain('cast Fire Bolt');
    expect(intentExchanges().every((exchange) => exchange.status < 400)).toBe(true);
    expect(allText).toMatch(/cast Fire Bolt at Head Chef Balthazar/);
    expect(allText).toMatch(/spell attack 14 \+ 5 = 19 vs AC 15 — HIT/);
  }, 30_000);
});

describe('#902/#709 Bless through the real intent route and resolver', () => {
  it('defaults the sole available slot, starts concentration, and exposes the d4 on the next tray', async () => {
    const response = await postIntent({
      intent: {
        type: 'spell',
        actorId: MERLIN_ID,
        targetIds: [MERLIN_ID],
        spellId: 'bless',
        spellName: 'Bless',
      },
      source: 'dm',
      origin: 'typed',
    });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(slotSpends[0]).toMatchObject({ spellName: 'Bless', slotLevelUsed: 1 });
    expect(concentration).toMatchObject({
      characterId: 'char-merlin',
      spellName: 'Bless',
      targetParticipantId: null,
      blessTargetParticipantIds: [MERLIN_ID],
    });
    holderId = MERLIN_ID;
    setPlayerRollHost(playerRolls(14));
    await resolveTurn();
    expect(prompts[0]).toMatchObject({ bless: true });
    expect(describeAttackRoll({ ...prompts[0], kind: 'weapon' } as any)).toContain('+1d4');
    holderId = MERLIN_ID;
    const blessedAttack = await postIntent(spellIntent());
    const blessedBody = await blessedAttack.json();
    expect(blessedAttack.status).toBe(200);
    expect(blessedBody.result.results[0].blessDie).toBeGreaterThanOrEqual(1);
    expect(blessedBody.result.results[0].blessDie).toBeLessThanOrEqual(4);
    concentration = null;
    holderId = MERLIN_ID;
    const unblessed = await postIntent({
      intent: spellIntent().intent,
      source: 'dm',
      phase: 'propose',
    });
    expect((await unblessed.json()).bless).not.toBe(true);
  });
  it('adds Bless to a saving throw, and stops adding it after concentration ends', async () => {
    concentration = {
      characterId: 'char-merlin',
      spellId: 'bless',
      spellName: 'Bless',
      targetParticipantId: MERLIN_ID,
    };
    // A save spell with no area: on a board an area spell goes through the area route (#2271).
    extraSpellIds = ['blight'];
    hp.set(MERLIN_ID, 200);
    const save = await postIntent({
      intent: {
        type: 'spell',
        actorId: MERLIN_ID,
        targetIds: [MERLIN_ID],
        spellId: 'blight',
        spellName: 'Blight',
        slotLevel: 4,
      },
      source: 'dm',
      origin: 'typed',
    });
    const body = await save.json();
    expect(save.status, JSON.stringify(body)).toBe(200);
    expect(body.result.results[0].blessDie).toBeGreaterThanOrEqual(1);
    expect(body.result.results[0].blessDie).toBeLessThanOrEqual(4);
    concentration = null;
    holderId = MERLIN_ID;
    const attack = await postIntent(spellIntent());
    expect((await attack.json()).result.results[0].blessDie).toBeUndefined();
  });
  it('keeps the choice explicit when more than one slot level applies', async () => {
    availableSlotLevels = [1, 2];
    const response = await postIntent({
      intent: {
        type: 'spell',
        actorId: MERLIN_ID,
        targetIds: [MERLIN_ID],
        spellId: 'bless',
        spellName: 'Bless',
      },
      source: 'dm',
      origin: 'typed',
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(slotSpends).toHaveLength(0);
    expect(concentration).toBeNull();
  });
});

describe('#715 a utility spell casts in combat and spends the action', () => {
  const cast = (spellId: string, spellName: string) =>
    postIntent({
      intent: {
        type: 'spell',
        actorId: MERLIN_ID,
        targetIds: [BALTHAZAR_ID],
        spellId,
        spellName,
      },
      source: 'dm',
      origin: 'typed',
    });

  it('refuses Mage Hand, which the engine still does not resolve, and spends nothing', async () => {
    const response = await cast('mage-hand', 'Mage Hand');
    const body = await response.json();
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(body)).toContain('has no rule in a fight yet, so nothing is spent');
    expect(actionClaims).toEqual([]);
    expect(slotSpends).toHaveLength(0);
    expect(hp.get(BALTHAZAR_ID)).toBe(34);
  });

  it('casts Dancing Lights as an action: the action is claimed, no slot, no wound', async () => {
    const response = await cast('dancing-lights', 'Dancing Lights');
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(actionClaims).toEqual([MERLIN_ID]);
    expect(slotSpends).toHaveLength(0);
    expect(body.result.results[0]).toMatchObject({
      spellName: 'Dancing Lights',
      utilityCast: true,
      finalDamage: 0,
    });
    expect(hp.get(BALTHAZAR_ID)).toBe(34);
    expect(damageCalls).toEqual([]);
    expect(concentration).toMatchObject({
      characterId: 'char-merlin',
      spellId: 'dancing-lights',
      spellName: 'Dancing Lights',
    });
  });
});

describe('#1143 a Cast chosen from the ActionBar, through the real route and resolver', () => {
  // The two client calls the bar's spell branch makes (use-combat-legal-actions.ts): the tray
  // prompt (askPlayerForSpellCast, which proposes first) and then the commit
  // (executeStructuredCombatActionWithBoundary, origin 'action_bar'), with the exact
  // StructuredCombatAction that branch builds from a `Cast Chill Touch` legal action. Merlin is
  // at x=1 on a 5-ft grid; Chill Touch is a 120-ft ranged spell attack (SRD).
  const spellCastModule = `${CLIENT}/services/combat/player-spell-cast`;
  const executorModule = `${CLIENT}/services/combat/combat-action-executor`;
  const transcriptModule = `${CLIENT}/services/combat/combat-outcome-transcript`;
  type CastResult = {
    d20?: number;
    d20Rolls?: [number, number];
    autoRolled: boolean;
    movementOnly?: boolean;
    refusal?: string;
  };
  type Execution = { result: unknown; boundary: string | null };
  const askCast = async (): Promise<CastResult> => {
    const { askPlayerForSpellCast } = await import(spellCastModule);
    return askPlayerForSpellCast({
      encounterId: ENCOUNTER_ID,
      action: ACTION_BAR_CAST_INTENT,
      actorLabel: 'Merlin Swift',
      participants: PARTICIPANTS,
    });
  };
  const commitCast = async (cast: CastResult): Promise<Execution> => {
    const { executeStructuredCombatActionWithBoundary } = await import(executorModule);
    return executeStructuredCombatActionWithBoundary(
      ENCOUNTER_ID,
      ACTION_BAR_CAST_INTENT,
      cast.d20,
      cast.d20Rolls,
      'action_bar',
    );
  };
  const legalActionTypes = async (): Promise<string[]> => {
    const response = await app.handle(
      new Request(`http://localhost/v1/combat/${ENCOUNTER_ID}/legal-actions`, {
        headers: { authorization: 'Bearer <redacted>' },
      }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { actions: Array<{ type: string }> };
    return body.actions.map((action) => action.type);
  };
  const OUT_OF_RANGE =
    'Spell refused: Chill Touch: Head Chef Balthazar is out of its 120-foot reach — move closer and cast it again';

  beforeEach(() => {
    extraSpellIds = ['chill-touch'];
  });

  it('accepts the exact Quickened proposal body when the Action is spent and bonus action is free', async () => {
    merlinActionUsed = true;
    const response = await postIntent(QUICKENED_SPELL_PROPOSAL);
    expect(response.status, await response.text()).toBe(200);
  });

  it('refuses an Action spell proposal after the Action is spent', async () => {
    merlinActionUsed = true;
    const response = await postIntent({
      phase: 'propose',
      source: 'player',
      origin: 'action_bar',
      intent: {
        type: 'spell',
        actorId: MERLIN_ID,
        targetIds: [BALTHAZAR_ID],
        spellId: 'chill-touch',
        spellName: 'Chill Touch',
        expectedVersion: ENCOUNTER_VERSION,
      },
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: 'Action already used this turn' });
  });

  it('Chill Touch at 25 ft resolves as a ranged spell attack with the player die, no approach', async () => {
    balthazarX = 6; // 5 squares = 25 ft
    setPlayerRollHost(playerRolls(15));

    const cast = await askCast();
    expect(cast).toEqual({ d20: 15, autoRolled: false, movementOnly: false });
    expect(prompts).toHaveLength(1);
    const execution = await commitCast(cast);

    // The exact bodies the bar sent, and the route accepted both.
    expect(intentExchanges().map(({ body, status }) => ({ body, status }))).toEqual([
      {
        body: {
          intent: {
            type: 'spell',
            actorId: MERLIN_ID,
            targetIds: [BALTHAZAR_ID],
            spellId: 'chill-touch',
            spellName: 'Chill Touch',
          },
          source: 'dm',
          phase: 'propose',
        },
        status: 200,
      },
      {
        body: {
          intent: {
            type: 'spell',
            actorId: MERLIN_ID,
            targetIds: [BALTHAZAR_ID],
            spellId: 'chill-touch',
            spellName: 'Chill Touch',
            d20: 15,
          },
          source: 'dm',
          dmStartedAt: expect.any(Number),
          origin: 'action_bar',
        },
        status: 200,
      },
    ]);
    // The real resolver rolled a spell attack with the player's die: not a movement-only
    // approach ("could not move closer"), and no move was applied to the board.
    const result = (execution.result as { results: Array<Record<string, unknown>> }).results[0];
    expect(result).toMatchObject({ spellName: 'Chill Touch', d20: 15, hit: expect.any(Boolean) });
    expect(result.resolvedAs).toBeUndefined();
    expect(result.totalAttackRoll).toBe(15 + Number(result.attackBonus));
    const { formatCombatActionParts } = await import(transcriptModule);
    const lines = (
      formatCombatActionParts(ACTION_BAR_CAST_INTENT, execution.result, []) as Array<{
        line: string;
      }>
    )
      .map((part) => part.line)
      .join('\n');
    expect(lines).toContain('Chill Touch');
    expect(lines).not.toMatch(/could not move closer|moved \d+ ft toward|no attack was rolled/);
    expect(actionClaims).toEqual([MERLIN_ID]);
  });

  it('an out-of-range Chill Touch is refused with a readable reason; End turn is still offered', async () => {
    balthazarX = 27; // 26 squares = 130 ft, past the 120-ft range
    setPlayerRollHost(playerRolls(15));

    // The bar's first call: the proposal is refused, no die is asked for, and the reason comes
    // back for the bar to show ("…. Nothing was spent.").
    const cast = await askCast();
    expect(cast).toEqual({ autoRolled: true, movementOnly: false, refusal: OUT_OF_RANGE });
    expect(prompts).toHaveLength(0);
    expect(intentExchanges()).toEqual([
      expect.objectContaining({ body: expect.objectContaining({ phase: 'propose' }), status: 422 }),
    ]);
    // The bar stops there. The commit it would send (the 45 s timer path, no die) is refused
    // by the route the same way: a 422 with the same reason, nothing resolved or spent.
    await expect(commitCast({ autoRolled: true })).rejects.toMatchObject({
      name: 'CombatIntentRefusedError',
      status: 422,
      message: OUT_OF_RANGE,
      details: expect.objectContaining({ refusal: 'out_of_range' }),
    });
    expect(damageCalls).toEqual([]);
    expect(actionClaims).toEqual([]);

    // The turn survives: the legal actions after the refusal still end in End turn (the bar's
    // End turn button stays enabled — CombatActionBarLive.test.tsx), and the Action is unspent.
    const types = await legalActionTypes();
    expect(types).toContain('end_turn');
    expect(types).toContain('dodge');
    expect(types).toContain('flee');
  });
});

describe('#1428 sheet save prompt through the real proposal route', () => {
  it('presents the save card before a cast or slot is committed', async () => {
    extraSpellIds = ['acid-splash'];
    const holdModule = `${CLIENT}/services/combat/sheet-cast-save-hold`;
    const progressModule = `${CLIENT}/services/combat/sheet-cast-progress`;
    const bridgeModule = `${CLIENT}/services/combat/spell-target-save-bridge`;
    const { holdSaveCardBeforeDm, clearHeldSaveCard } = await import(holdModule);
    const { beginSheetCast, resetSheetCastProgress } = await import(progressModule);
    const { setSpellTargetSaveHost, settlePendingSpellTargetSave } = await import(bridgeModule);
    let releaseCard: (() => void) | undefined;
    let presentCard: (spec: Record<string, unknown>) => void = () => {};
    const card = new Promise<Record<string, unknown>>((resolve) => {
      presentCard = resolve;
    });
    setSpellTargetSaveHost({
      present: (spec: Record<string, unknown>, settle: () => void) => {
        releaseCard = settle;
        presentCard(spec);
        return () => {};
      },
    });
    beginSheetCast('Acid Splash');
    try {
      const hold = holdSaveCardBeforeDm({
        origin: 'sheet_cast',
        spellId: 'acid-splash',
        activeEncounter: {
          id: ENCOUNTER_ID,
          currentTurnParticipantId: MERLIN_ID,
          participants: PARTICIPANTS,
        },
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const spec = await Promise.race([
        card,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('save card did not open')), 5000);
        }),
      ]).finally(() => clearTimeout(timer));
      expect(spec).toMatchObject({
        targetLabel: 'Head Chef Balthazar',
        spellName: 'Acid Splash',
        saveAbility: 'DEX',
        saveDc: expect.any(Number),
      });
      expect(intentExchanges()).toEqual([
        expect.objectContaining({
          body: expect.objectContaining({
            phase: 'propose',
            intent: expect.objectContaining({
              actorId: MERLIN_ID,
              targetIds: [BALTHAZAR_ID],
              spellId: 'acid-splash',
            }),
          }),
          status: 200,
        }),
      ]);
      expect(actionClaims).toHaveLength(0);
      expect(slotSpends).toHaveLength(0);
      expect(damageCalls).toHaveLength(0);
      expect(releaseCard).toBeDefined();
      releaseCard?.();
      await hold;
    } finally {
      settlePendingSpellTargetSave('cancel');
      setSpellTargetSaveHost(null);
      resetSheetCastProgress();
      clearHeldSaveCard();
    }
  }, 10000);
});
