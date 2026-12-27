import { afterEach, describe, expect, mock, test } from 'bun:test';

import { LEGAL_ACTION_TYPES } from '../../../../../shared/combat-legal-action-types';

import type { WeaponRuleProfile } from '../combat-rules.js';

process.env.DATABASE_URL ??= 'postgres://test.invalid/unused';

// #1639: the off-hand chip reads the turn's light-attack mark from the session. This file has no
// database, so the read is answered here (no mark), and every other export stays the real one.
const realTurnFlags = await import('../combat-turn-flags.js');
let isHiddenAttackerResult = false;
mock.module('../spell-turn-store.js', () => ({
  SPELL_TURN_KEY: 'spellsThisTurn',
  readSpellsThisTurn: async () => ({ bonusAction: false, action: false }),
  markSpellThisTurn: async () => {},
}));
mock.module('../combat-turn-flags.js', () => ({
  ...realTurnFlags,
  readLightAttackMark: async () => null,
  hasAttackedThisTurn: async () => false,
  isHiddenAttacker: async () => isHiddenAttackerResult,
}));

let remainingSwing = false;
mock.module('../attack-budget-service.js', () => ({
  attackBudgetPlan: async () => ({ plan: remainingSwing ? { payment: 'remaining' } : null }),
  attackBudgetPreservingState: (incoming: unknown) => incoming,
  clearAttackBudget: async () => {},
  claimAttackSwing: async () => {},
}));

const player = {
  id: 'player-1',
  name: 'The Veteran',
  participantType: 'player',
  isActive: true,
  actionUsed: false,
  bonusActionUsed: false,
  armorClass: 18,
  characterId: 'character-1',
  characterClass: 'Paladin',
  characterLevel: 6,
  characterClassLevels: [{ className: 'Paladin', level: 6 }],
  encounterId: 'encounter-1',
  // `combat_participants.max_hp` is not null and every hydrated participant carries its status
  // row (`getCombatState` joins it); the dying-player branch of `getLegalCombatActions` reads
  // both, so the fixture carries them as the producer does.
  maxHp: 20,
  status: { currentHp: 20, isConscious: true, deathSavesSuccesses: 0, deathSavesFailures: 0 },
  turnOrder: 0,
};
const monster = {
  id: 'monster-1',
  name: 'Chiropteran Hulk',
  participantType: 'monster',
  isActive: true,
  actionUsed: false,
  bonusActionUsed: false,
  armorClass: 14,
  encounterId: 'encounter-1',
  turnOrder: 1,
  // HP the way `getCombatState` supplies it. Absent, a participant reads as 0 HP and is not a
  // live hostile at all, which is a correct reading of a row that says nothing about vitals.
  maxHp: 27,
  status: { currentHp: 27, isConscious: true },
};
// #1148: a second, live monster so a test can put a dead monster and a live one
// side by side and prove the chips list only the live one. Same shape as the
// `getCombatState` producer's rows (no map entity: spell targets never read it,
// and the weapon path tolerates the missing entity via its geometry-undefined
// branch, so the live monster still gets a weapon chip).
const liveMonster = {
  id: 'monster-2',
  name: 'Goblin Skirmisher',
  participantType: 'monster',
  isActive: true,
  actionUsed: false,
  bonusActionUsed: false,
  armorClass: 12,
  encounterId: 'encounter-1',
  turnOrder: 2,
  maxHp: 15,
  status: { currentHp: 15, isConscious: true },
};
// #1148: the participants the mocked `getCombatState` returns. Defaults to the
// original pair; a test that needs more hands the holder a longer list.
let participants = [player, monster];

mock.module('../combat-encounter-service.js', () => ({
  CombatEncounterService: {
    getCombatState: async () => ({
      encounter: { id: 'encounter-1', sessionId: 'session-1', version: 1 },
      participants,
      // Derived, as `getCombatState` does, so a test can hand the turn to the monster: pinning
      // the player here would have made "no exit chip on a monster's turn" untestable.
      currentParticipant: (player as { turnOrder?: number }).turnOrder === 0 ? player : monster,
    }),
  },
}));
const map = {
  id: 'map-1',
  sessionId: 'session-1',
  width: 10,
  height: 10,
  round: 1,
  sceneDescription: 'cave',
  cells: Array.from({ length: 10 }, () =>
    Array.from({ length: 10 }, () => ({
      terrain: 'floor' as const,
      blocksMovement: false,
      blocksSight: false,
      cover: 0 as const,
      elevation: 0,
    })),
  ),
  entities: [
    {
      id: 'player-1',
      name: 'The Veteran',
      x: 6,
      y: 6,
      size: 'medium' as const,
      type: 'pc' as const,
      speedFeet: 30,
      movementRemaining: 0,
    },
    {
      id: 'monster-1',
      name: 'Chiropteran Hulk',
      x: 8,
      y: 8,
      size: 'medium' as const,
      type: 'monster' as const,
      speedFeet: 10,
      movementRemaining: 10,
    },
  ],
};
mock.module('../tactical-map-store.js', () => ({
  loadActiveTacticalMap: async () => map,
  loadLatestTacticalMapRow: async () => null,
  saveTacticalMap: async () => {},
  saveTacticalMapRow: async () => {},
  deactivateTacticalMap: async () => {},
}));
/**
 * What `getParticipantAbilityProfile` (data-access.ts) returns for The Apprentice, the premade
 * wizard of run M8: cantrips, known and prepared spells split from the character's comma columns,
 * then the joined `character_spells` rows as id and name, all lowercased.
 */
const APPRENTICE_PROFILE = {
  level: 1,
  className: 'Wizard',
  savingThrowProficiencies: ['intelligence', 'wisdom'],
  scores: { str: 8, dex: 12, con: 14, int: 17, wis: 13, cha: 10 },
  saveBonuses: {},
  spellIds: [
    'acid-splash',
    'chill-touch',
    'dancing-lights',
    'alarm',
    'burning-hands',
    'charm-person',
    'color-spray',
    '0a1c59c5-6e0c-4d4b-8d9e-3f7d1a2b4c10',
    'chill touch',
  ],
};
const NO_SPELLS = { ...APPRENTICE_PROFILE, spellIds: [] };
let profile: typeof APPRENTICE_PROFILE = NO_SPELLS;
let equippedWeapons: WeaponRuleProfile[] = [
  {
    id: 'quarterstaff',
    name: 'Quarterstaff',
    damageDice: '1d6',
    damageType: 'bludgeoning',
    normalRange: 5,
    magicBonus: 1,
    finesse: false,
    ranged: false,
    proficient: true,
  },
];

mock.module('../data-access.js', () => ({
  claimEncounterVersion: async () => 1,
  createWeaponAttack: async () => null,
  getActiveConditionNames: async () => [],
  getEquippedWeaponProfile: async () => equippedWeapons[0],
  getParticipantAbilityProfile: async () => profile,
  getParticipantInEncounter: async () => null,
  getParticipantWithStats: async () => null,
  getParticipantsWithStatsBatch: async () => [],
  getCreatureStats: async () => null,
  getCreatureStatsBatch: async () => new Map(),
  getWeaponAttack: async () => null,
  getCharacterWeapons: async () => [],
  listEquippedWeaponProfiles: async () => equippedWeapons,
  listCarriedWeaponProfiles: async () => [],
  listHealingConsumables: async () => healingConsumables,
  remainingSpellSlots: async () => slotRemaining,
  monsterAttackSource: () => 'derived',
  verifyCharacterOwnership: async () => {},
  verifyEncounterAccess: async () => {},
}));

