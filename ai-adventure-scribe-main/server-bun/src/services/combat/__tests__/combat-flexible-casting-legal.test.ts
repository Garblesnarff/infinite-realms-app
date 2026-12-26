import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

import { noSpellEffects, noSpellEffectStore } from '../../__tests__/fixtures/no-spell-effects.js';

import type { WeaponRuleProfile } from '../combat-rules.js';

process.env.DATABASE_URL ??= 'postgres://test.invalid/unused';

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
// #1148: the participants the mocked `getCombatState` returns. Defaults to the
// original pair; a test that needs more hands the holder a longer list.
let participants = [player, monster];
mock.module('../spell-effect-store.js', noSpellEffectStore);
mock.module('../spell-effects.js', noSpellEffects);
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
const profile: typeof APPRENTICE_PROFILE = NO_SPELLS;
const equippedWeapons: WeaponRuleProfile[] = [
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
const healingConsumables: Array<{ id: string; name: string; healingDice: string }> = [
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
const slotRemaining: Map<number, number> | null = null;

/**
 * #975: the Fighter features' tracked uses live behind `fighterFeatureUses`
 * (a sheet read). The legal-action computation is what this suite pins, so the
 * read is stubbed at its module boundary — a mutable holder, defaulting to "no
 * feature rows on the sheet", which is what every pre-#975 actor reads as. The
 * end-to-end behaviour (real rows, spends, refusals) is pinned against a real
 * database in encounter-lifecycle.real-db.test.ts.
 */
const featureUses: { secondWind: number | null; actionSurge: number | null } = {
  secondWind: null,
  actionSurge: null,
};
const divineSenseRemaining: number | null = 1;
/**
 * #1414: the Inspiration flag on the actor's character, as `CharacterService.characterHasInspiration`
 * reads it from the personality envelope. The legal-action computation is what this suite pins,
 * so the read is stubbed at its module boundary behind a mutable holder, defaulting to "no
 * inspiration" — the state every pre-#1414 actor reads as. The end-to-end behaviour (real rows,
 * spends, refusals) is pinned against a real database in limited-feature-uses.real-db.test.ts.
 */
const hasInspiration = false;
/** #1414 round 4 (CI fix): when set, the character read throws — the mocked-route shape
 * (an empty db object). The offering must fail closed, not fail the whole response. */
const inspirationReadThrows = false;
mock.module('../../character-service.js', () => ({
  CharacterService: {
    characterHasInspiration: async () => {
      if (inspirationReadThrows) throw new Error('db.query is not available');
      return hasInspiration;
    },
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

/**
 * #1233: the slot and sorcery-point ledgers behind Flexible Casting, stubbed at the module
 * boundary (resource-ledger.ts). The real reads are pinned against a real database in
 * flexible-casting.real-db.test.ts. Defaults: no pool, no slots.
 */
let sorceryPool: { max: number; remaining: number } | null = null;
let ledgerSlots = new Map<number, number>();
mock.module('../resource-ledger.js', () => ({
  spellSlotLedger: async () => ledgerSlots,
  sorceryPointsLedger: async () => sorceryPool,
  // #1233: combat-intent-service imports this too; a mock without it fails to link.
  metamagicOptionsLedger: async () => [],
}));

// #1635: the Hide chip reads the hidden mark from the session; this file has no database, so it answers 'not hidden'.
const realTurnFlags = await import('../combat-turn-flags.js');
mock.module('../combat-turn-flags.js', () => ({
  ...realTurnFlags,
  readLightAttackMark: async () => null,
  hasAttackedThisTurn: async () => false,
  isHiddenAttacker: async () => false,
}));

const { getLegalCombatActions } = await import('../combat-intent-service.js');

type FlexibleOffer = Record<string, unknown> & { type: string };
function flexibleOffers(actions: Array<{ type: string }>): FlexibleOffer[] {
  return actions.filter((action) => action.type === 'flexible_casting') as FlexibleOffer[];
}

describe('getLegalCombatActions Flexible Casting (#1233)', () => {
  beforeEach(() => {
    player.characterClass = 'Sorcerer';
    player.characterLevel = 5;
    player.characterClassLevels = [{ className: 'Sorcerer', level: 5 }];
    player.actionUsed = false;
    player.bonusActionUsed = false;
    sorceryPool = { max: 5, remaining: 2 };
    ledgerSlots = new Map([
      [1, 2],
      [2, 1],
    ]);
    participants = [player, monster];
  });

  afterEach(() => {
    sorceryPool = null;
    ledgerSlots = new Map();
    player.characterClass = 'Paladin';
    player.characterLevel = 6;
    player.characterClassLevels = [{ className: 'Paladin', level: 6 }];
    player.bonusActionUsed = false;
  });

  test('a Sorcerer with 2 points is offered a convert per slot and the creates the points pay for', async () => {
    const result = await getLegalCombatActions('encounter-1', 'user-1');
    const offers = flexibleOffers(result.actions);
    expect(
      offers
        .filter((offer) => offer.direction === 'convert')
        .map((offer) => [offer.slotLevel, offer.pointsGained]),
    ).toEqual([
      [1, 1],
      [2, 2],
    ]);
    // 2 points pays for a 1st-level slot (2 points, 2014 table) and not a 2nd (3 points).
    expect(
      offers
        .filter((offer) => offer.direction === 'create')
        .map((offer) => [offer.slotLevel, offer.pointsCost]),
    ).toEqual([[1, 2]]);
    expect(offers.every((offer) => String(offer.label).length > 0)).toBe(true);
  });

  test('with 0 points only converts are offered, never creates', async () => {
    sorceryPool = { max: 5, remaining: 0 };
    const offers = flexibleOffers((await getLegalCombatActions('encounter-1', 'user-1')).actions);
    expect(offers.filter((offer) => offer.direction === 'create')).toHaveLength(0);
    expect(offers.filter((offer) => offer.direction === 'convert')).toHaveLength(2);
  });

  test('a slot with no remaining uses is not offered as a convert', async () => {
    ledgerSlots = new Map([
      [1, 0],
      [3, 1],
    ]);
    const offers = flexibleOffers((await getLegalCombatActions('encounter-1', 'user-1')).actions);
    expect(
      offers.filter((offer) => offer.direction === 'convert').map((offer) => offer.slotLevel),
    ).toEqual([3]);
  });

  test('a full sorcery-point pool offers no convert, because a convert would gain nothing', async () => {
    sorceryPool = { max: 5, remaining: 5 };
    const offers = flexibleOffers((await getLegalCombatActions('encounter-1', 'user-1')).actions);
    expect(offers.filter((offer) => offer.direction === 'convert')).toHaveLength(0);
  });

  test('a convert near a full pool shows the points that fit, not the slot level', async () => {
    sorceryPool = { max: 5, remaining: 4 };
    ledgerSlots = new Map([
      [1, 1],
      [2, 1],
    ]);
    const offers = flexibleOffers((await getLegalCombatActions('encounter-1', 'user-1')).actions);
    expect(
      offers
        .filter((offer) => offer.direction === 'convert')
        .map((offer) => [offer.slotLevel, offer.pointsGained]),
    ).toEqual([
      [1, 1],
      [2, 1],
    ]);
  });

  test('a created slot is never offered above 5th level, however many points', async () => {
    sorceryPool = { max: 20, remaining: 100 };
    const offers = flexibleOffers((await getLegalCombatActions('encounter-1', 'user-1')).actions);
    const creates = offers
      .filter((offer) => offer.direction === 'create')
      .map((offer) => offer.slotLevel);
    expect(creates).toEqual([1, 2, 3, 4, 5]);
  });

  test('no sorcery-point pool (no sorcerer row) offers nothing', async () => {
    sorceryPool = null;
    const result = await getLegalCombatActions('encounter-1', 'user-1');
    expect(flexibleOffers(result.actions)).toHaveLength(0);
  });

  test('a Paladin with a pool is not offered Flexible Casting (not a Sorcerer)', async () => {
    player.characterClass = 'Paladin';
    const result = await getLegalCombatActions('encounter-1', 'user-1');
    expect(flexibleOffers(result.actions)).toHaveLength(0);
  });

  test('a spent bonus action offers no Flexible Casting', async () => {
    player.bonusActionUsed = true;
    const result = await getLegalCombatActions('encounter-1', 'user-1');
    expect(flexibleOffers(result.actions)).toHaveLength(0);
  });
});
