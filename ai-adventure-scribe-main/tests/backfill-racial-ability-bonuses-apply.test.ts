import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  applyPlanAtomically,
  applyPlans,
  applySetColumns,
  armorClassEquipmentFor,
  currentStatsMatch,
  emptyApplyProgress,
  findPremadeCopyMatches,
  loadApplyProgress,
  planApplyRows,
  planRacialBonusBackfill,
  recordApplied,
  saveApplyProgress,
  selectRows,
  type ApplyBreakdown,
  type ApplyProgress,
  type ApplyRowPlan,
  type BackfillCharacterRow,
  type BackfillStatsRow,
  type CharacterEquipmentRow,
  type CharacterInventoryRow,
  type CharacterSubclassRow,
  type CurrentStatsRow,
  type PostgresClient,
  type PremadeTemplateRow,
} from '../scripts/backfill-racial-ability-bonuses';

/**
 * #253: committed checks for the guarded --apply path.
 *
 * Producers each fixture follows (the same ones the script uses in prod):
 * - Race bonuses: the real `buildRaceBonusLookup` (src/data/races) — no copied
 *   bonus fixture.
 * - Template scores: the real `getAbilityScores` (via `findPremadeCopyMatches`,
 *   the same producer that seeds a premade copy) — template fixtures are
 *   shaped as `starter_character_templates` rows (ability_scores jsonb).
 * - HP: the real `computeMaxHitPointsForLevel` / `computeLevel1MaxHitPoints`
 *   (shared/level-1-hit-points.ts) via `planApplyRow`.
 * - AC: the real `computeServerArmorClass` (shared/creation-armor-class.ts)
 *   via `planApplyRow`; the kit merge uses the server's own
 *   `sheetItemNameSet` / `isAlreadyOnSheet` helpers (the same ones
 *   `readArmorClassEquipment` uses), so the equipment fixtures prove the
 *   merge, not a copy of it.
 * - Character/stats/equipment/inventory/subclass rows are shaped exactly as
 *   the script's Supabase selects return them (snake_case columns, so
 *   `class_features` / `fighting_styles` prove the script reads them). The
 *   progress file is exercised against a real temp file (created and removed
 *   by the test). The transaction test uses a fake postgres.js client
 *   (`makeFakeSql`): it proves the query construction, not that Postgres
 *   accepts the SQL. `applyPlans` (the per-row loop with the progress-file
 *   pre-flight and the abort on a save failure) is driven by the same fake
 *   plus a real temp progress file; its `save` parameter is the test seam
 *   for a save that throws mid-run. `selectRows` is driven by a fake paged
 *   Supabase client (`makePagedClient`) that returns `.range()` windows
 *   exactly as the real client pages PostgREST — it proves the read passes
 *   the 1000-row cap instead of silently truncating.
 */

const stats = (
  characterId: string,
  scores: Partial<Record<string, number>>,
  extra: Partial<BackfillStatsRow> = {},
): BackfillStatsRow => ({
  character_id: characterId,
  strength: scores.strength ?? 10,
  dexterity: scores.dexterity ?? 10,
  constitution: scores.constitution ?? 10,
  intelligence: scores.intelligence ?? 10,
  wisdom: scores.wisdom ?? 10,
  charisma: scores.charisma ?? 10,
  armor_class: extra.armor_class ?? 10,
  max_hit_points: extra.max_hit_points ?? 10,
  current_hit_points: extra.current_hit_points ?? 10,
});

const character = (
  overrides: Partial<BackfillCharacterRow> & { id: string },
): BackfillCharacterRow => ({
  race: null,
  subrace: null,
  class: null,
  level: 1,
  created_at: '2026-10-01T12:00:00Z',
  ...overrides,
});

const template = (overrides: Partial<PremadeTemplateRow>): PremadeTemplateRow => ({
  name: 'The Test Ranger',
  race: 'Elf',
  subrace: 'Wood Elf',
  class: 'Fighter',
  ability_scores: {
    strength: 12,
    dexterity: 16,
    constitution: 12,
    intelligence: 10,
    wisdom: 14,
    charisma: 10,
  },
  ...overrides,
});

/** Run the dry-run planner + apply planner over one scenario. */
function planScenario(input: {
  characters: BackfillCharacterRow[];
  stats: BackfillStatsRow[];
  templates?: PremadeTemplateRow[];
  equipment?: CharacterEquipmentRow[];
  inventory?: CharacterInventoryRow[];
  subclasses?: CharacterSubclassRow[];
  alreadyAppliedIds?: Set<string>;
  starterCharacterIds?: Set<string>;
  excludedCampaignCharacterIds?: Set<string>;
}): { plans: ApplyRowPlan[]; breakdown: ApplyBreakdown } {
  const { rows } = planRacialBonusBackfill({
    characters: input.characters,
    stats: input.stats,
    starterCharacterIds: input.starterCharacterIds ?? new Set(),
    excludedCampaignCharacterIds: input.excludedCampaignCharacterIds ?? new Set(),
  });
  const premadeCopyIds = findPremadeCopyMatches(
    input.characters,
    input.stats,
    input.templates ?? [],
  );
  return planApplyRows({
    rows,
    characters: input.characters,
    stats: input.stats,
    equipment: input.equipment ?? [],
    inventory: input.inventory ?? [],
    subclasses: input.subclasses ?? [],
    premadeCopyIds,
    alreadyAppliedIds: input.alreadyAppliedIds ?? new Set(),
  });
}

/**
 * A fake postgres.js client for applyPlanAtomically: it records every SQL
 * string the transaction runs and returns the given stats row for the
 * SELECT. It is a fake, not a real DB — it proves the query construction
 * (SELECT ... FOR UPDATE first, the UPDATE's SET columns, the optimistic
 * gate) but not that Postgres accepts the SQL. The dynamic SET form follows
 * the postgres.js README's "Dynamic columns in updates" example:
 * `sql(user, 'name', 'age')` renders `"name" = $1, "age" = $2`.
 */