/**
 * #1147: the healing consumables on the character's sheet, as `listHealingConsumables`
 * (data-access.ts) returns them: id, name, and the healing-dice expression from the item's
 * properties. The legal-action computation is what this suite pins, so the read is stubbed
 * at its module boundary behind a mutable holder.
 */
let healingConsumables: Array<{ id: string; name: string; healingDice: string }> = [
  { id: 'potion-1', name: 'Potion of Healing', healingDice: '2d4+2' },
  { id: 'potion-2', name: 'Potion of Greater Healing', healingDice: '4d4+4' },
];

/**
 * #1185: the remaining spell slots behind `remainingSpellSlots` (data-access.ts), as a
 * level-to-remaining map, or null when the character has no slot rows at all. The
 * legal-action computation is what this suite pins, so the read is stubbed at its module
 * boundary behind a mutable holder, defaulting to "no slot rows" — the fail-open ledger
 * state every pre-#1185 actor reads as. The end-to-end behaviour (real rows, spends,
 * refusals) is pinned against a real database in npc-engine-rows.real-db.test.ts.
 */
let slotRemaining: Map<number, number> | null = null;

/**
 * #975: the Fighter features' tracked uses live behind `fighterFeatureUses`
 * (a sheet read). The legal-action computation is what this suite pins, so the
 * read is stubbed at its module boundary — a mutable holder, defaulting to "no
 * feature rows on the sheet", which is what every pre-#975 actor reads as. The
 * end-to-end behaviour (real rows, spends, refusals) is pinned against a real
 * database in encounter-lifecycle.real-db.test.ts.
 */
let featureUses: { secondWind: number | null; actionSurge: number | null } = {
  secondWind: null,
  actionSurge: null,
};
let divineSenseRemaining: number | null = 1;
/**
 * #1414: the Inspiration flag on the actor's character, as `CharacterService.characterHasInspiration`
 * reads it from the personality envelope. The legal-action computation is what this suite pins,
 * so the read is stubbed at its module boundary behind a mutable holder, defaulting to "no
 * inspiration" — the state every pre-#1414 actor reads as. The end-to-end behaviour (real rows,
 * spends, refusals) is pinned against a real database in limited-feature-uses.real-db.test.ts.
 */
let hasInspiration = false;
/** #1414 round 4 (CI fix): when set, the character read throws — the mocked-route shape
 * (an empty db object). The offering must fail closed, not fail the whole response. */
let inspirationReadThrows = false;
mock.module('../../character-service.js', () => ({
  CharacterService: {
    characterHasInspiration: async () => {
      if (inspirationReadThrows) throw new Error('db.query is not available');
      return hasInspiration;
    },
  },
}));
/** #1638: whether the Rage chip is offered. The sheet read is stubbed at its module boundary. */
let rageOffered = false;
mock.module('../barbarian-rage-service.js', () => ({
  rageIsOffered: async () => rageOffered,
  resolveRage: async () => {
    throw new Error('resolveRage is not under test in this suite');
  },
}));
mock.module('../fighter-features-service.js', () => ({
  fighterFeatureUses: async () => featureUses,
  resolveSecondWind: async () => {
    throw new Error('resolveSecondWind is not under test in this suite');
  },
  resolveActionSurge: async () => {
    throw new Error('resolveActionSurge is not under test in this suite');
  },
}));
mock.module('../../progression/paladin-features-service.js', () => ({
  paladinLevelOf: (character: {
    class: string | null;
    level: number | null;
    classLevels: unknown;
  }) => {
    const levels = Array.isArray(character.classLevels) ? character.classLevels : [];
    return levels.reduce((total, entry) => {
      if (!entry || typeof entry !== 'object') return total;
      const item = entry as { className?: unknown; level?: unknown };
      return typeof item.className === 'string' && item.className.toLowerCase() === 'paladin'
        ? total + (typeof item.level === 'number' ? item.level : 0)
        : total;
    }, 0);
  },
  // #1554: the Lay on Hands pool is not exercised by these legal-action fixtures: no chips.
  layOnHandsPool: async () => null,
  divineSenseUses: async () =>
    divineSenseRemaining === null ? null : { row: { usesRemaining: divineSenseRemaining } },
}));

const { getLegalCombatActions, VERSIONED_INTENT_TYPES } =
  await import('../combat-intent-service.js');

test('all claim-based legal actions require a version', () => {
  // #1414: `inspiration` arms advantage locally and never submits an intent, so it needs
  // no version claim — like `move`, `death_save` and `end_turn`. #1233: `metamagic` arms a
  // known option the same way; the next spell cast is the intent that carries it.
  const nonClaimActions = new Set(['move', 'death_save', 'end_turn', 'inspiration', 'metamagic']);
  for (const type of LEGAL_ACTION_TYPES.filter((type) => !nonClaimActions.has(type))) {
    expect(VERSIONED_INTENT_TYPES.has(type)).toBe(true);
  }
});

