/* eslint-disable max-lines */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { db } from '../../../../db/client';
import monsterCatalog from '../../../../src/data/srd/monsters.json' with { type: 'json' };
import { formatCombatEngineParts } from '../../../../shared/combat-outcome-transcript';
import { engineCardDamageText } from '../../../../shared/engine-result-card';
import { NotFoundError } from '../../lib/errors.js';
import { parseSrdActions, resolveMonsterAttackProfile } from '../combat/monster-attack-profile.js';
import { CombatAttackService } from '../combat-attack-service.js';
import type { AttackRollInput } from '../../types/combat.js';
import { CombatHPService } from '../combat-hp-service.js';
import { CombatInitiativeService } from '../combat-initiative-service.js';

vi.mock('../combat/next-attack-store.js', () => ({
  NEXT_ATTACK_KEY: 'nextAttackMarks',
  readNextAttackMarks: async () => ({ advantage: null, disadvantage: null }),
  markNextAttack: async () => {},
  clearNextAttackMarks: async () => {},
}));
vi.mock('../combat/combat-turn-flags.js', async (importOriginal) => ({
  ...((await importOriginal()) as object),
  isReckless: vi.fn(async () => false),
  isRecklessOnCurrentTurn: vi.fn(async () => false),
  hasAttackedThisTurn: vi.fn(async () => false),
  markTurnAttack: vi.fn(async () => {}),
  classLevelOfCharacter: vi.fn(async () => 0),
}));

vi.mock('../combat-initiative-service.js', () => ({
  CombatInitiativeService: { getCurrentTurn: vi.fn() },
}));

vi.mock('../combat-hp-service.js', () => ({
  CombatHPService: { applyDamage: vi.fn() },
}));

vi.mock('../combat/attack-budget-service.js', () => ({
  claimAttackSwing: vi.fn(async (encounterId: string, participantId: string, version: number) => {
    const { claimTurnAction } = await import('../combat/combat-turn-resources.js');
    await claimTurnAction(participantId, encounterId, version);
  }),
}));

// Mock the db client
vi.mock('../../../../db/client', () => ({
  db: {
    query: {
      characters: {
        findFirst: vi.fn(),
      },
      npcs: {
        findFirst: vi.fn(),
      },
      campaigns: {
        findFirst: vi.fn(),
      },
      weaponAttacks: {
        findFirst: vi.fn(),
        findMany: vi.fn(),
      },
      creatureStats: {
        findFirst: vi.fn(),
      },
    },
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          // #902: blessDieFor awaits a limited select for Bless's concentration rows;
          // an unresolved vi.fn() here made the awaited value undefined, not a row list.
          limit: vi.fn(async () => []),
          innerJoin: vi.fn(() => ({
            where: vi.fn(),
          })),
        })),
        innerJoin: vi.fn(() => ({
          where: vi.fn(),
        })),
      })),
    })),
    insert: vi.fn(() => ({
      values: vi.fn(() => ({
        returning: vi.fn(),
      })),
    })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: vi.fn(() => ({
          returning: vi.fn(),
        })),
      })),
    })),
    delete: vi.fn(() => ({
      where: vi.fn(),
    })),
    transaction: vi.fn(),
    execute: vi.fn(),
  },
}));

// Mock drizzle-orm
vi.mock('drizzle-orm', async () => {
  const actual = await vi.importActual('drizzle-orm');
  return {
    ...(actual as any),
    and: vi.fn((...args) => ({ type: 'and', args })),
    or: vi.fn((...args) => ({ type: 'or', args })),
    eq: vi.fn((a, b) => ({ type: 'eq', a, b })),
    exists: vi.fn((subquery) => ({ type: 'exists', subquery })),
    desc: vi.fn((col) => ({ type: 'desc', col })),
  };
});

/**
 * What getActiveConditionNames' second read answers: `select({ isConscious }).from(status)
 * .where().limit(1)` resolves to rows shaped `{ isConscious }` (data-access.ts).
 */
const statusRead = (isConscious: boolean) => ({
  from: vi.fn().mockReturnThis(),
  where: vi.fn().mockReturnThis(),
  // The two columns getActiveConditionNames selects; a conscious creature has hit points left.
  limit: vi.fn().mockResolvedValue([{ isConscious, currentHp: isConscious ? 5 : 0 }]),
});