function makeFakeSql(
  currentRow: CurrentStatsRow | null,
  seen: string[],
  ledgerHasRow = false,
): PostgresClient {
  const tx = Object.assign(
    (...args: unknown[]): unknown => {
      // Dynamic SET form: tx(setObject, ...columns) -> "col" = value, ...
      if (
        args.length > 0 &&
        typeof args[0] === 'object' &&
        args[0] !== null &&
        !Array.isArray(args[0])
      ) {
        const set = args[0] as Record<string, number>;
        const cols = args.slice(1) as string[];
        return cols.map((col) => `"${col}" = ${set[col]}`).join(', ');
      }
      // Template-tag form: tx`SELECT ...` / tx`UPDATE ...`
      const strings = args[0] as TemplateStringsArray;
      const values = args.slice(1) as unknown[];
      let sql = '';
      strings.forEach((s, i) => {
        sql += s;
        if (i < values.length) sql += String(values[i]);
      });
      seen.push(sql);
      if (/^\s*SELECT/i.test(sql)) return Promise.resolve(currentRow ? [currentRow] : []);
      if (/^\s*INSERT INTO data_repairs/i.test(sql)) {
        return Promise.resolve(ledgerHasRow ? [] : [{ character_id: 'dwarf-apply' }]);
      }
      if (/^\s*UPDATE/i.test(sql)) return Promise.resolve([{ character_id: 'dwarf-apply' }]);
      return Promise.resolve([]);
    },
    { json: (value: unknown) => JSON.stringify(value) },
  );
  const sql = Object.assign(tx, {
    begin: async (fn: (t: unknown) => Promise<void>): Promise<void> => {
      await fn(tx);
    },
  });
  return sql as unknown as PostgresClient;
}

/**
 * A fake Supabase client whose tables hold the given rows, paged through
 * .range() exactly as the real client pages PostgREST: `range(from, to)`
 * returns rows[from..to] (inclusive). Proves selectRows reads past the
 * 1000-row cap instead of silently truncating.
 */
function makePagedClient(rowsByTable: Record<string, unknown[]>): Parameters<typeof selectRows>[0] {
  return {
    from: (table: string) => ({
      select: (_columns: string) => ({
        order: (_column: string) => ({
          range: (from: number, to: number) => {
            const rows = rowsByTable[table] ?? [];
            return Promise.resolve({ data: rows.slice(from, to + 1), error: null });
          },
        }),
      }),
    }),
  } as unknown as Parameters<typeof selectRows>[0];
}