describe('getLegalCombatActions', () => {
  afterEach(() => {
    profile = NO_SPELLS;
    slotRemaining = null;
    player.actionUsed = false;
    player.bonusActionUsed = false;
    player.status.currentHp = 20;
    featureUses = { secondWind: null, actionSurge: null };
    divineSenseRemaining = 1;
    hasInspiration = false;
    inspirationReadThrows = false;
    player.characterClass = 'Paladin';
    player.characterLevel = 6;
    player.characterClassLevels = [{ className: 'Paladin', level: 6 }];
    slotRemaining = null;
    healingConsumables = [
      { id: 'potion-1', name: 'Potion of Healing', healingDice: '2d4+2' },
      { id: 'potion-2', name: 'Potion of Greater Healing', healingDice: '4d4+4' },
    ];
    monster.isActive = true;
    // #1148: a test that kills the monster must not leak 0 HP (or a longer
    // participant list) into the tests after it.
    monster.status.currentHp = 27;
    participants = [player, monster];
    equippedWeapons = [
      {
        id: 'quarterstaff',
        name: 'Quarterstaff',
        damageDice: '1d6',
        damageType: 'bludgeoning',
        normalRange: 5,
        magicBonus: 1,
        finesse: false,
        ranged: false,
        proficient: true,
      },
    ];
    map.entities[0].x = 6;
    map.entities[0].y = 6;
    map.entities[0].movementRemaining = 0;
    map.entities[1].x = 8;
    map.entities[1].y = 8;
  });

  test('offers the carried melee weapon at range with a move-closer hint', async () => {
    map.entities[0].x = 0;
    map.entities[0].y = 0;
    map.entities[0].movementRemaining = 30;
    map.entities[1].x = 6;
    map.entities[1].y = 0;

    const result = await getLegalCombatActions('encounter-1', 'user-1');

    expect(result.actions).toContainEqual(
      expect.objectContaining({
        type: 'attack',
        label: 'Attack with Quarterstaff (move closer first)',
        targetIds: ['monster-1'],
      }),
    );
  });

  test('does not offer move-closer-first when no movement remains (#259)', async () => {
    // The 15 ft loop: with no movement left the engine answers every "(move closer first)"
    // attempt with the identical "no attack was rolled", and the non-spending movement_only
    // never advances the turn. The option is not offered instead.
    map.entities[0].x = 0;
    map.entities[0].y = 0;
    map.entities[0].movementRemaining = 0;
    map.entities[1].x = 3;
    map.entities[1].y = 0;

    const result = await getLegalCombatActions('encounter-1', 'user-1');
    const labels = result.actions.map((action) => action.label);

    expect(labels).not.toContain('Attack with Quarterstaff (move closer first)');
    // The turn is not a dead end: Dash, Dodge and End turn are still offered.
    expect(labels).toContain('Dash');
    expect(labels).toContain('End turn');
  });

  test('plans Move toward the nearest hostile without spending the Action', async () => {
    map.entities[0].x = 0;
    map.entities[0].y = 0;
    map.entities[0].movementRemaining = 30;
    map.entities[1].x = 8;
    map.entities[1].y = 0;

    const result = await getLegalCombatActions('encounter-1', 'user-1');
    expect(result.actions).toContainEqual(expect.objectContaining({ type: 'move', x: 6, y: 0 }));
    expect(player.actionUsed).toBe(false);
  });

  test('does not offer a no-op Move when the nearest hostile is already in reach', async () => {
    map.entities[0].x = 0;
    map.entities[0].y = 0;
    map.entities[0].movementRemaining = 30;
    map.entities[1].x = 1;
    map.entities[1].y = 0;

    const result = await getLegalCombatActions('encounter-1', 'user-1');

    expect(result.actions.some((action) => action.type === 'move')).toBe(false);
  });

  test('does not offer Move when there is no hostile on the map', async () => {
    monster.isActive = false;
    map.entities[0].movementRemaining = 30;

    const result = await getLegalCombatActions('encounter-1', 'user-1');

    expect(result.actions.some((action) => action.type === 'move')).toBe(false);
  });

  test('offers every carried weapon, including a custom and a ranged profile', async () => {
    equippedWeapons = [
      equippedWeapons[0],
      {
        id: 'custom-moonblade',
        name: 'Moonblade',
        damageDice: '1d8',
        damageType: 'radiant',
        normalRange: 5,
        magicBonus: 0,
        finesse: true,
        ranged: false,
        proficient: true,
      },
      {
        id: 'longbow',
        name: 'Longbow',
        damageDice: '1d8',
        damageType: 'piercing',
        normalRange: 150,
        longRange: 600,
        magicBonus: 0,
        finesse: false,
        ranged: true,
        rangedWeapon: true,
        proficient: true,
      },
    ];
    map.entities[0].x = 0;
    map.entities[0].y = 0;
    map.entities[0].movementRemaining = 30;
    map.entities[1].x = 6;
    map.entities[1].y = 0;

    const result = await getLegalCombatActions('encounter-1', 'user-1');
    const attacks = result.actions.filter((action) => action.type === 'attack');

    // The first one is a plain press on Attack. At 30 feet it is the bow, as for a typed "I attack".
    expect(attacks.map((action) => action.label)).toEqual([
      'Attack with Longbow',
      'Attack with Quarterstaff (move closer first)',
      'Attack with Moonblade (move closer first)',
    ]);

    // #2396: beside the target the first one is not the bow, also when the bow is the first row.
    equippedWeapons = [equippedWeapons[2], equippedWeapons[0], equippedWeapons[1]];
    map.entities[1].x = 1;
    const beside = await getLegalCombatActions('encounter-1', 'user-1');
    expect(
      beside.actions.filter((action) => action.type === 'attack').map((action) => action.label),
    ).toEqual(['Attack with Quarterstaff', 'Attack with Longbow', 'Attack with Moonblade']);

    // At 30 feet a handaxe flies with disadvantage: the better weapon walks up instead.
    const handaxe = {
      ...{ ...equippedWeapons[0], id: 'handaxe', name: 'Handaxe', normalRange: 20, longRange: 60 },
      ...{ rangedWeapon: false, meleeWeapon: true },
    };
    equippedWeapons = [equippedWeapons[1], handaxe];
    map.entities[1].x = 6;
    const far = await getLegalCombatActions('encounter-1', 'user-1');
    expect(
      far.actions.filter((action) => action.type === 'attack').map((action) => action.label),
    ).toEqual(['Attack with Quarterstaff (move closer first)', 'Attack with Handaxe']);
  });

  test('does not offer Move after a full-speed entry approach reaches zero', async () => {
    const result = await getLegalCombatActions('encounter-1', 'user-1');

    expect(result.actions.some((action) => action.type === 'move')).toBe(false);
    expect(result.actions).toContainEqual({ type: 'end_turn', label: 'End turn' });
    // #259: the spent approach also removes the "(move closer first)" attack — offering it
    // would loop "no attack was rolled" with the turn never advancing.
    expect(
      result.actions.some(
        (action) => action.type === 'attack' && String(action.label).includes('move closer first'),
      ),
    ).toBe(false);
  });

  test("suggests one cast per spell on the character's own list, never one they lack (#2343 A3)", async () => {
    profile = APPRENTICE_PROFILE;

    const result = await getLegalCombatActions('encounter-1', 'user-1');
    const labels = result.actions.map((action) => action.label);

    expect(result.actions.filter((action) => action.type === 'spell' && !action.narrated)).toEqual([
      // #1227: save, auto-hit and area chips carry their targets too: the client commits them
      // to the engine instead of sending the label to the DM.
      {
        type: 'spell',
        label: 'Cast Acid Splash',
        spellId: 'acid-splash',
        targetIds: ['monster-1'],
      },
      {
        type: 'spell',
        label: 'Cast Chill Touch',
        spellId: 'chill-touch',
        // #2581: attack-roll spell chips are attack-shaped — they carry their targets so the
        // client can run the declare → dialog → commit pipeline itself instead of sending
        // chat text for the DM to declare.
        targetIds: ['monster-1'],
      },
      // #2271: a self spell names no target; the chip casts it on the hero.
      {
        type: 'spell',
        label: 'Cast Dancing Lights',
        spellId: 'dancing-lights',
        groupTargetIds: ['player-1'],
      },
      {
        type: 'spell',
        label: 'Cast Burning Hands',
        spellId: 'burning-hands',
        targetIds: ['monster-1'],
      },
    ]);
    expect(result.actions.filter((action) => action.type === 'spell' && action.narrated)).toEqual([
      {
        type: 'spell',
        label: 'Alarm',
        spellId: 'alarm',
        narrated: true,
        refusal: 'It takes 1 minute to cast, too long for a fight.',
      },
      {
        type: 'spell',
        label: 'Charm Person',
        spellId: 'charm-person',
        narrated: true,
        refusal: 'It has no rule in a fight yet.',
      },
      {
        type: 'spell',
        label: 'Color Spray',
        spellId: 'color-spray',
        narrated: true,
        refusal: 'It has no rule in a fight yet.',
      },
    ]);
    expect(labels).not.toContain('Cast a prepared spell');
    expect(labels).not.toContain('Cast Fire Bolt');
  });

  test('offers no cast to a character with no combat spell on their list', async () => {
    const result = await getLegalCombatActions('encounter-1', 'user-1');

    expect(result.actions.some((action) => action.type === 'spell')).toBe(false);
  });

  // #1185: Melf's Acid Arrow is a prepared leveled attack spell. While a 2nd-level slot
  // remains it is offered as an attack-shaped chip (the client runs the declare → dialog →
  // commit pipeline from it); with no 2nd-level slot it is not offered at all — not even
  // as a narrated row, since the engine does resolve it. A cantrip is never slot-gated.
  test('offers a prepared leveled attack spell as an attack-shaped chip while its slot remains (#1185)', async () => {
    profile = { ...APPRENTICE_PROFILE, level: 3, spellIds: ['fire-bolt', 'acid-arrow'] };
    slotRemaining = new Map([
      [1, 4],
      [2, 2],
    ]);

    const result = await getLegalCombatActions('encounter-1', 'user-1');

    expect(result.actions.filter((action) => action.type === 'spell')).toEqual([
      {
        type: 'spell',
        label: 'Cast Fire Bolt',
        spellId: 'fire-bolt',
        targetIds: ['monster-1'],
      },
      {
        type: 'spell',
        label: 'Cast Acid Arrow',
        spellId: 'acid-arrow',
        targetIds: ['monster-1'],
        // #1206: the chip names the slot it spends.
        slotLevel: 2,
      },
    ]);
  });

  test('withholds a leveled attack spell with no slot of its level or higher left, and keeps the cantrip (#1185, #1206)', async () => {
    profile = { ...APPRENTICE_PROFILE, level: 3, spellIds: ['fire-bolt', 'acid-arrow'] };
    slotRemaining = new Map([
      [1, 4],
      [2, 0],
    ]);

    const result = await getLegalCombatActions('encounter-1', 'user-1');

    expect(result.actions.filter((action) => action.type === 'spell')).toEqual([
      {
        type: 'spell',
        label: 'Cast Fire Bolt',
        spellId: 'fire-bolt',
        targetIds: ['monster-1'],
      },
    ]);
    expect(
      result.actions.some((action) => action.type === 'spell' && action.spellId === 'acid-arrow'),
    ).toBe(false);
  });

  // #1206: a leveled spell can be cast with any slot of its level or higher. With the 1st-level
  // slots spent and 2nd-level slots left, Burning Hands is offered and names the 2nd-level slot
  // it spends — in the label too, since a save spell's chip reaches the DM as its label.
  test('offers Burning Hands with a 2nd-level slot when no 1st-level slot remains (#1206)', async () => {
    profile = { ...APPRENTICE_PROFILE, level: 3, spellIds: ['burning-hands'] };
    slotRemaining = new Map([
      [1, 0],
      [2, 2],
    ]);

    const result = await getLegalCombatActions('encounter-1', 'user-1');

    expect(result.actions.filter((action) => action.type === 'spell')).toEqual([
      {
        type: 'spell',
        label: 'Cast Burning Hands (2nd-level slot)',
        spellId: 'burning-hands',
        slotLevel: 2,
        targetIds: ['monster-1'],
      },
    ]);
  });

  test('names the lowest remaining slot at or above the spell level (#1206)', async () => {
    profile = { ...APPRENTICE_PROFILE, level: 5, spellIds: ['burning-hands', 'acid-arrow'] };
    slotRemaining = new Map([
      [1, 1],
      [2, 0],
      [3, 2],
    ]);

    const result = await getLegalCombatActions('encounter-1', 'user-1');

    expect(result.actions.filter((action) => action.type === 'spell')).toEqual([
      {
        type: 'spell',
        label: 'Cast Burning Hands',
        spellId: 'burning-hands',
        slotLevel: 1,
        targetIds: ['monster-1'],
      },
      {
        type: 'spell',
        label: 'Cast Acid Arrow (3rd-level slot)',
        spellId: 'acid-arrow',
        targetIds: ['monster-1'],
        slotLevel: 3,
      },
    ]);
  });

  test('withholds a leveled spell when only lower-level slots remain (#1206)', async () => {
    profile = { ...APPRENTICE_PROFILE, level: 3, spellIds: ['acid-arrow'] };
    slotRemaining = new Map([
      [1, 4],
      [2, 0],
      [3, 0],
    ]);

    const result = await getLegalCombatActions('encounter-1', 'user-1');

    expect(result.actions.some((action) => action.spellId === 'acid-arrow')).toBe(false);
  });

  test('offers leveled spells ungated when the character has no slot rows (#1185)', async () => {
    profile = { ...APPRENTICE_PROFILE, level: 3, spellIds: ['acid-arrow'] };
    slotRemaining = null;

    const result = await getLegalCombatActions('encounter-1', 'user-1');

    expect(result.actions).toContainEqual({
      type: 'spell',
      label: 'Cast Acid Arrow',
      spellId: 'acid-arrow',
      targetIds: ['monster-1'],
    });
  });

  // #2580: the way out of a fight. Offered outside the Action gate on purpose — a player whose
  // Action is spent is exactly the player stuck in a fight they cannot finish — and offered only
  // on the PLAYER's turn, because a monster leaving is the DM's declaration, not a chip.
  test("offers Flee and Yield on the player's turn, naming the hostile in reach", async () => {
    map.entities[0].x = 4;
    map.entities[0].y = 4;
    map.entities[1].x = 5;
    map.entities[1].y = 4;

    const result = await getLegalCombatActions('encounter-1', 'user-1');

    expect(result.actions).toContainEqual({
      type: 'flee',
      label: 'Flee (Chiropteran Hulk attacks)',
    });
    expect(result.actions).toContainEqual({ type: 'yield', label: 'Yield' });
  });

  test('offers Flee unadorned when nothing is in reach', async () => {
    map.entities[0].x = 0;
    map.entities[0].y = 0;
    map.entities[1].x = 9;
    map.entities[1].y = 9;

    const result = await getLegalCombatActions('encounter-1', 'user-1');

    expect(result.actions).toContainEqual({ type: 'flee', label: 'Flee' });
  });

  test('warns about an adjacent ranged-only foe but respects unarmed reach', async () => {
    // The bow range does not matter. An adjacent foe can still swing unarmed.
    const melee = equippedWeapons;
    equippedWeapons = [
      {
        id: 'shortbow',
        name: 'Shortbow',
        damageDice: '1d6',
        damageType: 'piercing',
        normalRange: 80,
        longRange: 320,
        magicBonus: 0,
        finesse: false,
        ranged: true,
        proficient: true,
      },
    ];
    map.entities[0].x = 4;
    map.entities[0].y = 4;
    map.entities[1].x = 6; // 10 ft
    map.entities[1].y = 4;
    const far = await getLegalCombatActions('encounter-1', 'user-1');
    map.entities[1].x = 5; // 5 ft
    const adjacent = await getLegalCombatActions('encounter-1', 'user-1');
    equippedWeapons = melee;

    expect(far.actions).toContainEqual({ type: 'flee', label: 'Flee' });
    expect(adjacent.actions).toContainEqual({
      type: 'flee',
      label: 'Flee (Chiropteran Hulk attacks)',
    });
  });

  test('offers them to a player whose Action is already spent', async () => {
    player.actionUsed = true;

    const result = await getLegalCombatActions('encounter-1', 'user-1');

    expect(result.actions.some((action) => action.type === 'flee')).toBe(true);
  });

  test('offers neither chip on a monster’s turn', async () => {
    player.actionUsed = false;
    // The turn moves to the Hulk; restored immediately so no later case inherits it.
    monster.turnOrder = 0;
    player.turnOrder = 1;

    const result = await getLegalCombatActions('encounter-1', 'user-1');
    monster.turnOrder = 1;
    player.turnOrder = 0;

    expect(result.actions.some((action) => action.type === 'flee' || action.type === 'yield')).toBe(
      false,
    );
  });

  test('offers attacks but not other actions when an Extra Attack swing remains', async () => {
    player.actionUsed = true;
    remainingSwing = true;
    map.entities[1].x = 7;
    map.entities[1].y = 6;
    try {
      const result = await getLegalCombatActions('encounter-1', 'user-1');
      expect(result.actions.some((action) => action.type === 'attack')).toBe(true);
      expect(
        result.actions.some((action) => action.type === 'dash' || action.type === 'dodge'),
      ).toBe(false);
    } finally {
      remainingSwing = false;
    }
  });

  test('offers no cast once the action is spent', async () => {
    profile = APPRENTICE_PROFILE;
    player.actionUsed = true;

    const result = await getLegalCombatActions('encounter-1', 'user-1');

    expect(result.actions.some((action) => action.type === 'spell')).toBe(false);
  });

  // #975: the Fighter chips ride the same list. Second Wind is offered only
  // while it can resolve (a use remains, the bonus action is free, the fighter
  // is hurt — at full health the resolver refuses, so the chip is not shown);
  // Action Surge is offered while a use remains, spent Action or not.
  // #1638: Rage rides the same list. It is offered while the sheet has a use and no Rage is live.
  test('offers Rage only to a Barbarian with a use and no live Rage (#1638)', async () => {
    const paladin = {
      characterClass: player.characterClass,
      characterLevel: player.characterLevel,
      characterClassLevels: player.characterClassLevels,
    };
    player.characterClass = 'Barbarian';
    player.characterLevel = 3;
    player.characterClassLevels = [{ className: 'Barbarian', level: 3 }];
    try {
      rageOffered = true;
      const offered = await getLegalCombatActions('encounter-1', 'user-1');
      expect(offered.actions).toContainEqual({ type: 'rage', label: 'Rage' });
      rageOffered = false;
      const spent = await getLegalCombatActions('encounter-1', 'user-1');
      expect(spent.actions.some((action) => action.type === 'rage')).toBe(false);
    } finally {
      Object.assign(player, paladin);
    }
  });

  test('offers Second Wind only when hurt with the bonus action free; Action Surge while a use remains (#975)', async () => {
    featureUses = { secondWind: 1, actionSurge: 1 };
    player.status.currentHp = 9;

    const hurt = await getLegalCombatActions('encounter-1', 'user-1');
    expect(hurt.actions).toContainEqual({ type: 'second_wind', label: 'Second Wind' });
    expect(hurt.actions).toContainEqual({ type: 'action_surge', label: 'Action Surge' });

    player.status.currentHp = 20;
    const full = await getLegalCombatActions('encounter-1', 'user-1');
    expect(full.actions.some((action) => action.type === 'second_wind')).toBe(false);
    expect(full.actions.some((action) => action.type === 'action_surge')).toBe(true);

    player.status.currentHp = 9;
    player.bonusActionUsed = true;
    const bonusSpent = await getLegalCombatActions('encounter-1', 'user-1');
    expect(bonusSpent.actions.some((action) => action.type === 'second_wind')).toBe(false);
    expect(bonusSpent.actions.some((action) => action.type === 'action_surge')).toBe(true);

    featureUses = { secondWind: 0, actionSurge: 0 };
    player.bonusActionUsed = false;
    const spent = await getLegalCombatActions('encounter-1', 'user-1');
    expect(spent.actions.some((action) => action.type === 'second_wind')).toBe(false);
    expect(spent.actions.some((action) => action.type === 'action_surge')).toBe(false);
  });

  test('offers Divine Sense only to a paladin with uses and a free Action (#1276)', async () => {
    const offered = await getLegalCombatActions('encounter-1', 'user-1');
    expect(offered.actions).toContainEqual({ type: 'divine_sense', label: 'Divine Sense' });

    player.characterClass = 'Fighter';
    player.characterLevel = 6;
    player.characterClassLevels = [{ className: 'Fighter', level: 6 }];
    const nonPaladin = await getLegalCombatActions('encounter-1', 'user-1');
    expect(nonPaladin.actions.some((action) => action.type === 'divine_sense')).toBe(false);

    player.characterClass = 'Paladin';
    player.characterClassLevels = [{ className: 'Paladin', level: 6 }];
    divineSenseRemaining = 0;
    const exhausted = await getLegalCombatActions('encounter-1', 'user-1');
    expect(exhausted.actions.some((action) => action.type === 'divine_sense')).toBe(false);

    divineSenseRemaining = 1;
    player.actionUsed = true;
    const actionSpent = await getLegalCombatActions('encounter-1', 'user-1');
    expect(actionSpent.actions.some((action) => action.type === 'divine_sense')).toBe(false);

    player.actionUsed = false;
    player.characterClass = 'Fighter';
    player.characterClassLevels = [
      { className: 'Fighter', level: 5 },
      { className: 'Paladin', level: 1 },
    ];
    const multiclass = await getLegalCombatActions('encounter-1', 'user-1');
    expect(multiclass.actions).toContainEqual({ type: 'divine_sense', label: 'Divine Sense' });
  });

  test('offers Inspiration when the character has it, even with the Action spent (#1414)', async () => {
    hasInspiration = true;
    const offered = await getLegalCombatActions('encounter-1', 'user-1');
    expect(offered.actions).toContainEqual({
      type: 'inspiration',
      label: 'Spend Inspiration — advantage on your next roll',
    });

    // Inspiration is not an action in 5e: a spent Action does not take it away.
    player.actionUsed = true;
    const actionSpent = await getLegalCombatActions('encounter-1', 'user-1');
    expect(actionSpent.actions).toContainEqual({
      type: 'inspiration',
      label: 'Spend Inspiration — advantage on your next roll',
    });
  });

  test('offers no Inspiration without the flag, or on a monster’s turn (#1414)', async () => {
    hasInspiration = false;
    const none = await getLegalCombatActions('encounter-1', 'user-1');
    expect(none.actions.some((action) => action.type === 'inspiration')).toBe(false);

    hasInspiration = true;
    monster.turnOrder = 0;
    player.turnOrder = 1;
    const monsterTurn = await getLegalCombatActions('encounter-1', 'user-1');
    monster.turnOrder = 1;
    player.turnOrder = 0;
    expect(monsterTurn.actions.some((action) => action.type === 'inspiration')).toBe(false);
  });

  test('still returns the legal actions when the character read throws — the offering fails closed, not the request (#1414 round 4)', async () => {
    // Mocked-route tests run with an empty db object, so the character read throws
    // (player-spell-turn-real-resolver.test.ts: the legal-actions route 500'd). The
    // offering must not take the whole response down with it.
    inspirationReadThrows = true;
    const offered = await getLegalCombatActions('encounter-1', 'user-1');
    expect(offered.actions.some((action) => action.type === 'inspiration')).toBe(false);
    expect(offered.actions.length).toBeGreaterThan(0);
  });

  // #1362: Divine Smite is a choice declared with a melee weapon attack, before the roll.
  // Each test puts the monster adjacent to the player so the quarterstaff can hit it now.
  const placeMonsterAdjacent = () => {
    map.entities[0].x = 6;
    map.entities[0].y = 6;
    map.entities[0].movementRemaining = 0;
    map.entities[1].x = 6;
    map.entities[1].y = 7;
  };
  // 'divine_smite' is not in LEGAL_ACTION_TYPES yet (see combat-intent-service.ts), so the
  // helper reads it as a plain record.
  const smiteActions = (actions: Array<Record<string, unknown>>): Array<Record<string, unknown>> =>
    actions.filter((action) => action.type === 'divine_smite');

  test('offers one Divine Smite per slot level a Paladin has after a melee attack (#1362)', async () => {
    placeMonsterAdjacent();
    slotRemaining = new Map([
      [1, 2],
      [2, 1],
      [3, 0],
    ]);

    const result = await getLegalCombatActions('encounter-1', 'user-1');
    const smites = smiteActions(result.actions);

    expect(smites).toEqual([
      {
        type: 'divine_smite',
        label: 'Attack with Quarterstaff and Divine Smite 2d8 (level 1 slot)',
        weaponId: 'quarterstaff',
        targetIds: ['monster-1'],
        slotLevel: 1,
        smiteDice: 2,
      },
      {
        type: 'divine_smite',
        label: 'Attack with Quarterstaff and Divine Smite 3d8 (level 2 slot)',
        weaponId: 'quarterstaff',
        targetIds: ['monster-1'],
        slotLevel: 2,
        smiteDice: 3,
      },
    ]);
    // The plain attack is still offered beside the Smite choice.
    expect(result.actions).toContainEqual(
      expect.objectContaining({ type: 'attack', weaponId: 'quarterstaff' }),
    );
  });

  test('offers no Divine Smite to a non-Paladin or with every slot spent (#1362)', async () => {
    placeMonsterAdjacent();
    slotRemaining = new Map([[1, 3]]);
    player.characterClass = 'Fighter';
    player.characterClassLevels = [{ className: 'Fighter', level: 6 }];
    const fighter = await getLegalCombatActions('encounter-1', 'user-1');
    expect(smiteActions(fighter.actions)).toEqual([]);

    player.characterClass = 'Paladin';
    player.characterClassLevels = [{ className: 'Paladin', level: 6 }];
    slotRemaining = new Map([
      [1, 0],
      [2, 0],
    ]);
    const exhausted = await getLegalCombatActions('encounter-1', 'user-1');
    expect(smiteActions(exhausted.actions)).toEqual([]);
  });

  test('a premade Paladin with no slot rows is offered its class-granted slots (#1362)', async () => {
    // The live symptom: a level-3 premade with 3/3 level-1 slots and no seeded
    // character_spell_slots rows. remainingSpellSlots returns null here; the slots come from
    // class progression, as ensureSpellSlotRow seeds them when the attack runs.
    placeMonsterAdjacent();
    slotRemaining = null;
    const savedLevel = player.characterLevel;
    const savedClassLevels = player.characterClassLevels;
    player.characterLevel = 3;
    player.characterClassLevels = [{ className: 'Paladin', level: 3 }];
    try {
      const premade = await getLegalCombatActions('encounter-1', 'user-1');
      expect(smiteActions(premade.actions)).toEqual([
        {
          type: 'divine_smite',
          label: 'Attack with Quarterstaff and Divine Smite 2d8 (level 1 slot)',
          weaponId: 'quarterstaff',
          targetIds: ['monster-1'],
          slotLevel: 1,
          smiteDice: 2,
        },
      ]);
    } finally {
      player.characterLevel = savedLevel;
      player.characterClassLevels = savedClassLevels;
    }
  });

  test('a stored row at zero hides its level even when class progression grants it (#1362)', async () => {
    // Rows win over derivation: a level-1 row with nothing left is not re-offered from the class
    // table, because the attack path reads the same row and would refuse it.
    placeMonsterAdjacent();
    slotRemaining = new Map([[1, 0]]);
    const savedLevel = player.characterLevel;
    const savedClassLevels = player.characterClassLevels;
    player.characterLevel = 3;
    player.characterClassLevels = [{ className: 'Paladin', level: 3 }];
    try {
      const spent = await getLegalCombatActions('encounter-1', 'user-1');
      expect(smiteActions(spent.actions)).toEqual([]);
    } finally {
      player.characterLevel = savedLevel;
      player.characterClassLevels = savedClassLevels;
    }
  });

  test('offers no Divine Smite once the Action is spent, by a hit or a miss (#1362)', async () => {
    // A roll is not in the legal-actions read. A miss and a hit both spend the Action, so the
    // Smite choice ends with the attack: nothing is offered after either.
    placeMonsterAdjacent();
    slotRemaining = new Map([[1, 2]]);
    player.actionUsed = true;

    const result = await getLegalCombatActions('encounter-1', 'user-1');

    expect(smiteActions(result.actions)).toEqual([]);
  });

  test('offers no Divine Smite without a melee weapon in reach (#1362)', async () => {
    slotRemaining = new Map([[1, 2]]);
    // Out of reach: the monster is two squares away and the quarterstaff reaches one.
    placeMonsterAdjacent();
    map.entities[1].x = 8;
    map.entities[1].y = 8;
    const outOfReach = await getLegalCombatActions('encounter-1', 'user-1');
    expect(smiteActions(outOfReach.actions)).toEqual([]);

    // Ranged only: a Smite needs a melee weapon attack.
    placeMonsterAdjacent();
    const savedWeapons = equippedWeapons;
    equippedWeapons = [{ ...savedWeapons[0], id: 'shortbow', name: 'Shortbow', ranged: true }];
    try {
      const ranged = await getLegalCombatActions('encounter-1', 'user-1');
      expect(smiteActions(ranged.actions)).toEqual([]);
    } finally {
      equippedWeapons = savedWeapons;
    }
  });

  // #1148: weapon targets already skipped the dead (#314 CB-074); attack-roll
  // spell targets filtered only on `isActive` and side, so a Cast chip listed a
  // dead creature. With one dead monster and one live one, neither a weapon
  // chip nor a spell chip may name the dead one, and the spell chip must still
  // name the live one (a filter that dropped everything would pass the
  // negatives and still be wrong).
  test('offers a dead monster as neither a weapon target nor a spell target (#1148)', async () => {
    profile = APPRENTICE_PROFILE;
    monster.status.currentHp = 0;
    participants = [player, monster, liveMonster];

    const result = await getLegalCombatActions('encounter-1', 'user-1');

    const targetIdsOf = (action: unknown): string[] => {
      const ids = (action as { targetIds?: unknown }).targetIds;
      return Array.isArray(ids) ? (ids as string[]) : [];
    };
    const spellTargets = result.actions
      .filter((action) => action.type === 'spell')
      .flatMap((action) => targetIdsOf(action));
    expect(spellTargets).toContain('monster-2');
    expect(spellTargets).not.toContain('monster-1');
    const attackTargets = result.actions
      .filter((action) => action.type === 'attack')
      .flatMap((action) => targetIdsOf(action));
    expect(attackTargets).not.toContain('monster-1');
    // Self-review F3: the weapon half is not negative-only — the live monster
    // still gets a weapon chip even with no tactical-map entity (the weapon
    // path tolerates a missing entity via its geometry-undefined branch).
    expect(attackTargets).toContain('monster-2');
  });

  // #1147: one Use chip per healing consumable on the sheet, while the Action is
  // free — and, mirroring Second Wind, only while hurt: at full health the
  // resolver refuses before spending anything, so the chip is not shown.
  test('offers one Use chip per healing consumable while hurt with the Action free (#1147)', async () => {
    player.status.currentHp = 9;

    const result = await getLegalCombatActions('encounter-1', 'user-1');
    const uses = result.actions.filter((action) => action.type === 'use_item');

    expect(uses).toEqual([
      { type: 'use_item', label: 'Use Potion of Healing', itemId: 'potion-1' },
      { type: 'use_item', label: 'Use Potion of Greater Healing', itemId: 'potion-2' },
    ]);
  });

  test('offers no Use chip at full health, once the Action is spent, or with no healing consumable (#1147)', async () => {
    const full = await getLegalCombatActions('encounter-1', 'user-1');
    expect(full.actions.some((action) => action.type === 'use_item')).toBe(false);

    player.status.currentHp = 9;
    player.actionUsed = true;
    const spent = await getLegalCombatActions('encounter-1', 'user-1');
    expect(spent.actions.some((action) => action.type === 'use_item')).toBe(false);

    player.actionUsed = false;
    healingConsumables = [];
    const none = await getLegalCombatActions('encounter-1', 'user-1');
    expect(none.actions.some((action) => action.type === 'use_item')).toBe(false);
  });

  test('#1642 Reckless chip for a thrown melee weapon', async () => {
    const saved = {
      class: player.characterClass,
      level: player.characterLevel,
      levels: player.characterClassLevels,
      weapons: equippedWeapons,
      monsterX: map.entities[1].x,
    };
    player.characterClass = 'Barbarian';
    player.characterLevel = 2;
    player.characterClassLevels = [{ className: 'Barbarian', level: 2 }];
    equippedWeapons = [
      {
        id: 'handaxe',
        name: 'Handaxe',
        damageDice: '1d6',
        damageType: 'slashing',
        normalRange: 20,
        longRange: 60,
        magicBonus: 0,
        finesse: false,
        ranged: true,
        proficient: true,
        meleeWeapon: true,
      },
    ];
    map.entities[1].x = 7; // 5 ft away
    map.entities[1].y = 6;
    const near = await getLegalCombatActions('encounter-1', 'user-1');
    const chip = near.actions.find(
      (a: any) => a.type === 'reckless_attack' && a.label === 'Reckless Attack with Handaxe',
    );
    expect(chip).toBeDefined();
    expect(chip!.targetIds).toContain('monster-1');
    // 20 ft away: not in targetIds
    map.entities[1].x = 10; // 20 ft away
    const far = await getLegalCombatActions('encounter-1', 'user-1');
    const farChip = far.actions.find(
      (a: any) => a.type === 'reckless_attack' && a.label === 'Reckless Attack with Handaxe',
    );
    expect(farChip?.targetIds ?? []).not.toContain('monster-1');
    // restore
    Object.assign(player, {
      characterClass: saved.class,
      characterLevel: saved.level,
      characterClassLevels: saved.levels,
    });
    equippedWeapons = saved.weapons;
    map.entities[1].x = saved.monsterX;
  });
});