describe('CombatAttackService', () => {
  const mockUserId = 'user-123';
  const mockCharacterId = 'char-123';
  const mockWeaponId = 'weapon-123';
  const service = new CombatAttackService();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Math, 'random').mockReturnValue(0.95);
    vi.mocked(CombatInitiativeService.getCurrentTurn).mockResolvedValue({
      id: 'attacker-123',
    } as any);
    vi.mocked(CombatHPService.applyDamage).mockResolvedValue({
      damageDealt: 1,
      newCurrentHp: 9,
      isConscious: true,
      isDead: false,
    } as any);
    (db.update as any).mockReturnValue({
      set: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({ returning: vi.fn().mockResolvedValue([{ version: 2 }]) }),
      }),
    });
    const txUpdate = (result: unknown[]) => ({
      set: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({ returning: vi.fn().mockResolvedValue(result) }),
      }),
    });
    (db.transaction as any).mockImplementation(async (callback: (tx: any) => unknown) =>
      callback({
        update: vi
          .fn()
          .mockReturnValueOnce(txUpdate([{ version: 2 }]))
          .mockReturnValueOnce(txUpdate([{ id: 'attacker-123' }])),
      }),
    );
  });

  describe('Security: getCharacterWeapons', () => {
    it('should incorporate userId/ownerId in query', async () => {
      (db.query.weaponAttacks.findMany as any).mockResolvedValue([]);

      await service.getCharacterWeapons(mockCharacterId, mockUserId);

      expect(db.query.weaponAttacks.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            type: 'and',
          }),
        }),
      );
    });
  });

  describe('Security: createWeaponAttack', () => {
    /**
     * The ownership check used to ride inside an insert-select. Projecting 8 of
     * weapon_attacks' 10 columns, Drizzle rejected the statement while building it,
     * so adding a custom weapon never worked. It is now an ownership SELECT followed
     * by a plain insert.
     */
    // Once, not mockReturnValue: createWeaponAttack makes exactly one db.select call,
    // and a persistent implementation would leak into the sibling suites below
    // (vi.clearAllMocks clears recorded calls, not implementations).
    const mockOwnershipCheck = (rows: unknown[]) => {
      (db.select as any).mockReturnValueOnce({
        from: vi.fn().mockReturnThis(),
        where: vi.fn().mockReturnThis(),
        limit: vi.fn().mockResolvedValue(rows),
      });
    };

    const input = {
      characterId: mockCharacterId,
      name: 'Sword',
      attackBonus: 5,
      damageDice: '1d8',
      damageBonus: 2,
      damageType: 'slashing' as const,
    };

    it('should throw NotFoundError if character is not owned (atomic check)', async () => {
      mockOwnershipCheck([]);
      const mockValues = vi.fn();
      (db.insert as any).mockReturnValue({ values: mockValues });

      await expect(service.createWeaponAttack(input, mockUserId)).rejects.toThrow(NotFoundError);

      // An unowned character must not reach the write.
      expect(mockValues).not.toHaveBeenCalled();
    });

    it('should succeed if character is owned (atomic check)', async () => {
      mockOwnershipCheck([{ one: 1 }]);
      (db.insert as any).mockReturnValue({
        values: vi.fn().mockReturnValue({
          returning: vi.fn().mockResolvedValue([{ id: mockWeaponId }]),
        }),
      });

      const result = await service.createWeaponAttack(input, mockUserId);

      expect(result.id).toBe(mockWeaponId);
      expect(db.insert).toHaveBeenCalled();
    });
  });

  describe('Security: getCreatureStats', () => {
    it('should incorporate ownership in where clause', async () => {
      (db.query.creatureStats.findFirst as any).mockResolvedValue({ armorClass: 15 });

      await service.getCreatureStats(mockCharacterId, mockUserId);

      expect(db.query.creatureStats.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            type: 'and',
          }),
        }),
      );
    });
  });

  describe('resolveAttack', () => {
    it('should successfully resolve an attack using joined participant data', async () => {
      const mockEncounterId = 'enc-123';
      const mockTargetId = 'target-123';
      const mockAttackerId = 'attacker-123';

      (db.select as any)
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          leftJoin: vi.fn().mockReturnThis(),
          innerJoin: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([
            {
              participant: {
                id: mockTargetId,
                name: 'The Professor',
                armorClass: 15,
                participantType: 'npc',
                damageImmunities: [],
                damageResistances: [],
                damageVulnerabilities: [],
              },
              stats: { armorClass: 15 },
              status: {
                currentHp: 10,
                maxHp: 10,
                tempHp: 0,
                isConscious: true,
                deathSavesFailures: 0,
              },
              encounter: { currentRound: 1, sessionId: 'session-123' },
            },
            {
              participant: { id: mockAttackerId, armorClass: 10, participantType: 'player' },
              stats: null,
              status: null,
              encounter: {},
            },
          ]),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          innerJoin: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([]),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          innerJoin: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([]),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          orderBy: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue([]),
        })
        .mockReturnValueOnce(statusRead(true)) // attacker: getActiveConditionNames reads its status row
        .mockReturnValueOnce(statusRead(true)); // target

      const result = await service.resolveAttack(
        mockEncounterId,
        {
          attackerId: mockAttackerId,
          expectedVersion: 1,
          targetId: mockTargetId,
          attackType: 'melee',
        },
        mockUserId,
      );

      expect(result.hit).toBe(true);
      expect(result.isCritical).toBe(true);
      expect(result.targetAC).toBe(15);
      expect(result.transcriptLines).toEqual(['⚙️ Engine: The Professor turns hostile.']);
    });

    /**
     * The popup settles `{ d20, d20Rolls: [kept, dropped] }` through the bridge, and
     * `executeCombatIntent` forwards them as `providedD20` / `providedD20Rolls` on the
     * `AttackRollInput` it builds from the wire intent — this input is shaped exactly like
     * that dispatch (combat-intent-service.ts), not hand-written.
     */
    const playerDisadvantageInput: AttackRollInput = {
      attackerId: 'attacker-123',
      expectedVersion: 1,
      targetId: 'target-123',
      attackType: 'melee',
      disadvantage: true,
      providedD20: 8,
      providedD20Rolls: [8, 14],
    };

    const mockPlayerAttackReads = (attacker: Record<string, unknown> = {}, target = {}) => {
      (db.select as any)
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          leftJoin: vi.fn().mockReturnThis(),
          innerJoin: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([
            {
              participant: {
                id: 'target-123',
                name: 'The Professor',
                armorClass: 15,
                participantType: 'npc',
                damageImmunities: [],
                damageResistances: [],
                damageVulnerabilities: [],
                ...target,
              },
              stats: { armorClass: 15 },
              status: {
                currentHp: 10,
                maxHp: 10,
                tempHp: 0,
                isConscious: true,
                deathSavesFailures: 0,
              },
              encounter: { currentRound: 1, sessionId: 'session-123' },
            },
            {
              participant: {
                id: 'attacker-123',
                armorClass: 10,
                participantType: 'player',
                ...attacker,
              },
              stats: null,
              status: null,
              encounter: {},
            },
          ]),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          innerJoin: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([]),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          innerJoin: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([]),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          orderBy: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue([]),
        })
        .mockReturnValueOnce(statusRead(true)) // attacker: getActiveConditionNames reads its status row
        .mockReturnValueOnce(statusRead(true)); // target
    };

    describe('damage dice (#2134)', () => {
      const berserker = {
        participantType: 'monster',
        name: 'Berserker',
        monsterAttack: resolveMonsterAttackProfile({
          maxHp: 67,
          catalog: parseSrdActions(
            monsterCatalog.find((entry) => entry.id === 'srd:berserker')?.actions as never,
          ),
        }),
      };
      const hit = async (
        d20: number,
        target = {},
        limit = Infinity,
        attacker: Record<string, unknown> = berserker,
      ) => {
        mockPlayerAttackReads(attacker, target);
        vi.mocked(CombatHPService.applyDamage).mockImplementationOnce(
          async (_target, _encounter, damage) =>
            ({
              damageDealt: Math.min(limit, Math.max(0, damage.damageAmount)),
              newCurrentHp: 2,
              isConscious: true,
            }) as any,
        );
        // The dice fall 1, 7 and so on, each different, so a copied face would show.
        const faces = [d20 / 20, 1 / 12, 7 / 12, 3 / 12];
        vi.spyOn(Math, 'random').mockImplementation(() => (faces.shift() ?? 0.5) - 0.001);
        const result = await service.resolveAttack(
          'enc-123',
          {
            attackerId: 'attacker-123',
            expectedVersion: 1,
            targetId: 'target-123',
            attackType: 'melee',
          },
          mockUserId,
        );
        const [{ line, card }] = formatCombatEngineParts(
          { action_type: 'attack', actor_id: 'attacker-123', target_ids: ['target-123'] },
          result,
        );
        return { result, line, dice: engineCardDamageText(card), effect: card.effect };
      };

      it('puts the face and the modifier on the card, and the line keeps the total', async () => {
        const { dice, effect, line } = await hit(14);
        expect(dice).toBe('Damage dice: d12 1 + 3 = 4');
        expect(effect).toBe('4 slashing damage');
        expect(line).toContain('HIT (auto-rolled). 4 slashing damage.');
        expect(line).not.toContain('d12');
      });

      it('shows both dice of a critical hit and adds the modifier once', async () => {
        const { dice, effect } = await hit(20);
        expect(dice).toBe('Damage dice: 2d12 (1 + 7) + 3 = 11');
        expect(effect).toBe('11 slashing damage');
      });

      it('says why the total is less than the dice', async () => {
        const halved = await hit(14, { damageResistances: ['slashing'] });
        expect(halved.dice).toBe('Damage dice: d12 1 + 3 = 4, halved');
        expect(halved.effect).toBe('2 slashing damage');
        const limited = await hit(20, {}, 7);
        expect(limited.dice).toBe('Damage dice: 2d12 (1 + 7) + 3 = 11, limited to 7');
        expect(limited.effect).toBe('7 slashing damage');
      });

      it('shows no dice line for an unarmed strike alone', async () => {
        const { dice, result } = await hit(14, {}, Infinity, {});
        expect(result.finalDamage).toBe(1);
        expect(dice).toBeNull();
      });

      it('shows 0, not a sum below 0', async () => {
        const weak = {
          ...berserker,
          monsterAttack: {
            ...berserker.monsterAttack,
            attacks: berserker.monsterAttack!.attacks.map((entry) => ({
              ...entry,
              damageBonus: -3,
            })),
          },
        };
        const { dice, effect } = await hit(14, {}, Infinity, weak);
        expect(dice).toBe('Damage dice: d12 1 - 3 = 0');
        expect(effect).toBe('0 slashing damage');
      });

      it('shows no dice when none were rolled', async () => {
        const immune = await hit(14, { damageImmunities: ['slashing'] });
        expect(immune.dice).toBeNull();
        expect(immune.effect).toBe('0 slashing damage');
      });
    });

    it('names both dice when the popup supplies its dropped die (#263 CB-028)', async () => {
      mockPlayerAttackReads();

      const result = await service.resolveAttack(
        'enc-123',
        { ...playerDisadvantageInput },
        mockUserId,
      );

      expect(result.d20).toBe(8);
      expect(result.d20Rolls).toEqual([8, 14]);
      expect(result.disadvantage).toBe(true);
    });

    it('ignores a provided pair that does not contain the kept die (#263)', async () => {
      mockPlayerAttackReads();

      const result = await service.resolveAttack(
        'enc-123',
        { ...playerDisadvantageInput, providedD20Rolls: [7, 14] },
        mockUserId,
      );

      // The kept die still resolves; the foreign pair is dropped, not shown.
      expect(result.d20).toBe(8);
      expect(result.d20Rolls).toBeUndefined();
    });

    it('propagates death-save failures added by damage at 0 HP (#2457)', async () => {
      // Producer: HPMechanics.calculateDamageResult sets deathSaveFailuresAdded and
      // newDeathSavesFailures when a hit lands on a target at 0 HP.
      vi.mocked(CombatHPService.applyDamage).mockResolvedValue({
        damageDealt: 6,
        newCurrentHp: 0,
        isConscious: false,
        isDead: false,
        deathSaveFailuresAdded: 2,
        newDeathSavesFailures: 2,
      } as any);

      const mockEncounterId = 'enc-123';
      const mockTargetId = 'target-123';
      const mockAttackerId = 'attacker-123';

      (db.select as any)
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          leftJoin: vi.fn().mockReturnThis(),
          innerJoin: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([
            {
              participant: {
                id: mockTargetId,
                name: 'The Professor',
                armorClass: 15,
                participantType: 'player',
                damageImmunities: [],
                damageResistances: [],
                damageVulnerabilities: [],
              },
              stats: { armorClass: 15 },
              status: {
                currentHp: 0,
                maxHp: 10,
                tempHp: 0,
                isConscious: false,
                deathSavesFailures: 0,
              },
              encounter: { currentRound: 1, sessionId: 'session-123' },
            },
            {
              participant: { id: mockAttackerId, armorClass: 10, participantType: 'player' },
              stats: null,
              status: null,
              encounter: {},
            },
          ]),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          innerJoin: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([]),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          innerJoin: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([]),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          orderBy: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue([]),
        })
        .mockReturnValueOnce(statusRead(true)) // attacker: getActiveConditionNames reads its status row
        .mockReturnValueOnce(statusRead(false)); // target

      const result = await service.resolveAttack(
        mockEncounterId,
        {
          attackerId: mockAttackerId,
          expectedVersion: 1,
          targetId: mockTargetId,
          attackType: 'melee',
        },
        mockUserId,
      );

      expect(result.hit).toBe(true);
      expect(result.deathSaveFailuresAdded).toBe(2);
      expect(result.deathSavesFailures).toBe(2);
    });

    it('omits the death-save failure fields for an NPC target even when failures were added (#314 CB-075)', async () => {
      // Producer: HPMechanics.calculateDamageResult sets deathSaveFailuresAdded and
      // newDeathSavesFailures when a hit lands on a target at 0 HP. The player-only
      // gate in deathSaveFailureFields must strip those fields for NPC targets, so a
      // monster's kill line is just "DEAD", never "FAILED 3 of 3 failures".
      vi.mocked(CombatHPService.applyDamage).mockResolvedValue({
        damageDealt: 6,
        newCurrentHp: 0,
        isConscious: false,
        isDead: false,
        deathSaveFailuresAdded: 2,
        newDeathSavesFailures: 2,
      } as any);

      const mockEncounterId = 'enc-123';
      const mockTargetId = 'target-123';
      const mockAttackerId = 'attacker-123';

      (db.select as any)
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          leftJoin: vi.fn().mockReturnThis(),
          innerJoin: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([
            {
              participant: {
                id: mockTargetId,
                name: 'Vitruvian Spider',
                armorClass: 15,
                participantType: 'npc',
                damageImmunities: [],
                damageResistances: [],
                damageVulnerabilities: [],
              },
              stats: { armorClass: 15 },
              status: {
                currentHp: 0,
                maxHp: 10,
                tempHp: 0,
                isConscious: false,
                deathSavesFailures: 0,
              },
              encounter: { currentRound: 1, sessionId: 'session-123' },
            },
            {
              participant: { id: mockAttackerId, armorClass: 10, participantType: 'player' },
              stats: null,
              status: null,
              encounter: {},
            },
          ]),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          innerJoin: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([]),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          innerJoin: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([]),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          orderBy: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue([]),
        })
        .mockReturnValueOnce(statusRead(true)) // attacker: getActiveConditionNames reads its status row
        .mockReturnValueOnce(statusRead(false)); // target

      const result = await service.resolveAttack(
        mockEncounterId,
        {
          attackerId: mockAttackerId,
          expectedVersion: 1,
          targetId: mockTargetId,
          attackType: 'melee',
        },
        mockUserId,
      );

      expect(result.hit).toBe(true);
      // The gate: even with 2 failures added, an NPC target must not carry the fields.
      expect(result).not.toHaveProperty('deathSaveFailuresAdded');
      expect(result).not.toHaveProperty('deathSavesFailures');
    });

    it('omits the instant-death fields for an NPC target killed by massive damage (#570)', async () => {
      // Producer: HPMechanics.calculateDamageResult sets massiveDamage/overflow/hpMaximum
      // when the overflow reaches the target's maximum. The player-only gate in
      // deathSaveFailureFields must strip those fields for NPC targets too, or
      // damageAtZeroHpPart prints the player-worded massive-damage sentence and FAILED
      // card for a monster ("takes massive damage: 9 damage remains after 0 HP ...").
      vi.mocked(CombatHPService.applyDamage).mockResolvedValue({
        damageDealt: 17,
        newCurrentHp: 0,
        isConscious: false,
        isDead: true,
        massiveDamage: true,
        overflow: 9,
        hpMaximum: 8,
        deathSaveFailuresAdded: 0,
        newDeathSavesFailures: 0,
      } as any);

      const mockEncounterId = 'enc-123';
      const mockTargetId = 'target-123';
      const mockAttackerId = 'attacker-123';

      (db.select as any)
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          leftJoin: vi.fn().mockReturnThis(),
          innerJoin: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([
            {
              participant: {
                id: mockTargetId,
                name: 'The Silent Monk 1',
                armorClass: 15,
                participantType: 'npc',
                damageImmunities: [],
                damageResistances: [],
                damageVulnerabilities: [],
              },
              stats: { armorClass: 15 },
              status: {
                currentHp: 0,
                maxHp: 8,
                tempHp: 0,
                isConscious: false,
                deathSavesFailures: 0,
              },
              encounter: { currentRound: 1, sessionId: 'session-123' },
            },
            {
              participant: { id: mockAttackerId, armorClass: 10, participantType: 'player' },
              stats: null,
              status: null,
              encounter: {},
            },
          ]),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          innerJoin: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([]),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          innerJoin: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([]),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          orderBy: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue([]),
        })
        .mockReturnValueOnce(statusRead(true)) // attacker: getActiveConditionNames reads its status row
        .mockReturnValueOnce(statusRead(false)); // target

      const result = await service.resolveAttack(
        mockEncounterId,
        {
          attackerId: mockAttackerId,
          expectedVersion: 1,
          targetId: mockTargetId,
          attackType: 'melee',
        },
        mockUserId,
      );

      expect(result.hit).toBe(true);
      // The gate: massive damage on an NPC target must not carry the player-worded fields.
      expect(result).not.toHaveProperty('instantDeath');
      expect(result).not.toHaveProperty('damageOverflow');
      expect(result).not.toHaveProperty('hpMaximum');
    });

    it('sets the instant-death fields for a player target killed by massive damage (#570)', async () => {
      // The same massive-damage verdict on a player target keeps the fields, so the
      // engine line can state the numbers (#2640) and the DM is told what happened.
      vi.mocked(CombatHPService.applyDamage).mockResolvedValue({
        damageDealt: 17,
        newCurrentHp: 0,
        isConscious: false,
        isDead: true,
        massiveDamage: true,
        overflow: 9,
        hpMaximum: 8,
        deathSaveFailuresAdded: 0,
        newDeathSavesFailures: 3,
      } as any);

      const mockEncounterId = 'enc-123';
      const mockTargetId = 'target-123';
      const mockAttackerId = 'attacker-123';

      (db.select as any)
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          leftJoin: vi.fn().mockReturnThis(),
          innerJoin: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([
            {
              participant: {
                id: mockTargetId,
                name: 'The Professor',
                armorClass: 15,
                participantType: 'player',
                damageImmunities: [],
                damageResistances: [],
                damageVulnerabilities: [],
              },
              stats: { armorClass: 15 },
              status: {
                currentHp: 0,
                maxHp: 8,
                tempHp: 0,
                isConscious: false,
                deathSavesFailures: 0,
              },
              encounter: { currentRound: 1, sessionId: 'session-123' },
            },
            {
              participant: { id: mockAttackerId, armorClass: 10, participantType: 'npc' },
              stats: null,
              status: null,
              encounter: {},
            },
          ]),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          innerJoin: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([]),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          innerJoin: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([]),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          orderBy: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue([]),
        })
        .mockReturnValueOnce(statusRead(true)) // attacker: getActiveConditionNames reads its status row
        .mockReturnValueOnce(statusRead(false)); // target

      const result = await service.resolveAttack(
        mockEncounterId,
        {
          attackerId: mockAttackerId,
          expectedVersion: 1,
          targetId: mockTargetId,
          attackType: 'melee',
        },
        mockUserId,
      );

      expect(result.hit).toBe(true);
      expect(result.instantDeath).toBe(true);
      expect(result.damageOverflow).toBe(9);
      expect(result.hpMaximum).toBe(8);
    });

    it('omits the death-save failure fields when no failures were added (#2457)', async () => {
      // The beforeEach applyDamage mock returns no death-save failure fields, so the
      // result must not carry the keys at all rather than zero-valued placeholders.
      const mockEncounterId = 'enc-123';
      const mockTargetId = 'target-123';
      const mockAttackerId = 'attacker-123';

      (db.select as any)
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          leftJoin: vi.fn().mockReturnThis(),
          innerJoin: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([
            {
              participant: {
                id: mockTargetId,
                name: 'The Professor',
                armorClass: 15,
                participantType: 'npc',
                damageImmunities: [],
                damageResistances: [],
                damageVulnerabilities: [],
              },
              stats: { armorClass: 15 },
              status: {
                currentHp: 10,
                maxHp: 10,
                tempHp: 0,
                isConscious: true,
                deathSavesFailures: 0,
              },
              encounter: { currentRound: 1, sessionId: 'session-123' },
            },
            {
              participant: { id: mockAttackerId, armorClass: 10, participantType: 'player' },
              stats: null,
              status: null,
              encounter: {},
            },
          ]),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          innerJoin: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([]),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          innerJoin: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([]),
        })
        .mockReturnValueOnce({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          orderBy: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue([]),
        })
        .mockReturnValueOnce(statusRead(true)) // attacker: getActiveConditionNames reads its status row
        .mockReturnValueOnce(statusRead(true)); // target

      const result = await service.resolveAttack(
        mockEncounterId,
        {
          attackerId: mockAttackerId,
          expectedVersion: 1,
          targetId: mockTargetId,
          attackType: 'melee',
        },
        mockUserId,
      );

      expect(result.hit).toBe(true);
      expect(result).not.toHaveProperty('deathSaveFailuresAdded');
      expect(result).not.toHaveProperty('deathSavesFailures');
    });

    it('should throw NotFoundError if attacker is not owned', async () => {
      const mockEncounterId = 'enc-123';
      const mockTargetId = 'target-123';
      const mockAttackerId = 'attacker-123';

      (db.select as any).mockReturnValueOnce({
        from: vi.fn().mockReturnThis(),
        leftJoin: vi.fn().mockReturnThis(),
        innerJoin: vi.fn().mockReturnThis(),
        where: vi.fn().mockResolvedValue([
          {
            participant: { id: mockTargetId, armorClass: 15 },
            stats: { armorClass: 15 },
            status: null,
            encounter: {},
          },
        ]),
      });

      await expect(
        service.resolveAttack(
          mockEncounterId,
          {
            attackerId: mockAttackerId,
            expectedVersion: 1,
            targetId: mockTargetId,
            attackType: 'melee',
          },
          mockUserId,
        ),
      ).rejects.toThrow(NotFoundError);
    });
  });

  describe('resolveSpellAttack', () => {
    it('should throw NotFoundError if caster is not owned', async () => {
      const mockEncounterId = 'enc-123';
      const mockCasterId = 'caster-123';
      vi.mocked(CombatInitiativeService.getCurrentTurn).mockResolvedValue({
        id: mockCasterId,
      } as any);

      (db.select as any).mockReturnValueOnce({
        from: vi.fn().mockReturnThis(),
        leftJoin: vi.fn().mockReturnThis(),
        innerJoin: vi.fn().mockReturnThis(),
        where: vi.fn().mockResolvedValue([]),
      });

      await expect(
        service.resolveSpellAttack(
          mockEncounterId,
          {
            casterId: mockCasterId,
            expectedVersion: 1,
            targetIds: ['target-1'],
            spellName: 'Fireball',
          },
          mockUserId,
        ),
      ).rejects.toThrow(NotFoundError);
    });
  });
});