describe('backfill-racial-ability-bonuses --apply', () => {
  it('repairs a level-1 Hill Dwarf Fighter: scores + AC + HP, current HP follows the full rule', () => {
    // Hill Dwarf: CON +2, WIS +1. Stored AC 12 = 10 + DEX mod (+2, unarmoured)
    // and stored max HP 12 = d10 + CON mod (+1) + Dwarven Toughness (+1), so
    // both derived fields verify against the server rule at the old scores.
    const { plans, breakdown } = planScenario({
      characters: [
        character({
          id: 'dwarf-apply',
          race: 'Dwarf',
          subrace: 'Hill Dwarf',
          class: 'Fighter',
        }),
      ],
      stats: [
        stats(
          'dwarf-apply',
          { strength: 12, dexterity: 14, constitution: 13, wisdom: 10 },
          { armor_class: 12, max_hit_points: 12, current_hit_points: 12 },
        ),
      ],
    });
    expect(breakdown).toMatchObject({
      repairSet: 1,
      alreadyApplied: 0,
      premadeCopyMatches: 0,
      acNotRecomputed: 0,
      hpNotRecomputed: 0,
    });
    expect(plans).toHaveLength(1);
    const plan = plans[0] as ApplyRowPlan;
    expect(plan.newScores).toMatchObject({ constitution: 15, wisdom: 11 });
    expect(plan.newArmorClass).toBe(12); // DEX unchanged: 10 + 2
    expect(plan.newMaxHitPoints).toBe(13); // d10 + CON mod (+2) + Toughness (+1)
    expect(plan.newCurrentHitPoints).toBe(13); // was full (12/12), so full at the new max
    expect(applySetColumns(plan)).toEqual({
      strength: 12,
      dexterity: 14,
      constitution: 15,
      intelligence: 10,
      wisdom: 11,
      charisma: 10,
      armor_class: 12,
      max_hit_points: 13,
      current_hit_points: 13,
    });
  });

  it('keeps a damaged character damaged: current HP is min(current, new max)', () => {
    const { plans } = planScenario({
      characters: [
        character({
          id: 'dwarf-hurt',
          race: 'Dwarf',
          subrace: 'Hill Dwarf',
          class: 'Fighter',
        }),
      ],
      stats: [
        stats(
          'dwarf-hurt',
          { strength: 12, dexterity: 14, constitution: 13, wisdom: 10 },
          { armor_class: 12, max_hit_points: 12, current_hit_points: 8 },
        ),
      ],
    });
    expect(plans).toHaveLength(1);
    const plan = plans[0] as ApplyRowPlan;
    expect(plan.newMaxHitPoints).toBe(13);
    expect(plan.newCurrentHitPoints).toBe(8); // 8 damage stays; not healed to 13
  });

  it('recomputes level-1 HP for Eldritch Knight / Arcane Trickster via the parent class', () => {
    const { plans } = planScenario({
      characters: [
        character({
          id: 'ek-apply',
          race: 'Dwarf',
          subrace: 'Hill Dwarf',
          class: 'Eldritch Knight',
        }),
        character({
          id: 'at-apply',
          race: 'Elf',
          subrace: 'High Elf',
          class: 'Arcane Trickster',
        }),
      ],
      stats: [
        stats(
          'ek-apply',
          { constitution: 13, wisdom: 10 },
          { armor_class: 10, max_hit_points: 12, current_hit_points: 12 },
        ),
        stats(
          'at-apply',
          { dexterity: 14, constitution: 12 },
          { armor_class: 12, max_hit_points: 9, current_hit_points: 9 },
        ),
      ],
    });
    expect(plans).toHaveLength(2);
    const knight = plans.find((p) => p.characterId === 'ek-apply') as ApplyRowPlan;
    // Fighter hit die (d10) + CON mod (+2 at 15) + Dwarven Toughness (+1).
    expect(knight.newMaxHitPoints).toBe(13);
    expect(knight.hpNotRecomputed).toBe(false);
    const trickster = plans.find((p) => p.characterId === 'at-apply') as ApplyRowPlan;
    // Rogue hit die (d8) + CON mod (+1 at 12; no CON bonus for High Elf).
    expect(trickster.newMaxHitPoints).toBe(9);
    expect(trickster.hpNotRecomputed).toBe(false);
  });

  it('repairs a leveled row only when its stored HP matches the server fingerprint', () => {
    // Level-3 Hill Dwarf Fighter at CON 13: level-1 HP 12
    // (d10 + 1 + Toughness), per extra level 8 (6 average + 1 CON + 1 Toughness),
    // so the for-level formula at the base CON is 12 + 8 + 8 = 28.
    // New CON 15: level-1 13, per level 9, level-3 13 + 9 + 9 = 31.
    const { plans: verifiedPlans } = planScenario({
      characters: [
        character({
          id: 'l3-verified',
          race: 'Dwarf',
          subrace: 'Hill Dwarf',
          class: 'Fighter',
          level: 3,
        }),
      ],
      stats: [
        stats(
          'l3-verified',
          { constitution: 13, wisdom: 10 },
          { armor_class: 10, max_hit_points: 28, current_hit_points: 28 },
        ),
      ],
    });
    expect(verifiedPlans).toHaveLength(1);
    const verified = verifiedPlans[0] as ApplyRowPlan;
    expect(verified.newMaxHitPoints).toBe(31);
    expect(verified.newCurrentHitPoints).toBe(31);
    expect(verified.hpNotRecomputed).toBe(false);

    // The same row with a rolled max (30) matches neither formula: the scores
    // are still repaired, but HP is left exactly as stored — the server keeps
    // rolled level-up gains, and so does the apply.
    const { plans: rolledPlans, breakdown } = planScenario({
      characters: [
        character({
          id: 'l3-rolled',
          race: 'Dwarf',
          subrace: 'Hill Dwarf',
          class: 'Fighter',
          level: 3,
        }),
      ],
      stats: [
        stats(
          'l3-rolled',
          { constitution: 13, wisdom: 10 },
          { armor_class: 10, max_hit_points: 30, current_hit_points: 30 },
        ),
      ],
    });
    expect(breakdown.hpNotRecomputed).toBe(1);
    expect(rolledPlans).toHaveLength(1);
    const rolled = rolledPlans[0] as ApplyRowPlan;
    expect(rolled.newScores).toMatchObject({ constitution: 15, wisdom: 11 });
    expect(rolled.newMaxHitPoints).toBeNull();
    expect(rolled.newCurrentHitPoints).toBeNull();
    expect(applySetColumns(rolled)).not.toHaveProperty('max_hit_points');
    expect(applySetColumns(rolled)).not.toHaveProperty('current_hit_points');
  });

  it('leaves a hand-set AC alone while still repairing scores and HP', () => {
    // Stored AC 15 is not the server rule at the old scores (10 + DEX mod +2
    // = 12, no equipment): it was hand-set, so the apply must not overwrite
    // it — the character-armor-class module's rule.
    const { plans, breakdown } = planScenario({
      characters: [
        character({
          id: 'hand-ac',
          race: 'Dwarf',
          subrace: 'Hill Dwarf',
          class: 'Fighter',
        }),
      ],
      stats: [
        stats(
          'hand-ac',
          { strength: 12, dexterity: 14, constitution: 13, wisdom: 10 },
          { armor_class: 15, max_hit_points: 12, current_hit_points: 12 },
        ),
      ],
    });
    expect(breakdown.acNotRecomputed).toBe(1);
    expect(plans).toHaveLength(1);
    const plan = plans[0] as ApplyRowPlan;
    expect(plan.newScores).toMatchObject({ constitution: 15, wisdom: 11 });
    expect(plan.newArmorClass).toBeNull();
    expect(plan.newMaxHitPoints).toBe(13);
    expect(applySetColumns(plan)).not.toHaveProperty('armor_class');
  });

  it('recomputes a Draconic Sorcerer AC from the subclass row (per #1019)', () => {
    // Elf (+2 DEX) Draconic Sorcerer, no armour: unarmoured base 13 +
    // DEX mod (+2 at 14) = 15 stored; after the repair DEX 16 -> 13 + 3 = 16.
    // The draconic flag comes from the character_subclasses row, not from
    // classFeatures — the second source the server rule requires.
    const { plans } = planScenario({
      characters: [
        character({ id: 'drac-1', race: 'Elf', subrace: 'High Elf', class: 'Sorcerer' }),
      ],
      stats: [
        stats(
          'drac-1',
          { dexterity: 14, constitution: 12, intelligence: 13 },
          { armor_class: 15, max_hit_points: 8, current_hit_points: 8 },
        ),
      ],
      subclasses: [{ character_id: 'drac-1', subclass_name: 'Draconic Bloodline' }],
    });
    expect(plans).toHaveLength(1);
    const plan = plans[0] as ApplyRowPlan;
    expect(plan.newArmorClass).toBe(16);
    expect(plan.acNotRecomputed).toBe(false);
  });

  it('recomputes a Draconic Sorcerer AC from the classFeatures choice', () => {
    const { plans } = planScenario({
      characters: [
        character({
          id: 'drac-2',
          race: 'Elf',
          subrace: 'High Elf',
          class: 'Sorcerer',
          class_features: { 'sorcerous-origin': { choice: 'Draconic Bloodline (Fire)' } },
        }),
      ],
      stats: [
        stats(
          'drac-2',
          { dexterity: 14, constitution: 12, intelligence: 13 },
          { armor_class: 15, max_hit_points: 8, current_hit_points: 8 },
        ),
      ],
    });
    expect(plans).toHaveLength(1);
    expect((plans[0] as ApplyRowPlan).newArmorClass).toBe(16);
  });

  it('excludes a premade copy whose scores match its starter template', () => {
    // The copy stores the template's final scores verbatim, so the dry-run
    // counts it as needingRepair (upper bound: DEX 16 + 2 = 18, WIS 14 + 1
    // = 15) — but the apply must not touch it: it is already final.
    const copy = character({
      id: 'copy-1',
      race: 'Elf',
      subrace: 'Wood Elf',
      class: 'Fighter',
    });
    const copyStats = stats('copy-1', {
      strength: 12,
      dexterity: 16,
      constitution: 12,
      intelligence: 10,
      wisdom: 14,
      charisma: 10,
    });
    const { summary } = planRacialBonusBackfill({
      characters: [copy],
      stats: [copyStats],
      starterCharacterIds: new Set(),
      excludedCampaignCharacterIds: new Set(),
    });
    expect(summary.needingRepair).toBe(1); // dry-run still counts it (upper bound)

    const { plans, breakdown } = planScenario({
      characters: [copy],
      stats: [copyStats],
      templates: [template({})],
    });
    expect(breakdown.premadeCopyMatches).toBe(1);
    expect(breakdown.repairSet).toBe(0);
    expect(plans).toHaveLength(0);
  });

  it('repairs a row that differs from every template by one score', () => {
    // Same race/subrace/class as the template, but WIS 13 instead of 14:
    // not a copy of that template, so it is a wizard row and is repaired.
    const { plans, breakdown } = planScenario({
      characters: [
        character({
          id: 'wizard-near',
          race: 'Elf',
          subrace: 'Wood Elf',
          class: 'Fighter',
        }),
      ],
      stats: [
        stats('wizard-near', {
          strength: 12,
          dexterity: 16,
          constitution: 12,
          intelligence: 10,
          wisdom: 13,
          charisma: 10,
        }),
      ],
      templates: [template({})],
    });
    expect(breakdown.premadeCopyMatches).toBe(0);
    expect(breakdown.repairSet).toBe(1);
    expect(plans).toHaveLength(1);
    expect((plans[0] as ApplyRowPlan).newScores).toMatchObject({
      dexterity: 18,
      wisdom: 14,
    });
  });

  it('does not resurrect starter-flow or seeded rows in the repair set', () => {
    const { plans, breakdown } = planScenario({
      characters: [
        character({
          id: 'starter-1',
          race: 'Dwarf',
          subrace: 'Hill Dwarf',
          class: 'Fighter',
        }),
        character({
          id: 'seeded-1',
          race: 'Dwarf',
          subrace: 'Hill Dwarf',
          class: 'Fighter',
        }),
      ],
      stats: [
        stats('starter-1', { constitution: 13, wisdom: 10 }),
        stats('seeded-1', { constitution: 13, wisdom: 10 }),
      ],
      starterCharacterIds: new Set(['starter-1']),
      excludedCampaignCharacterIds: new Set(['seeded-1']),
    });
    expect(breakdown.repairSet).toBe(0);
    expect(plans).toHaveLength(0);
  });

  it('skips already-applied rows from the progress file, and re-plans them without it', () => {
    const dwarves = [
      character({
        id: 'dwarf-a',
        race: 'Dwarf',
        subrace: 'Hill Dwarf',
        class: 'Fighter',
      }),
      character({
        id: 'dwarf-b',
        race: 'Dwarf',
        subrace: 'Hill Dwarf',
        class: 'Fighter',
      }),
    ];
    const dwarfStats = [
      stats('dwarf-a', { constitution: 13, wisdom: 10 }),
      stats('dwarf-b', { constitution: 13, wisdom: 10 }),
    ];
    const first = planScenario({ characters: dwarves, stats: dwarfStats });
    expect(first.breakdown.repairSet).toBe(2);

    // Simulate run 1 applying dwarf-a: record it, save, reload, re-plan.
    const progressPath = join(mkdtempSync(join(tmpdir(), 'q253-apply-')), 'progress.json');
    let progress = emptyApplyProgress();
    progress = recordApplied(progress, first.plans[0] as ApplyRowPlan);
    saveApplyProgress(progressPath, progress);
    const loaded = loadApplyProgress(progressPath);
    expect(Object.keys(loaded.applied)).toEqual(['dwarf-a']);
    expect(loaded.applied['dwarf-a']?.newScores.constitution).toBe(15);

    const second = planScenario({
      characters: dwarves,
      stats: dwarfStats,
      alreadyAppliedIds: new Set(Object.keys(loaded.applied)),
    });
    expect(second.breakdown.alreadyApplied).toBe(1);
    expect(second.breakdown.repairSet).toBe(1);
    expect(second.plans.map((p) => p.characterId)).toEqual(['dwarf-b']);

    // A second run from a fresh directory, without the file, re-plans the
    // same rows — the file is what makes re-runs safe, so it must be kept.
    const fresh = planScenario({
      characters: dwarves,
      stats: dwarfStats,
      alreadyAppliedIds: new Set(Object.keys(loadApplyProgress(`${progressPath}-missing`).applied)),
    });
    expect(fresh.breakdown.repairSet).toBe(2);

    // A corrupt progress file is refused outright, never guessed at.
    writeFileSync(progressPath, 'not json', 'utf8');
    expect(() => loadApplyProgress(progressPath)).toThrow();
    rmSync(progressPath, { force: true });
  });

  it('refuses a row whose stored state changed after the plan (optimistic check)', () => {
    const { plans } = planScenario({
      characters: [
        character({
          id: 'dwarf-opt',
          race: 'Dwarf',
          subrace: 'Hill Dwarf',
          class: 'Fighter',
        }),
      ],
      stats: [
        stats(
          'dwarf-opt',
          { strength: 12, dexterity: 14, constitution: 13, wisdom: 10 },
          { armor_class: 12, max_hit_points: 12, current_hit_points: 12 },
        ),
      ],
    });
    expect(plans).toHaveLength(1);
    const plan = plans[0] as ApplyRowPlan;
    const current: CurrentStatsRow = {
      character_id: 'dwarf-opt',
      strength: 12,
      dexterity: 14,
      constitution: 13,
      intelligence: 10,
      wisdom: 10,
      charisma: 10,
      armor_class: 12,
      max_hit_points: 12,
      current_hit_points: 12,
    };
    expect(currentStatsMatch(current, plan)).toBe(true);
    expect(currentStatsMatch({ ...current, constitution: 15 }, plan)).toBe(false);
    expect(currentStatsMatch({ ...current, armor_class: 13 }, plan)).toBe(false);
    expect(currentStatsMatch({ ...current, max_hit_points: 13 }, plan)).toBe(false);
    expect(currentStatsMatch({ ...current, current_hit_points: 11 }, plan)).toBe(false);
  });

  it('keeps stored HP for a character with no resolvable class (null or empty)', () => {
    // B2: the server's recomputeDerivedStats gates the whole HP block on
    // findSrdClassForHitPoints — a classless row keeps its stored HP. The
    // shared formula would otherwise fall back to a d8 and write HP the
    // server never would. The scores are still repaired; only HP is left.
    const { plans } = planScenario({
      characters: [
        character({ id: 'classless-null', race: 'Dwarf', subrace: 'Hill Dwarf', class: null }),
        character({ id: 'classless-empty', race: 'Dwarf', subrace: 'Hill Dwarf', class: '' }),
      ],
      stats: [
        stats(
          'classless-null',
          { constitution: 13, wisdom: 10 },
          { armor_class: 10, max_hit_points: 12, current_hit_points: 12 },
        ),
        stats(
          'classless-empty',
          { constitution: 13, wisdom: 10 },
          { armor_class: 10, max_hit_points: 12, current_hit_points: 12 },
        ),
      ],
    });
    expect(plans).toHaveLength(2);
    for (const plan of plans) {
      expect(plan.newScores).toMatchObject({ constitution: 15, wisdom: 11 });
      expect(plan.newMaxHitPoints).toBeNull();
      expect(plan.newCurrentHitPoints).toBeNull();
      expect(plan.hpNotRecomputed).toBe(true);
      expect(plan.newArmorClass).toBe(10);
    }
  });

  it('adds the Tough feat to level-1 HP when it lives in class_features', () => {
    // B1 wiring: class_features is a snake_case Supabase column — the
    // fixture is shaped exactly as Supabase returns it, so this proves the
    // script reads the feat (a camelCase fixture would pass vacuously).
    const { plans } = planScenario({
      characters: [
        character({
          id: 'tough-dwarf',
          race: 'Dwarf',
          subrace: 'Hill Dwarf',
          class: 'Fighter',
          class_features: { 'feat:tough': { name: 'Tough' } },
        }),
      ],
      stats: [
        stats(
          'tough-dwarf',
          { constitution: 13, wisdom: 10 },
          { armor_class: 10, max_hit_points: 14, current_hit_points: 14 },
        ),
      ],
    });
    expect(plans).toHaveLength(1);
    const plan = plans[0] as ApplyRowPlan;
    // d10 + CON 1 + Dwarven Toughness 1 + Tough 2 = 14 at the old scores;
    // d10 + CON 2 + 1 + 2 = 15 at the repaired scores.
    expect(plan.newMaxHitPoints).toBe(15);
    expect(plan.newCurrentHitPoints).toBe(15);
    expect(plan.newArmorClass).toBe(10);
  });

  it('recomputes AC over worn leather armor, and adds Defense when the style is stored', () => {
    // B1 wiring again: fighting_styles is a snake_case Supabase column, and
    // the equipment rows are the Supabase select shape.
    const { plans } = planScenario({
      characters: [
        character({ id: 'armored-elf', race: 'Elf', subrace: 'High Elf', class: 'Fighter' }),
        character({
          id: 'armored-elf-defense',
          race: 'Elf',
          subrace: 'High Elf',
          class: 'Fighter',
          fighting_styles: ['Defense'],
        }),
      ],
      stats: [
        stats(
          'armored-elf',
          { dexterity: 14, constitution: 12 },
          { armor_class: 13, max_hit_points: 11, current_hit_points: 11 },
        ),
        stats(
          'armored-elf-defense',
          { dexterity: 14, constitution: 12 },
          { armor_class: 14, max_hit_points: 11, current_hit_points: 11 },
        ),
      ],
      equipment: [
        {
          character_id: 'armored-elf',
          item_name: 'Leather Armor',
          item_type: 'armor',
          equipped: true,
        },
        {
          character_id: 'armored-elf-defense',
          item_name: 'Leather Armor',
          item_type: 'armor',
          equipped: true,
        },
      ],
    });
    expect(plans).toHaveLength(2);
    const [plain, defense] = plans as [ApplyRowPlan, ApplyRowPlan];
    // Leather 11 + DEX 2 = 13 -> 11 + DEX 3 = 14.
    expect(plain.newArmorClass).toBe(14);
    // Defense adds +1 while wearing armor: 14 -> 15.
    expect(defense.newArmorClass).toBe(15);
    // CON is unchanged for High Elf, so HP is unchanged (d10 + 1 = 11).
    expect(plain.newMaxHitPoints).toBe(11);
    expect(defense.newMaxHitPoints).toBe(11);
  });

  it('ignores non-armor inventory rows and duplicate-name inventory rows in the AC kit', () => {
    // B3: the server's readArmorClassEquipment filters inventory rows to
    // armor/shield and drops names already on the sheet. Both junk rows
    // below would have inflated the old merge's recompute to 13 (leather
    // 11 + DEX 2) — exactly the stored (stale) AC — and the apply would
    // have written a wrong new AC. The server's kit has no equipped armor,
    // so the stored AC does not verify and is left alone.
    const { plans } = planScenario({
      characters: [
        character({ id: 'junk-type', race: 'Elf', subrace: 'High Elf', class: 'Fighter' }),
        character({ id: 'junk-dup', race: 'Elf', subrace: 'High Elf', class: 'Fighter' }),
      ],
      stats: [
        stats(
          'junk-type',
          { dexterity: 14, constitution: 12 },
          { armor_class: 13, max_hit_points: 11, current_hit_points: 11 },
        ),
        stats(
          'junk-dup',
          { dexterity: 14, constitution: 12 },
          { armor_class: 13, max_hit_points: 11, current_hit_points: 11 },
        ),
      ],
      equipment: [
        {
          character_id: 'junk-dup',
          item_name: 'Leather Armor',
          item_type: 'armor',
          equipped: false,
        },
      ],
      inventory: [
        {
          character_id: 'junk-type',
          name: 'Leather Armor',
          item_type: 'equipment',
          is_equipped: true,
        },
        { character_id: 'junk-dup', name: 'Leather Armor', item_type: 'armor', is_equipped: true },
      ],
    });
    expect(plans).toHaveLength(2);
    for (const plan of plans) {
      expect(plan.acNotRecomputed).toBe(true);
      expect(plan.newArmorClass).toBeNull();
      // The scores are still repaired — only the AC is unverifiable.
      expect(plan.newScores.dexterity).toBe(16);
    }
  });

  it('merges the AC kit like the server: all equipment rows, armor/shield inventory only, no duplicates', () => {
    const kit = armorClassEquipmentFor(
      [
        { character_id: 'x', item_name: 'Leather Armor', item_type: 'armor', equipped: false },
        { character_id: 'x', item_name: 'Longsword', item_type: 'weapon', equipped: true },
      ],
      [
        { character_id: 'x', name: 'leather armor', item_type: 'armor', is_equipped: true },
        { character_id: 'x', name: 'Rope', item_type: 'equipment', is_equipped: true },
        { character_id: 'x', name: 'Shield', item_type: 'shield', is_equipped: true },
      ],
    );
    // The duplicate 'leather armor' (case-insensitive name match) and the
    // non-armor Rope are dropped; the real Shield is kept; every equipment
    // row is kept, equipped or not.
    expect(kit.map((item) => item.item_name ?? item.name)).toEqual([
      'Leather Armor',
      'Longsword',
      'Shield',
    ]);
  });

  it('excludes a premade copy whose subrace is whitespace, matching a null-subrace template', () => {
    // planRow treats a whitespace subrace as null (trim() || null); the
    // template matcher must do the same, or the copy escapes the match.
    const { breakdown } = planScenario({
      characters: [character({ id: 'ws-copy', race: 'Elf', subrace: ' ', class: 'Fighter' })],
      stats: [
        stats('ws-copy', {
          strength: 12,
          dexterity: 16,
          constitution: 12,
          intelligence: 10,
          wisdom: 12,
          charisma: 10,
        }),
      ],
      templates: [
        template({
          race: 'Elf',
          subrace: null,
          class: 'Fighter',
          ability_scores: {
            strength: 12,
            dexterity: 16,
            constitution: 12,
            intelligence: 10,
            wisdom: 12,
            charisma: 10,
          },
        }),
      ],
    });
    expect(breakdown.premadeCopyMatches).toBe(1);
    expect(breakdown.repairSet).toBe(0);
  });

  it('refuses a progress file from another cutoff, an array, or a malformed entry', () => {
    const progressPath = join(mkdtempSync(join(tmpdir(), 'q253-apply-')), 'progress.json');

    const wrongCutoff = emptyApplyProgress();
    (wrongCutoff as unknown as { cutoff: string }).cutoff = '2026-01-01T00:00:00Z';
    saveApplyProgress(progressPath, wrongCutoff);
    expect(() => loadApplyProgress(progressPath)).toThrow(/not a v1/);

    const arrayApplied = emptyApplyProgress();
    (arrayApplied as unknown as { applied: unknown }).applied = [];
    saveApplyProgress(progressPath, arrayApplied);
    expect(() => loadApplyProgress(progressPath)).toThrow(/not a v1/);

    const malformedEntry = emptyApplyProgress();
    (malformedEntry as unknown as { applied: Record<string, unknown> }).applied = {
      'bad-id': {
        appliedAt: new Date().toISOString(),
        previousScores: {
          strength: 10,
          dexterity: 10,
          constitution: 13,
          intelligence: 10,
          wisdom: 10,
          charisma: 10,
        },
        // newScores and the derived stats are missing: the entry cannot say what was written.
      },
    };
    saveApplyProgress(progressPath, malformedEntry);
    expect(() => loadApplyProgress(progressPath)).toThrow(/malformed entry/);
    rmSync(progressPath, { force: true });
  });

  it('writes the progress file atomically: no tmp file is left behind', () => {
    const dir = mkdtempSync(join(tmpdir(), 'q253-apply-'));
    const progressPath = join(dir, 'progress.json');
    // Compare against the object that was saved, not a fresh one: the
    // timestamps are generated per emptyApplyProgress() call and can differ
    // by a millisecond.
    const progress = emptyApplyProgress();
    saveApplyProgress(progressPath, progress);
    expect(existsSync(`${progressPath}.tmp`)).toBe(false);
    expect(loadApplyProgress(progressPath)).toEqual(progress);
    rmSync(progressPath, { force: true });
  });

  it('applies one row inside a transaction: SELECT FOR UPDATE first, then the UPDATE with the planned SET', async () => {
    const { plans } = planScenario({
      characters: [
        character({
          id: 'dwarf-apply',
          race: 'Dwarf',
          subrace: 'Hill Dwarf',
          class: 'Fighter',
        }),
      ],
      stats: [
        stats(
          'dwarf-apply',
          { strength: 12, dexterity: 14, constitution: 13, wisdom: 10 },
          { armor_class: 12, max_hit_points: 12, current_hit_points: 12 },
        ),
      ],
    });
    expect(plans).toHaveLength(1);
    const plan = plans[0] as ApplyRowPlan;
    const current: CurrentStatsRow = {
      character_id: 'dwarf-apply',
      strength: 12,
      dexterity: 14,
      constitution: 13,
      intelligence: 10,
      wisdom: 10,
      charisma: 10,
      armor_class: 12,
      max_hit_points: 12,
      current_hit_points: 12,
    };
    const seen: string[] = [];
    await applyPlanAtomically(makeFakeSql(current, seen), plan);
    expect(seen).toHaveLength(3);
    expect(seen[0]).toContain('SELECT');
    expect(seen[0]).toContain('FOR UPDATE');
    expect(seen[0]).toContain('dwarf-apply');
    // The ledger row is written in the same transaction, before the UPDATE.
    expect(seen[1]).toContain('INSERT INTO data_repairs');
    expect(seen[1]).toContain('racial-ability-bonuses-253');
    expect(seen[1]).toContain('dwarf-apply');
    expect(seen[1]).toContain('ON CONFLICT (repair_name, character_id) DO NOTHING');
    expect(seen[2]).toContain('UPDATE character_stats');
    expect(seen[2]).toContain('dwarf-apply');
    expect(seen[2]).toContain('"strength" = 12');
    expect(seen[2]).toContain('"dexterity" = 14');
    expect(seen[2]).toContain('"constitution" = 15');
    expect(seen[2]).toContain('"wisdom" = 11');
    expect(seen[2]).toContain('"armor_class" = 12');
    expect(seen[2]).toContain('"max_hit_points" = 13');
    expect(seen[2]).toContain('"current_hit_points" = 13');
    expect(seen[2]).toContain('RETURNING character_id');
  });

  it('refuses the UPDATE when the stored row changed inside the transaction, or is gone', async () => {
    const { plans } = planScenario({
      characters: [
        character({
          id: 'dwarf-apply',
          race: 'Dwarf',
          subrace: 'Hill Dwarf',
          class: 'Fighter',
        }),
      ],
      stats: [
        stats(
          'dwarf-apply',
          { strength: 12, dexterity: 14, constitution: 13, wisdom: 10 },
          { armor_class: 12, max_hit_points: 12, current_hit_points: 12 },
        ),
      ],
    });
    const plan = plans[0] as ApplyRowPlan;
    const current: CurrentStatsRow = {
      character_id: 'dwarf-apply',
      strength: 12,
      dexterity: 14,
      constitution: 13,
      intelligence: 10,
      wisdom: 10,
      charisma: 10,
      armor_class: 12,
      max_hit_points: 12,
      current_hit_points: 12,
    };

    const changedSeen: string[] = [];
    await expect(
      applyPlanAtomically(makeFakeSql({ ...current, constitution: 15 }, changedSeen), plan),
    ).rejects.toThrow(/changed after dry-run/);
    expect(changedSeen).toHaveLength(1);

    const missingSeen: string[] = [];
    await expect(applyPlanAtomically(makeFakeSql(null, missingSeen), plan)).rejects.toThrow(
      /No character_stats row found/,
    );
    expect(missingSeen).toHaveLength(1);

    // A ledger row already exists for this character: the insert returns no
    // row, so the transaction throws before the UPDATE.
    const ledgerSeen: string[] = [];
    await expect(applyPlanAtomically(makeFakeSql(current, ledgerSeen, true), plan)).rejects.toThrow(
      /already in the data_repairs ledger/,
    );
    expect(ledgerSeen.some((sqlText) => sqlText.includes('UPDATE character_stats'))).toBe(false);
  });

  it('pre-flights the progress file: a bad path fails before the first commit', async () => {
    // B5: a persistently unwritable progress file must fail before any row
    // commits — otherwise every row would be applied unrecorded and a re-run
    // would double-apply them all.
    const { plans } = planScenario({
      characters: [
        character({ id: 'dwarf-a', race: 'Dwarf', subrace: 'Hill Dwarf', class: 'Fighter' }),
        character({ id: 'dwarf-b', race: 'Dwarf', subrace: 'Hill Dwarf', class: 'Fighter' }),
      ],
      stats: [
        stats(
          'dwarf-a',
          { constitution: 13, wisdom: 10 },
          { armor_class: 10, max_hit_points: 12, current_hit_points: 12 },
        ),
        stats(
          'dwarf-b',
          { constitution: 13, wisdom: 10 },
          { armor_class: 10, max_hit_points: 12, current_hit_points: 12 },
        ),
      ],
    });
    expect(plans).toHaveLength(2);
    const current: CurrentStatsRow = {
      character_id: 'dwarf-a',
      strength: 10,
      dexterity: 10,
      constitution: 13,
      intelligence: 10,
      wisdom: 10,
      charisma: 10,
      armor_class: 10,
      max_hit_points: 12,
      current_hit_points: 12,
    };
    const badPath = join(
      mkdtempSync(join(tmpdir(), 'q253-apply-')),
      'no-such-dir',
      'progress.json',
    );
    const seen: string[] = [];
    await expect(
      applyPlans(makeFakeSql(current, seen), plans, emptyApplyProgress(), badPath),
    ).rejects.toThrow(/ENOENT/);
    expect(seen).toHaveLength(0);
  });

  it('aborts the run when a progress save fails mid-run, after at most one unrecorded row', async () => {
    const { plans } = planScenario({
      characters: [
        character({ id: 'dwarf-a', race: 'Dwarf', subrace: 'Hill Dwarf', class: 'Fighter' }),
        character({ id: 'dwarf-b', race: 'Dwarf', subrace: 'Hill Dwarf', class: 'Fighter' }),
      ],
      stats: [
        stats(
          'dwarf-a',
          { constitution: 13, wisdom: 10 },
          { armor_class: 10, max_hit_points: 12, current_hit_points: 12 },
        ),
        stats(
          'dwarf-b',
          { constitution: 13, wisdom: 10 },
          { armor_class: 10, max_hit_points: 12, current_hit_points: 12 },
        ),
      ],
    });
    expect(plans).toHaveLength(2);
    const current: CurrentStatsRow = {
      character_id: 'dwarf-a',
      strength: 10,
      dexterity: 10,
      constitution: 13,
      intelligence: 10,
      wisdom: 10,
      charisma: 10,
      armor_class: 10,
      max_hit_points: 12,
      current_hit_points: 12,
    };
    const progressPath = join(mkdtempSync(join(tmpdir(), 'q253-apply-')), 'progress.json');
    // The first save is the pre-flight (succeeds); the second, after the
    // first row commits, throws — the run must stop, not continue.
    let saves = 0;
    const failingSave = (path: string, p: ApplyProgress): void => {
      saves += 1;
      if (saves === 2) throw new Error('disk full (test)');
      saveApplyProgress(path, p);
    };
    const seen: string[] = [];
    await expect(
      applyPlans(
        makeFakeSql(current, seen),
        plans,
        emptyApplyProgress(),
        progressPath,
        failingSave,
      ),
    ).rejects.toThrow(/applied but NOT recorded/);
    expect(saves).toBe(2);
    // Exactly one row committed (SELECT, ledger INSERT, UPDATE); the second row
    // was never attempted.
    expect(seen).toHaveLength(3);
    expect(seen[2]).toContain('UPDATE character_stats');
    // The file still holds only the pre-flight (empty) progress: the applied
    // row is unrecorded, which is why the run must stop here.
    expect(Object.keys(loadApplyProgress(progressPath).applied)).toEqual([]);
    rmSync(progressPath, { force: true });
  });

  it('applies every row and records it when the progress file is writable', async () => {
    const { plans } = planScenario({
      characters: [
        character({ id: 'dwarf-a', race: 'Dwarf', subrace: 'Hill Dwarf', class: 'Fighter' }),
        character({ id: 'dwarf-b', race: 'Dwarf', subrace: 'Hill Dwarf', class: 'Fighter' }),
      ],
      stats: [
        stats(
          'dwarf-a',
          { constitution: 13, wisdom: 10 },
          { armor_class: 10, max_hit_points: 12, current_hit_points: 12 },
        ),
        stats(
          'dwarf-b',
          { constitution: 13, wisdom: 10 },
          { armor_class: 10, max_hit_points: 12, current_hit_points: 12 },
        ),
      ],
    });
    expect(plans).toHaveLength(2);
    const current: CurrentStatsRow = {
      character_id: 'dwarf-a',
      strength: 10,
      dexterity: 10,
      constitution: 13,
      intelligence: 10,
      wisdom: 10,
      charisma: 10,
      armor_class: 10,
      max_hit_points: 12,
      current_hit_points: 12,
    };
    const progressPath = join(mkdtempSync(join(tmpdir(), 'q253-apply-')), 'progress.json');
    const seen: string[] = [];
    const result = await applyPlans(
      makeFakeSql(current, seen),
      plans,
      emptyApplyProgress(),
      progressPath,
    );
    expect(result.applied).toBe(2);
    expect(result.failed).toBe(0);
    expect(seen).toHaveLength(6);
    expect(Object.keys(loadApplyProgress(progressPath).applied).sort()).toEqual([
      'dwarf-a',
      'dwarf-b',
    ]);
    rmSync(progressPath, { force: true });
  });

  it('continues past a DB-write failure (nothing applied) but not past a save failure', async () => {
    // dwarf-b's plan expects DEX 14, but the stored row the fake returns
    // has DEX 10: its optimistic check fails, so nothing is applied for it
    // and the run continues — unlike a save failure, which aborts (above).
    const { plans } = planScenario({
      characters: [
        character({ id: 'dwarf-a', race: 'Dwarf', subrace: 'Hill Dwarf', class: 'Fighter' }),
        character({ id: 'dwarf-b', race: 'Dwarf', subrace: 'Hill Dwarf', class: 'Fighter' }),
      ],
      stats: [
        stats(
          'dwarf-a',
          { constitution: 13, wisdom: 10 },
          { armor_class: 10, max_hit_points: 12, current_hit_points: 12 },
        ),
        stats(
          'dwarf-b',
          { dexterity: 14, constitution: 13, wisdom: 10 },
          { armor_class: 12, max_hit_points: 12, current_hit_points: 12 },
        ),
      ],
    });
    expect(plans).toHaveLength(2);
    const current: CurrentStatsRow = {
      character_id: 'dwarf-a',
      strength: 10,
      dexterity: 10,
      constitution: 13,
      intelligence: 10,
      wisdom: 10,
      charisma: 10,
      armor_class: 10,
      max_hit_points: 12,
      current_hit_points: 12,
    };
    const progressPath = join(mkdtempSync(join(tmpdir(), 'q253-apply-')), 'progress.json');
    const seen: string[] = [];
    const result = await applyPlans(
      makeFakeSql(current, seen),
      plans,
      emptyApplyProgress(),
      progressPath,
    );
    expect(result.applied).toBe(1);
    expect(result.failed).toBe(1);
    // Two SELECTs (one per row) but only one UPDATE (dwarf-a's). The filter
    // is anchored: a SELECT … FOR UPDATE also contains "UPDATE".
    expect(seen).toHaveLength(4);
    expect(seen.filter((sql) => /^\s*UPDATE/i.test(sql))).toHaveLength(1);
    expect(Object.keys(loadApplyProgress(progressPath).applied)).toEqual(['dwarf-a']);
    rmSync(progressPath, { force: true });
  });

  it("reads past PostgREST's 1000-row cap, paging until a short page", async () => {
    // B6: an unbounded select silently truncates at 1000 rows. A table of
    // 2500 rows must come back whole (pages of 1000, 1000, 500), and a
    // table of exactly 2000 rows must come back whole too (pages of 1000,
    // 1000, then an empty page that ends the loop).
    const big = Array.from({ length: 2500 }, (_, i) => ({ id: `row-${i}` }));
    const readBig = await selectRows<{ id: string }>(
      makePagedClient({ characters: big }),
      'characters',
      'id',
    );
    expect(readBig).toHaveLength(2500);
    expect(readBig[0]?.id).toBe('row-0');
    expect(readBig[2499]?.id).toBe('row-2499');

    const exact = Array.from({ length: 2000 }, (_, i) => ({ id: `row-${i}` }));
    const readExact = await selectRows<{ id: string }>(
      makePagedClient({ characters: exact }),
      'characters',
      'id',
    );
    expect(readExact).toHaveLength(2000);

    const small = Array.from({ length: 500 }, (_, i) => ({ id: `row-${i}` }));
    const readSmall = await selectRows<{ id: string }>(
      makePagedClient({ characters: small }),
      'characters',
      'id',
    );
    expect(readSmall).toHaveLength(500);

    const readEmpty = await selectRows<{ id: string }>(
      makePagedClient({ characters: [] }),
      'characters',
      'id',
    );
    expect(readEmpty).toEqual([]);
  });

  it('orders every page by a unique key so OFFSET windows cannot overlap or skip', async () => {
    const orders: string[] = [];
    const client = {
      from: (_table: string) => ({
        select: (_columns: string) => ({
          order: (column: string) => {
            orders.push(column);
            return { range: () => Promise.resolve({ data: [], error: null }) };
          },
        }),
      }),
    } as unknown as Parameters<typeof selectRows>[0];
    await selectRows(client, 'characters', 'id');
    await selectRows(client, 'data_repairs', 'character_id', 'character_id');
    expect(orders).toEqual(['id', 'character_id']);
  });

  it('throws when a page read errors, instead of returning a partial table', async () => {
    const errorClient = {
      from: (_table: string) => ({
        select: (_columns: string) => ({
          order: (_column: string) => ({
            range: () => Promise.resolve({ data: null, error: { message: 'boom' } }),
          }),
        }),
      }),
    } as unknown as Parameters<typeof selectRows>[0];
    await expect(selectRows(errorClient, 'characters', 'id')).rejects.toThrow(
      /Could not read characters/,
    );
  });

  it('plans a row changed after the #250 fix, or with no updated_at, as manual review, not repair', () => {
    const rows = [
      character({
        id: 'edited',
        race: 'Dwarf',
        subrace: 'Hill Dwarf',
        class: 'Fighter',
        updated_at: '2026-10-20T09:00:00Z',
      }),
      character({
        id: 'untouched',
        race: 'Dwarf',
        subrace: 'Hill Dwarf',
        class: 'Fighter',
        updated_at: '2026-10-05T09:00:00Z',
      }),
      character({
        id: 'never-set',
        race: 'Dwarf',
        subrace: 'Hill Dwarf',
        class: 'Fighter',
        updated_at: null,
      }),
    ];
    const { rows: verdicts, summary } = planRacialBonusBackfill({
      characters: rows,
      stats: ['edited', 'untouched', 'never-set'].map((id) =>
        stats(id, { constitution: 13, wisdom: 10 }),
      ),
      starterCharacterIds: new Set(),
      excludedCampaignCharacterIds: new Set(),
    });
    const kinds = Object.fromEntries(verdicts.map((row) => [row.characterId, row.verdict.kind]));
    expect(kinds).toEqual({
      edited: 'needsManualReview',
      untouched: 'needsRepair',
      'never-set': 'needsManualReview',
    });
    expect(summary.needsManualReview).toBe(2);
    expect(summary.needingRepair).toBe(1);
  });

  it('records old and new armor class and hit points in the progress entry', () => {
    const { plans } = planScenario({
      characters: [
        character({ id: 'dwarf-a', race: 'Dwarf', subrace: 'Hill Dwarf', class: 'Fighter' }),
      ],
      stats: [
        stats(
          'dwarf-a',
          { constitution: 13, wisdom: 10 },
          { armor_class: 10, max_hit_points: 12, current_hit_points: 9 },
        ),
      ],
    });
    const plan = plans[0] as ApplyRowPlan;
    const entry = recordApplied(emptyApplyProgress(), plan).applied['dwarf-a'];
    expect(entry?.previousDerived).toEqual({
      armorClass: 10,
      maxHitPoints: 12,
      currentHitPoints: 9,
    });
    expect(entry?.newDerived).toEqual({
      armorClass: plan.newArmorClass ?? 10,
      maxHitPoints: plan.newMaxHitPoints ?? 12,
      currentHitPoints: plan.newCurrentHitPoints ?? 9,
    });
    expect(entry?.newDerived.maxHitPoints).toBe(13);
  });
});