describe('#1635 Grapple, Shove and Hide chips', () => {
  test('a player with an unused action gets Grapple/Shove <goblin> chips and a Hide chip, each with a numeric checkModifier', async () => {
    const goblin = {
      id: 'goblin-1',
      name: 'Goblin',
      participantType: 'monster',
      isActive: true,
      actionUsed: false,
      bonusActionUsed: false,
      armorClass: 12,
      encounterId: 'encounter-1',
      turnOrder: 1,
      maxHp: 10,
      status: { currentHp: 10, isConscious: true },
    };
    const savedParticipants = participants;
    const savedActionUsed = player.actionUsed;
    const savedTurnOrder = player.turnOrder;
    participants = [player, goblin];
    player.actionUsed = false;
    player.turnOrder = 0;
    try {
      const result = await getLegalCombatActions('encounter-1', 'user-1');
      const checks = result.actions.filter((action) => action.type === 'check');
      expect(checks).toContainEqual(
        expect.objectContaining({
          type: 'check',
          checkKind: 'grapple',
          targetId: 'goblin-1',
          label: 'Grapple Goblin',
        }),
      );
      expect(checks).toContainEqual(
        expect.objectContaining({
          type: 'check',
          checkKind: 'shove',
          shoveOutcome: 'prone',
          targetId: 'goblin-1',
          label: 'Shove: knock prone (Goblin)',
        }),
      );
      expect(checks).toContainEqual(
        expect.objectContaining({
          type: 'check',
          checkKind: 'shove',
          shoveOutcome: 'push',
          targetId: 'goblin-1',
          label: 'Shove: push 5 ft (Goblin)',
        }),
      );
      expect(checks).toContainEqual(
        expect.objectContaining({ type: 'check', checkKind: 'hide', label: 'Hide' }),
      );
      for (const check of checks) expect(typeof check.checkModifier).toBe('number');
    } finally {
      participants = savedParticipants;
      player.actionUsed = savedActionUsed;
      player.turnOrder = savedTurnOrder;
    }
  });

  test('a player whose action is used gets no check chips', async () => {
    const goblin = {
      id: 'goblin-1',
      name: 'Goblin',
      participantType: 'monster',
      isActive: true,
      actionUsed: false,
      bonusActionUsed: false,
      armorClass: 12,
      encounterId: 'encounter-1',
      turnOrder: 1,
      maxHp: 10,
      status: { currentHp: 10, isConscious: true },
    };
    const savedParticipants = participants;
    const savedActionUsed = player.actionUsed;
    participants = [player, goblin];
    player.actionUsed = true;
    player.turnOrder = 0;
    try {
      const result = await getLegalCombatActions('encounter-1', 'user-1');
      expect(result.actions.filter((action) => action.type === 'check')).toEqual([]);
    } finally {
      participants = savedParticipants;
      player.actionUsed = savedActionUsed;
    }
  });

  test('a monster actor gets no check chips', async () => {
    const savedParticipants = participants;
    const savedTurnOrder = player.turnOrder;
    participants = [monster];
    player.turnOrder = 99;
    try {
      const result = await getLegalCombatActions('encounter-1', 'user-1');
      expect(result.actions.filter((action) => action.type === 'check')).toEqual([]);
    } finally {
      participants = savedParticipants;
      player.turnOrder = savedTurnOrder;
    }
  });

  test('a huge target gets no grapple/shove chip but Hide is still offered', async () => {
    const goblin = {
      id: 'goblin-1',
      name: 'Goblin',
      participantType: 'monster',
      isActive: true,
      actionUsed: false,
      bonusActionUsed: false,
      armorClass: 12,
      encounterId: 'encounter-1',
      turnOrder: 1,
      maxHp: 10,
      status: { currentHp: 10, isConscious: true },
    };
    const savedParticipants = participants;
    const savedActionUsed = player.actionUsed;
    const savedTurnOrder = player.turnOrder;
    const savedEntities = map.entities.slice();
    map.entities = map.entities.filter((entity) => entity.id !== 'goblin-1');
    map.entities.push({
      id: 'goblin-1',
      name: 'Goblin',
      x: 8,
      y: 8,
      size: 'huge',
      type: 'monster',
      speedFeet: 10,
      movementRemaining: 10,
    } as unknown as (typeof map.entities)[number]);
    participants = [player, goblin];
    player.actionUsed = false;
    player.turnOrder = 0;
    try {
      const result = await getLegalCombatActions('encounter-1', 'user-1');
      const checks = result.actions.filter((action) => action.type === 'check');
      expect(
        checks.some((action) => action.checkKind === 'grapple' && action.targetId === 'goblin-1'),
      ).toBe(false);
      expect(
        checks.some((action) => action.checkKind === 'shove' && action.targetId === 'goblin-1'),
      ).toBe(false);
      expect(checks).toContainEqual(
        expect.objectContaining({ type: 'check', checkKind: 'hide', label: 'Hide' }),
      );
    } finally {
      participants = savedParticipants;
      player.actionUsed = savedActionUsed;
      player.turnOrder = savedTurnOrder;
      map.entities = savedEntities;
    }
  });

  test('reach: adjacent goblin gets grapple and both shove chips; a goblin 30 ft away gets none', async () => {
    const goblinA = {
      id: 'goblin-a',
      name: 'Goblin A',
      participantType: 'monster',
      isActive: true,
      actionUsed: false,
      bonusActionUsed: false,
      armorClass: 12,
      encounterId: 'encounter-1',
      turnOrder: 1,
      maxHp: 10,
      status: { currentHp: 10, isConscious: true },
    };
    const goblinB = {
      id: 'goblin-b',
      name: 'Goblin B',
      participantType: 'monster',
      isActive: true,
      actionUsed: false,
      bonusActionUsed: false,
      armorClass: 12,
      encounterId: 'encounter-1',
      turnOrder: 2,
      maxHp: 10,
      status: { currentHp: 10, isConscious: true },
    };
    const savedParticipants = participants;
    const savedActionUsed = player.actionUsed;
    const savedTurnOrder = player.turnOrder;
    const savedEntities = map.entities.slice();
    map.entities = [
      {
        id: 'player-1',
        name: 'The Veteran',
        x: 4,
        y: 4,
        size: 'medium',
        type: 'pc',
        speedFeet: 30,
        movementRemaining: 0,
      },
      {
        id: 'goblin-a',
        name: 'Goblin A',
        x: 5,
        y: 4,
        size: 'medium',
        type: 'monster',
        speedFeet: 10,
        movementRemaining: 10,
      },
      {
        id: 'goblin-b',
        name: 'Goblin B',
        x: 10,
        y: 4,
        size: 'medium',
        type: 'monster',
        speedFeet: 10,
        movementRemaining: 10,
      },
    ] as unknown as typeof map.entities;
    participants = [player, goblinA, goblinB];
    player.actionUsed = false;
    player.turnOrder = 0;
    try {
      const result = await getLegalCombatActions('encounter-1', 'user-1');
      const checks = result.actions.filter((action) => action.type === 'check');
      expect(checks).toContainEqual(
        expect.objectContaining({
          type: 'check',
          checkKind: 'grapple',
          targetId: 'goblin-a',
        }),
      );
      expect(checks).toContainEqual(
        expect.objectContaining({
          type: 'check',
          checkKind: 'shove',
          shoveOutcome: 'prone',
          targetId: 'goblin-a',
          label: 'Shove: knock prone (Goblin A)',
        }),
      );
      expect(checks).toContainEqual(
        expect.objectContaining({
          type: 'check',
          checkKind: 'shove',
          shoveOutcome: 'push',
          targetId: 'goblin-a',
          label: 'Shove: push 5 ft (Goblin A)',
        }),
      );
      expect(
        checks.some(
          (action) =>
            action.targetId === 'goblin-b' &&
            (action.checkKind === 'grapple' || action.checkKind === 'shove'),
        ),
      ).toBe(false);
    } finally {
      participants = savedParticipants;
      player.actionUsed = savedActionUsed;
      player.turnOrder = savedTurnOrder;
      map.entities = savedEntities;
    }
  });

  test('with no map (missing positions) chips are still offered', async () => {
    const goblin = {
      id: 'goblin-1',
      name: 'Goblin',
      participantType: 'monster',
      isActive: true,
      actionUsed: false,
      bonusActionUsed: false,
      armorClass: 12,
      encounterId: 'encounter-1',
      turnOrder: 1,
      maxHp: 10,
      status: { currentHp: 10, isConscious: true },
    };
    const savedParticipants = participants;
    const savedActionUsed = player.actionUsed;
    const savedTurnOrder = player.turnOrder;
    // Rely on the missing goblin entity: distance cannot be measured, so the reach check refuses nothing.
    const savedEntities = map.entities.slice();
    map.entities = map.entities.filter((entity) => entity.id !== 'goblin-1');
    participants = [player, goblin];
    player.actionUsed = false;
    player.turnOrder = 0;
    try {
      const result = await getLegalCombatActions('encounter-1', 'user-1');
      const checks = result.actions.filter((action) => action.type === 'check');
      expect(
        checks.some((action) => action.checkKind === 'grapple' && action.targetId === 'goblin-1'),
      ).toBe(true);
    } finally {
      participants = savedParticipants;
      player.actionUsed = savedActionUsed;
      player.turnOrder = savedTurnOrder;
      map.entities = savedEntities;
    }
  });

  test('hidden: no Hide chip, but Grapple/Shove remain', async () => {
    const goblin = {
      id: 'goblin-1',
      name: 'Goblin',
      participantType: 'monster',
      isActive: true,
      actionUsed: false,
      bonusActionUsed: false,
      armorClass: 12,
      encounterId: 'encounter-1',
      turnOrder: 1,
      maxHp: 10,
      status: { currentHp: 10, isConscious: true },
    };
    const savedParticipants = participants;
    const savedActionUsed = player.actionUsed;
    const savedTurnOrder = player.turnOrder;
    const savedHidden = isHiddenAttackerResult;
    participants = [player, goblin];
    player.actionUsed = false;
    player.turnOrder = 0;
    isHiddenAttackerResult = true;
    try {
      const result = await getLegalCombatActions('encounter-1', 'user-1');
      const checks = result.actions.filter((action) => action.type === 'check');
      expect(checks.some((action) => action.checkKind === 'hide')).toBe(false);
      expect(
        checks.some((action) => action.checkKind === 'grapple' && action.targetId === 'goblin-1'),
      ).toBe(true);
      expect(
        checks.some((action) => action.checkKind === 'shove' && action.targetId === 'goblin-1'),
      ).toBe(true);
    } finally {
      participants = savedParticipants;
      player.actionUsed = savedActionUsed;
      player.turnOrder = savedTurnOrder;
      isHiddenAttackerResult = savedHidden;
    }
  });

  test('a hidden level-2 Rogue gets Dash and Disengage Cunning Action chips but no Hide ones (#1635)', async () => {
    const savedClass = player.characterClass;
    const savedLevel = player.characterLevel;
    const savedClassLevels = player.characterClassLevels;
    const savedBonusActionUsed = player.bonusActionUsed;
    const savedHidden = isHiddenAttackerResult;
    player.characterClass = 'Rogue';
    player.characterLevel = 2;
    player.characterClassLevels = [{ className: 'Rogue', level: 2 }];
    player.bonusActionUsed = false;
    isHiddenAttackerResult = true;
    try {
      const result = await getLegalCombatActions('encounter-1', 'user-1');
      const cunning = result.actions.filter((action) => action.type === 'cunning_action');
      expect(cunning).toContainEqual(
        expect.objectContaining({
          type: 'cunning_action',
          mode: 'dash',
          label: 'Dash (Cunning Action)',
        }),
      );
      expect(cunning).toContainEqual(
        expect.objectContaining({
          type: 'cunning_action',
          mode: 'disengage',
          label: 'Disengage (Cunning Action)',
        }),
      );
      expect(cunning.some((action) => action.mode === 'hide')).toBe(false);
      const checks = result.actions.filter((action) => action.type === 'check');
      expect(checks.some((action) => action.checkKind === 'hide')).toBe(false);
    } finally {
      player.characterClass = savedClass;
      player.characterLevel = savedLevel;
      player.characterClassLevels = savedClassLevels;
      player.bonusActionUsed = savedBonusActionUsed;
      isHiddenAttackerResult = savedHidden;
    }
  });
});
