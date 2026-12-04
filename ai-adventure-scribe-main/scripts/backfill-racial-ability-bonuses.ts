#!/usr/bin/env bun
/* eslint-disable max-lines */
/* eslint-disable no-console */
/**
 * #253: counter + guarded apply for the #203 racial-bonus backfill.
 *
 * DRY RUN IS THE DEFAULT. This script performs ZERO database writes unless
 * `--apply` is passed explicitly. Running any repair on prod needs Rob's typed
 * line, and the apply is Hetzner's to run — this PR stays UNMERGED until Rob
 * decides (#253).
 *
 * After PR #250 (merged 2026-10-11T08:29:14Z, "fix(creation): keep racial ability
 * bonuses on save (#203)"), wizard-created characters store final ability scores
 * (racial bonus applied once at creation). Characters saved before the fix still
 * hold base scores, so their AC, HP and saves read low.
 *
 * What it counts (counts only — no names, ids, or other personal data):
 *   - scanned: all characters rows read.
 *   - candidates: created before the #250 merge, excluding starter-flow rows
 *     (game_sessions with a starter_campaign_id) and any --exclude-campaign ids
 *     (for seeded campaigns). Premade copies with no starter_campaign_id link
 *     are counted as candidates: their session carries a campaign_id but no
 *     starter link, so the script cannot tell them from wizard characters.
 *     Excluding them by starter_template_id does not work: #1744 (migration
 *     0040) landed 2026-11-28, but the column was added after the cutoff, so
 *     every pre-cutoff row has it null. The apply instead skips rows whose
 *     stored scores match a starter template (see below).
 *   - needingRepair: fixed race/subrace bonuses missing from stored scores.
 *     Reported per race/subrace with old -> new score deltas (capped at 20) and
 *     an unarmoured-base AC / level-1 HP preview: base AC = 10 + DEX modifier;
 *     level-1 HP = hit die + CON modifier + Dwarven Toughness. This is a
 *     preview only - the server's real derivation (#620,
 *     shared/creation-armor-class.ts, shared/level-1-hit-points.ts) is
 *     equipment-aware and also adds Draconic Resilience, the Tough feat,
 *     Unarmoured Defence and a 1 HP floor.
 *     This count is an UPPER BOUND: a row already at final scores is counted
 *     here, because the script cannot tell a base score from a final score
 *     from the stored row alone — the ability-score method is UI-only
 *     (Character.abilityScoreMethod, src/types/character.ts) and is not
 *     persisted, so no per-method check (e.g. a score above the method max)
 *     is available. A stored 17 could be a rolled base 17 or a base 15 + 2.
 *     The derived fields (AC, max HP) do not help either: creation computed
 *     them from whichever scores were current, so they are self-consistent in
 *     both states. A blind apply of the needingRepair count would corrupt any
 *     already-final rows among them — so the apply excludes premade copies
 *     and already-applied rows first, repairs scores for every remaining
 *     row, and writes AC/HP only when their stored values verify against
 *     the server rule (unverifiable derived fields are reported, not
 *     written).
 *   - alreadyCorrect: adding the fixed bonuses changes nothing for this row
 *     (e.g. every bonused ability is already at the 20 cap). Pre/post-fix is
 *     determined by the created_at cutoff, not by comparing scores: pre-fix
 *     wizard saves always wrote base scores, so stored+bonus is the correct
 *     repair inside the candidate set.
 *   - needsManualReview: Half-Elf / Variant Human / Custom Lineage. The chosen
 *     bonuses were never persisted (transformCharacterForStorage does not write
 *     racialAbilityChoices), so they cannot be reconstructed from the DB; a
 *     repair would be incomplete.
 *   - skipped: race/subrace not resolvable against src/data/races, missing
 *     character_stats row, or null stored scores.
 *
 * Reads are paginated (1000 rows per page) so no table is silently
 * truncated at PostgREST's default cap — an under-read would undercount the
 * dry run and could miss a starter-flow exclusion in the apply.
 *
 * The --apply mode (explicit flag only; never the default) repairs only rows
 * it can verify, in per-row Postgres transactions, and is idempotent-safe:
 *   1. Premade-copy exclusion: a needingRepair row whose (race, subrace,
 *      class, six stored scores) exactly equals a starter template's is a
 *      premade copy — the copy stores the template's scores verbatim
 *      (getAbilityScores is the same producer that seeds it) — so it is
 *      already final and is skipped, reported as `excludedPremadeCopy`.
 *      Name is deliberately NOT part of the match: a renamed copy still
 *      matches, and a wizard row that coincidentally matches all six scores
 *      errs safe (excluded from the repair set and counted in the
 *      premade-copy line — it stays unrepaired). Residual risk: a premade
 *      copy edited after creation (e.g. a level-up ASI changed a score), or
 *      a copy of a template that was itself edited after the copy was
 *      seeded, no longer matches its template and could be repaired as if
 *      it were a wizard row. The review gate is the dry run: Hetzner runs
 *      it first and reviews the counts, and the --apply invocation prints
 *      the repair set before the first write — but the counts are the
 *      review, not a per-row list; no row list is ever printed, by design.
 *   2. Progress file: `--progress-file <path>` (default
 *      `./backfill-racial-ability-bonuses-253-progress.json`) records every
 *      applied characterId with its pre/post scores and timestamp, written
 *      after each successful row transaction. Rows in the file are skipped as
 *      `alreadyApplied` in BOTH modes, so a second run changes nothing. The
 *      file is the durable record and the audit receipt — Hetzner keeps it.
 *      A run from a fresh directory without the file re-plans the same rows,
 *      so the script always prints the plan + counts first and requires
 *      --apply; the file is what makes re-runs safe. It contains character
 *      UUIDs — a local operator artifact, never committed, never posted, and
 *      no repair-set row list is ever printed (a failed row's id appears
 *      only in its own error line). The write is atomic (tmp file + rename),
 *      so a crash cannot corrupt the record — but one hole remains: if the
 *      process dies between a row's commit and the progress-file write, that
 *      row is applied but unrecorded in the file. Its data_repairs ledger row
 *      was committed in the same transaction, so a re-run still skips it
 *      (the file is the second record, the ledger the first). Two guards bound it: the apply pre-flights the file
 *      (writes it once before the first commit, so a bad path fails before
 *      anything is applied), and a save failure mid-run aborts the run
 *      instead of continuing — so at most one row is ever unrecorded in a
 *      single run. A connection dying during COMMIT is the same single-row
 *      case (counted failed, possibly committed). One operator, one run at a
 *      time: two concurrent --apply runs load the file once and rewrite it
 *      wholesale, so one run's records can clobber the other's. Hetzner
 *      verifies the post-run counts before re-running.
 *   3. Derived-field verification, following the server's derived-stat rules
 *      (server-bun/src/services/character-service.ts `recomputeServerDerivedStats`):
 *      AC is recomputed with `computeServerArmorClass` (new scores + the
 *      character's real equipment — merged across character_equipment and
 *      inventory_items exactly as the server's readArmorClassEquipment does
 *      — fighting_styles, draconic flag from class_features OR a
 *      character_subclasses row, per #1019) and written only when the stored
 *      AC equals the recompute at the OLD scores — that proves the stored AC
 *      is rule-derived; a hand-set or stale AC is left alone and reported.
 *      HP is recomputed with `computeMaxHitPointsForLevel` at the final CON
 *      and written only when the stored max matches the server's fingerprint
 *      (the level-1 formula OR the for-level formula at the base CON; level 1
 *      is unconditional, no level-up has happened yet). A stored max matching
 *      neither was written from rolled level-up gains and is kept as stored.
 *      A character without a resolvable class keeps its stored HP, as the
 *      server does. Current HP follows the server's upsert rule (full -> new
 *      max, else min(current, newMax)) when max HP is updated. Eldritch
 *      Knight / Arcane Trickster resolve to their parent class
 *      (`findSrdClassForHitPoints`), so their HP recomputes too. Known
 *      divergences from the server: a stored AC of null is left alone (the
 *      server would derive it — under-repair, not corruption); the Tough
 *      feat is only read from class_features (there is no feats column on
 *      characters); the optimistic check covers character_stats only, so a
 *      class_features change in the plan-to-apply window slips through
 *      (equipment changes are caught via the stored-AC canary when the
 *      server has already recomputed AC after the change).
 *   4. Optimistic old-state check: each row is repaired inside a Postgres
 *      transaction (`SELECT ... FOR UPDATE`, then an UPDATE that expects
 *      exactly one row) that verifies every character_stats value the apply
 *      writes is unchanged since the dry-run read; a concurrent edit aborts
 *      that row with no write. A class/level/subrace change in the
 *      plan-to-apply window slips through (the check covers character_stats
 *      only) — the scores are class-independent, and the next server
 *      recompute re-derives AC, while HP follows the server's own fingerprint
 *      rule (a class change can leave HP as stored).
 *
 * Usage:
 *   bun scripts/backfill-racial-ability-bonuses.ts [--exclude-campaign <id> ...]
 *   bun scripts/backfill-racial-ability-bonuses.ts --apply --expect-repair-set <N> [--progress-file <path>]
 *
 * --expect-repair-set <N> is required with --apply: N is the dry run's
 * "Repair set for --apply" count. Any other plan count stops the run before
 * the first write.
 *
 * Re-run safety (#253 review): each repair writes a row in the data_repairs
 * ledger (migration 0047) in the SAME transaction as the score UPDATE. A row
 * already in the ledger is planned as already applied, and the insert's
 * primary key rolls the transaction back if one slips through, so a second run
 * cannot add the bonus twice even if the progress file is lost. The progress
 * file also records the old and new armor_class, max and current hit points,
 * so a revert can restore every column the apply wrote.
 *
 * A character whose characters.updated_at is after the #250 fix may already
 * hold the bonus (a level-up or edit re-saves the scores), so it is planned as
 * manual review, never repaired.
 *
 * Requires SUPABASE_URL (or VITE_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY (see server-bun/.env) for
 * read-only access. --apply additionally requires DATABASE_URL for the
 * transactional writes. server-bun/.env is loaded as a fallback like the other
 * backfill scripts.
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { config } from 'dotenv';
import postgres from 'postgres';

import {
  isAlreadyOnSheet,
  sheetItemNameSet,
} from '../server-bun/src/services/character/sheet-item-names.ts';
import { abilityModifier } from '../shared/ability-modifier.ts';
import { isDraconicBloodline } from '../shared/class-feature-choices.ts';
import { computeServerArmorClass } from '../shared/creation-armor-class.ts';
import {
  computeLevel1MaxHitPoints,
  computeMaxHitPointsForLevel,
  findSrdClassForHitPoints,
  hasToughFeat,
} from '../shared/level-1-hit-points.ts';
import { lookupRaces } from '../src/data/races/index.ts';
import { getAbilityScores } from '../src/services/character/starter-character-seeding.ts';

import type { ArmorClassEquipmentItem } from '../shared/armor-class.ts';

export type PostgresClient = ReturnType<typeof postgres>;

config();
config({ path: join(process.cwd(), 'server-bun/.env') });

/** PR #250 merge timestamp: wizard saves before this hold base ability scores. */
export const RACIAL_BONUS_FIX_CUTOFF_ISO = '2026-10-11T08:29:14Z';

const ABILITIES = [
  'strength',
  'dexterity',
  'constitution',
  'intelligence',
  'wisdom',
  'charisma',
] as const;

type AbilityName = (typeof ABILITIES)[number];
type AbilityBonusMap = Record<AbilityName, number>;

const zeroBonuses = (): AbilityBonusMap => ({
  strength: 0,
  dexterity: 0,
  constitution: 0,
  intelligence: 0,
  wisdom: 0,
  charisma: 0,
});

function toBonusMap(increase: Partial<Record<string, number>> | undefined): AbilityBonusMap {
  const out = zeroBonuses();
  if (!increase) return out;
  for (const ability of ABILITIES) {
    const value = increase[ability];
    if (typeof value === 'number' && Number.isFinite(value)) out[ability] = value;
  }
  return out;
}

interface SubraceLookup {
  name: string;
  bonuses: AbilityBonusMap;
  toughness: boolean;
  hasChoices: boolean;
}

interface RaceLookup {
  raceName: string;
  bonuses: AbilityBonusMap;
  toughness: boolean;
  hasChoices: boolean;
  subraces: Map<string, SubraceLookup>;
}

const normalizeName = (name: string): string => name.trim().toLowerCase();

/**
 * Build the stored-name -> fixed-bonus lookup from the real race data
 * (src/data/races), so the script can never drift from what the wizard offers.
 * `hasChoices` marks races whose bonus partly comes from player choices that are
 * not persisted (Half-Elf, Variant Human, Custom Lineage) — those rows need
 * manual review.
 */
export function buildRaceBonusLookup(): Map<string, RaceLookup> {
  const map = new Map<string, RaceLookup>();
  for (const race of lookupRaces) {
    const subraces = new Map<string, SubraceLookup>();
    for (const subrace of race.subraces ?? []) {
      subraces.set(normalizeName(subrace.name), {
        name: subrace.name,
        bonuses: toBonusMap(subrace.abilityScoreIncrease),
        toughness: (subrace.traits ?? []).includes('Dwarven Toughness'),
        hasChoices: subrace.id === 'variant-human' || subrace.id === 'custom-lineage',
      });
    }
    map.set(normalizeName(race.name), {
      raceName: race.name,
      bonuses: toBonusMap(race.abilityScoreIncrease),
      toughness: (race.traits ?? []).includes('Dwarven Toughness'),
      hasChoices: race.id === 'half-elf',
      subraces,
    });
  }
  return map;
}

export interface BackfillCharacterRow {
  id: string;
  race: string | null;
  subrace: string | null;
  class: string | null;
  level: number | null;
  created_at: string | null;
  /**
   * Last change to the character row. A row changed after the #250 fix may
   * already hold the bonus (a level-up or edit re-saves the scores), so planRow
   * sends it to manual review instead of repair.
   */
  updated_at?: string | null;
  /** jsonb; only read for the apply path (fighting_styles, Draconic, Tough). */
  class_features?: unknown;
  /** jsonb; only read for the apply path (AC recompute). */
  fighting_styles?: unknown;
}

export interface BackfillStatsRow {
  character_id: string;
  strength: number | null;
  dexterity: number | null;
  constitution: number | null;
  intelligence: number | null;
  wisdom: number | null;
  charisma: number | null;
  armor_class: number | null;
  max_hit_points: number | null;
  current_hit_points: number | null;
}

export interface RepairPlan {
  raceName: string;
  subraceName: string | null;
  oldScores: AbilityBonusMap;
  newScores: AbilityBonusMap;
  oldArmorClass: number | null;
  newArmorClass: number;
  oldMaxHitPoints: number | null;
  /** Null when the class cannot be resolved or the character is past level 1. */
  newMaxHitPoints: number | null;
  toughnessApplied: boolean;
}

export type RowVerdict =
  | { kind: 'needsRepair'; plan: RepairPlan }
  | { kind: 'alreadyCorrect' }
  | { kind: 'needsManualReview'; reason: string }
  | { kind: 'skipped'; reason: string };

function storedScores(stats: BackfillStatsRow): AbilityBonusMap | null {
  const out = zeroBonuses();
  for (const ability of ABILITIES) {
    const value = stats[ability];
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    out[ability] = value;
  }
  return out;
}

/**
 * Decide what a single pre-fix character row needs. Pure: no I/O, so it can be
 * checked without a database. Mirrors the save path: bonuses folded into scores
 * once, capped at 20, with an unarmoured-base AC / level-1 HP preview (AC =
 * 10 + DEX mod; level-1 HP = hit die + CON mod + Dwarven Toughness). The
 * preview is a simplification of the server's rule (#250, #620): the server
 * also accounts for equipment, Draconic Resilience, the Tough feat,
 * Unarmoured Defence and a 1 HP floor (shared/creation-armor-class.ts,
 * shared/level-1-hit-points.ts).
 */
export function planRow(
  character: BackfillCharacterRow,
  stats: BackfillStatsRow | undefined,
  lookup: Map<string, RaceLookup>,
): RowVerdict {
  if (!stats) return { kind: 'skipped', reason: 'character_stats row is missing' };

  const raceName = character.race?.trim();
  if (!raceName) return { kind: 'skipped', reason: 'race is null or empty' };
  const race = lookup.get(normalizeName(raceName));
  if (!race) return { kind: 'skipped', reason: `race "${raceName}" not in src/data/races` };

  let subrace: SubraceLookup | null = null;
  const subraceName = character.subrace?.trim() || null;
  if (subraceName) {
    const found = race.subraces.get(normalizeName(subraceName));
    if (!found)
      return { kind: 'skipped', reason: `subrace "${subraceName}" not under race "${raceName}"` };
    subrace = found;
  }

  if (race.hasChoices || subrace?.hasChoices) {
    return {
      kind: 'needsManualReview',
      reason:
        'Half-Elf / Variant Human / Custom Lineage: chosen bonuses were never persisted ' +
        '(transformCharacterForStorage does not write racialAbilityChoices), ' +
        'so the full bonus cannot be reconstructed from the DB',
    };
  }

  const stored = storedScores(stats);
  if (!stored) return { kind: 'skipped', reason: 'stored ability score is null' };

  const total: AbilityBonusMap = zeroBonuses();
  for (const ability of ABILITIES) {
    total[ability] = race.bonuses[ability] + (subrace?.bonuses[ability] ?? 0);
  }

  const newScores = zeroBonuses();
  let changed = false;
  for (const ability of ABILITIES) {
    newScores[ability] = Math.min(stored[ability] + total[ability], 20);
    if (newScores[ability] !== stored[ability]) changed = true;
  }
  if (!changed) return { kind: 'alreadyCorrect' };

  // A character saved after the #250 fix (a level-up, an edit) may already hold
  // the bonus; the stored scores alone cannot tell base from final, so a repair
  // here could add it twice. Leave it to a person.
  // Fail closed: a missing or unparseable updated_at cannot prove the row is untouched.
  // `undefined` means the caller did not select the column (the dry-run unit fixtures); the real
  // run always selects it, so a null there is a real missing value.
  const changedAt = character.updated_at ? Date.parse(character.updated_at) : Number.NaN;
  if (
    character.updated_at !== undefined &&
    !(changedAt <= Date.parse(RACIAL_BONUS_FIX_CUTOFF_ISO))
  ) {
    return {
      kind: 'needsManualReview',
      reason:
        `character changed after the #250 fix, or updated_at is missing (updated_at ${character.updated_at ?? 'null'}): ` +
        'the stored scores may already include the racial bonus',
    };
  }

  const toughness = race.toughness || subrace?.toughness || false;
  const newArmorClass = 10 + abilityModifier(newScores.dexterity);

  let newMaxHitPoints: number | null = null;
  if (character.level === 1) {
    // findSrdClassForHitPoints (not findSrdClass): Eldritch Knight resolves to
    // Fighter and Arcane Trickster to Rogue, so their level-1 HP recomputes
    // instead of reading null.
    const classData = findSrdClassForHitPoints(character.class);
    if (classData) {
      newMaxHitPoints =
        classData.hitDie + abilityModifier(newScores.constitution) + (toughness ? 1 : 0);
    }
  }

  return {
    kind: 'needsRepair',
    plan: {
      raceName: race.raceName,
      subraceName,
      oldScores: stored,
      newScores,
      oldArmorClass: stats.armor_class,
      newArmorClass,
      oldMaxHitPoints: stats.max_hit_points,
      newMaxHitPoints,
      toughnessApplied: toughness,
    },
  };
}

export interface RacialBonusBackfillSummary {
  scanned: number;
  excludedStarterFlow: number;
  excludedSeededCampaign: number;
  candidates: number;
  needingRepair: number;
  alreadyCorrect: number;
  needsManualReview: number;
  skipped: number;
  /** needingRepair grouped by "Race / Subrace". */
  byRace: Map<string, number>;
  /** skipped / manual-review grouped by reason. */
  byReason: Map<string, number>;
  /** needingRepair rows whose level-1 HP could not be recomputed (class unknown). */
  hpNotRecomputable: number;
}

export function summarizeVerdicts(
  verdicts: RowVerdict[],
  scanned: number,
  excludedStarterFlow: number,
  excludedSeededCampaign: number,
): RacialBonusBackfillSummary {
  const summary: RacialBonusBackfillSummary = {
    scanned,
    excludedStarterFlow,
    excludedSeededCampaign,
    candidates: verdicts.length,
    needingRepair: 0,
    alreadyCorrect: 0,
    needsManualReview: 0,
    skipped: 0,
    byRace: new Map(),
    byReason: new Map(),
    hpNotRecomputable: 0,
  };
  const bump = (map: Map<string, number>, key: string): void => {
    map.set(key, (map.get(key) ?? 0) + 1);
  };
  for (const verdict of verdicts) {
    switch (verdict.kind) {
      case 'needsRepair': {
        summary.needingRepair += 1;
        const label = verdict.plan.subraceName
          ? `${verdict.plan.raceName} / ${verdict.plan.subraceName}`
          : verdict.plan.raceName;
        bump(summary.byRace, label);
        if (verdict.plan.newMaxHitPoints === null) summary.hpNotRecomputable += 1;
        break;
      }
      case 'alreadyCorrect':
        summary.alreadyCorrect += 1;
        break;
      case 'needsManualReview':
        summary.needsManualReview += 1;
        bump(summary.byReason, verdict.reason);
        break;
      case 'skipped':
        summary.skipped += 1;
        bump(summary.byReason, verdict.reason);
        break;
    }
  }
  return summary;
}

export interface BackfillInput {
  characters: BackfillCharacterRow[];
  stats: BackfillStatsRow[];
  starterCharacterIds: Set<string>;
  excludedCampaignCharacterIds: Set<string>;
  cutoffIso?: string;
}

/** Build per-row verdicts for the candidate set. Pure: no I/O. */
export function planRacialBonusBackfill(input: BackfillInput): {
  verdicts: RowVerdict[];
  summary: RacialBonusBackfillSummary;
  /**
   * The same verdicts paired with their character id, in the same order as
   * `verdicts` — the apply planner needs the id, and RowVerdict does not carry
   * it. Kept parallel (rows[i].verdict === verdicts[i]) so existing callers
   * that only read `verdicts` are unaffected.
   */
  rows: { characterId: string; verdict: RowVerdict }[];
} {
  const cutoff = input.cutoffIso ?? RACIAL_BONUS_FIX_CUTOFF_ISO;
  const cutoffMs = Date.parse(cutoff);
  const lookup = buildRaceBonusLookup();
  const statsById = new Map(input.stats.map((row) => [row.character_id, row]));

  let excludedStarterFlow = 0;
  let excludedSeededCampaign = 0;
  const verdicts: RowVerdict[] = [];
  const rows: { characterId: string; verdict: RowVerdict }[] = [];

  for (const character of input.characters) {
    if (input.starterCharacterIds.has(character.id)) {
      excludedStarterFlow += 1;
      continue;
    }
    if (input.excludedCampaignCharacterIds.has(character.id)) {
      excludedSeededCampaign += 1;
      continue;
    }
    // No created_at (or unparseable): cannot prove pre-fix, so include it — the
    // stored-vs-expected self-check in planRow is the real determinant.
    // Compare as timestamps: Supabase returns "+00:00" offsets while the cutoff
    // uses "Z", and those do not compare correctly as raw strings.
    if (character.created_at) {
      const createdMs = Date.parse(character.created_at);
      if (!Number.isNaN(createdMs) && createdMs >= cutoffMs) continue;
    }
    const verdict = planRow(character, statsById.get(character.id), lookup);
    verdicts.push(verdict);
    rows.push({ characterId: character.id, verdict });
  }

  return {
    verdicts,
    summary: summarizeVerdicts(
      verdicts,
      input.characters.length,
      excludedStarterFlow,
      excludedSeededCampaign,
    ),
    rows,
  };
}

export interface CharacterEquipmentRow {
  character_id: string;
  item_name: string | null;
  item_type: string | null;
  equipped: boolean | null;
}

export interface CharacterInventoryRow {
  character_id: string;
  name: string | null;
  item_type: string | null;
  is_equipped: boolean | null;
}

export interface CharacterSubclassRow {
  character_id: string;
  subclass_name: string | null;
}

/**
 * A starter_character_templates row, as Supabase returns it. Only the fields
 * the template match needs; ability_scores is the jsonb the seed SQL writes
 * (getAbilityScores also accepts the camelCase key, for seed files that use
 * it — the same producer that seeds the copy).
 */
export interface PremadeTemplateRow {
  name: string | null;
  race: string | null;
  subrace: string | null;
  class: string | null;
  ability_scores: Record<string, number> | null;
  abilityScores?: Record<string, number> | null;
}

function scoresEqual(left: AbilityBonusMap, right: AbilityBonusMap): boolean {
  return ABILITIES.every((ability) => left[ability] === right[ability]);
}

/**
 * Find the candidate rows that are premade copies, not wizard characters: a
 * copy stores its template's scores verbatim (buildStarterCharacterSeed copies
 * getAbilityScores(template) into the row), so a row whose (race, subrace,
 * class, six stored scores) exactly equals a template's is already final.
 * Name is deliberately NOT part of the match: a renamed copy still matches,
 * and a wizard row that coincidentally matches all six scores errs safe
 * (excluded from the repair set and counted in the premade-copy line — it
 * stays unrepaired). A template that cannot be normalized could never have
 * been seeded either; it is skipped with a warning rather than failing the
 * whole run. (Not strictly pure: a malformed template also trips the seeding
 * path's client-failure report, via getAbilityScores ->
 * normalizeAbilityScores -> reportAndThrow — the same report the starter
 * flow itself would file for that template.)
 */
export function findPremadeCopyMatches(
  characters: BackfillCharacterRow[],
  stats: BackfillStatsRow[],
  templates: PremadeTemplateRow[],
): Set<string> {
  const statsById = new Map(stats.map((row) => [row.character_id, row]));
  const normalized: {
    race: string;
    subrace: string | null;
    class: string;
    scores: AbilityBonusMap;
  }[] = [];
  for (const template of templates) {
    if (!template.name || !template.race || !template.class) continue;
    try {
      const scores = getAbilityScores({
        name: template.name,
        race: template.race,
        subrace: template.subrace,
        class: template.class,
        ability_scores: template.ability_scores ?? undefined,
        abilityScores: template.abilityScores ?? undefined,
      });
      normalized.push({
        race: normalizeName(template.race),
        subrace: template.subrace?.trim() ? normalizeName(template.subrace) : null,
        class: normalizeName(template.class),
        scores: {
          strength: scores.strength,
          dexterity: scores.dexterity,
          constitution: scores.constitution,
          intelligence: scores.intelligence,
          wisdom: scores.wisdom,
          charisma: scores.charisma,
        },
      });
    } catch {
      console.warn(`Skipping starter template "${template.name}" (unreadable ability_scores).`);
    }
  }
  const matches = new Set<string>();
  for (const character of characters) {
    const row = statsById.get(character.id);
    const stored = row ? storedScores(row) : null;
    if (!stored || !character.race || !character.class) continue;
    const race = normalizeName(character.race);
    const subrace = character.subrace?.trim() ? normalizeName(character.subrace) : null;
    const klass = normalizeName(character.class);
    if (
      normalized.some(
        (template) =>
          template.race === race &&
          template.subrace === subrace &&
          template.class === klass &&
          scoresEqual(template.scores, stored),
      )
    ) {
      matches.add(character.id);
    }
  }
  return matches;
}

export interface ApplyRowPlan {
  characterId: string;
  previousScores: AbilityBonusMap;
  newScores: AbilityBonusMap;
  previousArmorClass: number | null;
  /** Null = leave the stored AC alone (not verified against the server rule). */
  newArmorClass: number | null;
  previousMaxHitPoints: number | null;
  /** Null = leave the stored max HP alone (rolled gains / hand-set). */
  newMaxHitPoints: number | null;
  previousCurrentHitPoints: number | null;
  /** Null = leave the stored current HP alone. */
  newCurrentHitPoints: number | null;
  acNotRecomputed: boolean;
  hpNotRecomputed: boolean;
}

export interface ApplyBreakdown {
  alreadyApplied: number;
  premadeCopyMatches: number;
  repairSet: number;
  acNotRecomputed: number;
  hpNotRecomputed: number;
}

/**
 * Decide what the apply writes for one needingRepair row, following the
 * server's derived-stat rules (character-service.ts `recomputeServerDerivedStats`). AC is written only when the stored AC equals the
 * server rule at the OLD scores — that proves the stored AC is rule-derived;
 * a hand-set or stale AC is left alone. HP is written only when the stored
 * max matches the server's fingerprint at the base CON (level-1 formula OR
 * for-level formula; level 1 is unconditional, no level-up has happened yet);
 * a stored max matching neither was written from rolled level-up gains and is
 * kept as stored. Current HP follows the server's upsert rule (full -> new
 * max, else min(current, newMax)) when max HP is updated. Pure: no I/O.
 */
export function planApplyRow(input: {
  character: BackfillCharacterRow;
  stats: BackfillStatsRow;
  plan: RepairPlan;
  equipment: ArmorClassEquipmentItem[];
  subclasses: CharacterSubclassRow[];
}): ApplyRowPlan {
  const { character, stats, plan } = input;
  const oldScores = plan.oldScores;
  const newScores = plan.newScores;

  // Draconic Resilience needs the subclass from BOTH sources (see #1019):
  // the sorcerous-origin choice in class_features, or a character_subclasses
  // row. The Tough feat is only readable from class_features here (there is
  // no feats column on characters); a row whose Tough feat lives elsewhere
  // fails the HP fingerprint below and keeps its stored HP.
  const draconic =
    isDraconicBloodline(character.class_features) ||
    input.subclasses.some((row) => row.subclass_name === 'Draconic Bloodline');
  const scoresFor = (
    scores: AbilityBonusMap,
  ): {
    dexterity: number;
    constitution: number;
    wisdom: number;
  } => ({
    dexterity: scores.dexterity,
    constitution: scores.constitution,
    wisdom: scores.wisdom,
  });

  let newArmorClass: number | null = null;
  let acNotRecomputed = false;
  if (stats.armor_class === null) {
    acNotRecomputed = true;
  } else {
    const acAtOld = computeServerArmorClass(
      character.class,
      scoresFor(oldScores),
      input.equipment,
      character.fighting_styles,
      draconic,
    );
    if (stats.armor_class === acAtOld) {
      newArmorClass = computeServerArmorClass(
        character.class,
        scoresFor(newScores),
        input.equipment,
        character.fighting_styles,
        draconic,
      );
    } else {
      acNotRecomputed = true;
    }
  }

  let newMaxHitPoints: number | null = null;
  let hpNotRecomputed = false;
  const tough = hasToughFeat(undefined, character.class_features);
  const options = { draconicBloodline: draconic, tough };
  const level = character.level ?? 1;
  try {
    if (!findSrdClassForHitPoints(character.class)) {
      // A character without a resolvable class keeps its stored HP (the
      // server's rule in recomputeServerDerivedStats): the update path must not
      // rewrite HP it cannot derive. computeMaxHitPointsForLevel would
      // otherwise fall back to a d8 for a null/empty class and write HP the
      // server never would.
      hpNotRecomputed = true;
    } else if (level === 1) {
      newMaxHitPoints = computeMaxHitPointsForLevel(
        character.class,
        newScores.constitution,
        character.subrace,
        1,
        options,
      );
    } else if (stats.max_hit_points !== null) {
      const baseLevel1 = computeLevel1MaxHitPoints(
        character.class,
        oldScores.constitution,
        character.subrace,
        options,
      );
      const baseForLevel = computeMaxHitPointsForLevel(
        character.class,
        oldScores.constitution,
        character.subrace,
        level,
        options,
      );
      if (stats.max_hit_points === baseLevel1 || stats.max_hit_points === baseForLevel) {
        newMaxHitPoints = computeMaxHitPointsForLevel(
          character.class,
          newScores.constitution,
          character.subrace,
          level,
          options,
        );
      } else {
        hpNotRecomputed = true;
      }
    } else {
      hpNotRecomputed = true;
    }
  } catch {
    // Unresolvable class: the server's HP functions throw; leave HP alone.
    newMaxHitPoints = null;
    hpNotRecomputed = true;
  }

  let newCurrentHitPoints: number | null = null;
  if (newMaxHitPoints !== null) {
    if (stats.current_hit_points === null || stats.current_hit_points === stats.max_hit_points) {
      newCurrentHitPoints = newMaxHitPoints;
    } else {
      newCurrentHitPoints = Math.min(stats.current_hit_points, newMaxHitPoints);
    }
  }

  return {
    characterId: character.id,
    previousScores: oldScores,
    newScores,
    previousArmorClass: stats.armor_class,
    newArmorClass,
    previousMaxHitPoints: stats.max_hit_points,
    newMaxHitPoints,
    previousCurrentHitPoints: stats.current_hit_points,
    newCurrentHitPoints,
    acNotRecomputed,
    hpNotRecomputed,
  };
}

export interface ApplyPlanInput {
  rows: { characterId: string; verdict: RowVerdict }[];
  characters: BackfillCharacterRow[];
  stats: BackfillStatsRow[];
  equipment: CharacterEquipmentRow[];
  inventory: CharacterInventoryRow[];
  subclasses: CharacterSubclassRow[];
  premadeCopyIds: Set<string>;
  alreadyAppliedIds: Set<string>;
}

/**
 * The equipment kit the armour-class rule reads, merged across the two
 * tables exactly as the server's readArmorClassEquipment does
 * (server-bun/src/services/character/character-armor-class.ts): every
 * character_equipment row, plus inventory_items rows whose item_type is
 * 'armor' or 'shield' (the server's ARMOR_ITEM_TYPES filter, exact match)
 * and whose name is not already on the sheet — a story grant or create-time
 * mirror must not be read again as a second item. The name match uses the
 * server's own sheetItemNameSet / isAlreadyOnSheet helpers. Pure: no I/O.
 */
export function armorClassEquipmentFor(
  equipment: CharacterEquipmentRow[],
  inventory: CharacterInventoryRow[],
): ArmorClassEquipmentItem[] {
  const sheetNames = sheetItemNameSet(equipment.map((row) => row.item_name));
  const rows: ArmorClassEquipmentItem[] = [...equipment];
  for (const row of inventory) {
    if (row.item_type !== 'armor' && row.item_type !== 'shield') continue;
    if (isAlreadyOnSheet(sheetNames, row.name)) continue;
    rows.push(row);
  }
  return rows;
}

/**
 * Build the apply's repair set from the dry-run verdicts: drop rows already
 * applied (progress file) and rows that match a starter template (premade
 * copies, already final); plan the AC/HP write for the rest. The dry-run's
 * needingRepair count is unchanged — it is the upper bound; `repairSet` is
 * the verified subset the apply will actually write. Pure: no I/O.
 */
export function planApplyRows(input: ApplyPlanInput): {
  plans: ApplyRowPlan[];
  breakdown: ApplyBreakdown;
} {
  const charactersById = new Map(input.characters.map((row) => [row.id, row]));
  const statsById = new Map(input.stats.map((row) => [row.character_id, row]));
  const equipmentByCharacter = new Map<string, CharacterEquipmentRow[]>();
  const inventoryByCharacter = new Map<string, CharacterInventoryRow[]>();
  for (const row of input.equipment) {
    const list = equipmentByCharacter.get(row.character_id) ?? [];
    list.push(row);
    equipmentByCharacter.set(row.character_id, list);
  }
  for (const row of input.inventory) {
    const list = inventoryByCharacter.get(row.character_id) ?? [];
    list.push(row);
    inventoryByCharacter.set(row.character_id, list);
  }
  const subclassesByCharacter = new Map<string, CharacterSubclassRow[]>();
  for (const row of input.subclasses) {
    const list = subclassesByCharacter.get(row.character_id) ?? [];
    list.push(row);
    subclassesByCharacter.set(row.character_id, list);
  }

  const plans: ApplyRowPlan[] = [];
  const breakdown: ApplyBreakdown = {
    alreadyApplied: 0,
    premadeCopyMatches: 0,
    repairSet: 0,
    acNotRecomputed: 0,
    hpNotRecomputed: 0,
  };
  for (const { characterId, verdict } of input.rows) {
    if (verdict.kind !== 'needsRepair') continue;
    if (input.alreadyAppliedIds.has(characterId)) {
      breakdown.alreadyApplied += 1;
      continue;
    }
    if (input.premadeCopyIds.has(characterId)) {
      breakdown.premadeCopyMatches += 1;
      continue;
    }
    const character = charactersById.get(characterId);
    const statsRow = statsById.get(characterId);
    if (!character || !statsRow) {
      // planRow already guarantees both for a needsRepair verdict; a miss here
      // is a programming error, so fail loud instead of silently dropping a repair.
      throw new Error(`Apply plan missing character or stats for ${characterId}.`);
    }
    const plan = planApplyRow({
      character,
      stats: statsRow,
      plan: verdict.plan,
      equipment: armorClassEquipmentFor(
        equipmentByCharacter.get(characterId) ?? [],
        inventoryByCharacter.get(characterId) ?? [],
      ),
      subclasses: subclassesByCharacter.get(characterId) ?? [],
    });
    if (plan.acNotRecomputed) breakdown.acNotRecomputed += 1;
    if (plan.hpNotRecomputed) breakdown.hpNotRecomputed += 1;
    breakdown.repairSet += 1;
    plans.push(plan);
  }
  return { plans, breakdown };
}

/** The data_repairs.repair_name this script writes (migration 0047). */
export const REPAIR_NAME = 'racial-ability-bonuses-253';

/** The progress file: the durable record of what --apply already wrote. */
export const DEFAULT_PROGRESS_FILE = 'backfill-racial-ability-bonuses-253-progress.json';

/** The derived columns an apply may write; null = the column was null / is left alone. */
export interface DerivedStatValues {
  armorClass: number | null;
  maxHitPoints: number | null;
  currentHitPoints: number | null;
}

/**
 * One applied row: scores AND derived stats, old and new, so a revert can
 * restore every column the apply wrote. Ids and numbers only.
 */
export interface ApplyProgressEntry {
  appliedAt: string;
  previousScores: AbilityBonusMap;
  newScores: AbilityBonusMap;
  previousDerived: DerivedStatValues;
  newDerived: DerivedStatValues;
}

export interface ApplyProgress {
  version: 1;
  cutoff: string;
  createdAt: string;
  updatedAt: string;
  applied: Record<string, ApplyProgressEntry>;
}

export function emptyApplyProgress(): ApplyProgress {
  const now = new Date().toISOString();
  return {
    version: 1,
    cutoff: RACIAL_BONUS_FIX_CUTOFF_ISO,
    createdAt: now,
    updatedAt: now,
    applied: {},
  };
}

/**
 * Load the progress file. A missing file means nothing was applied yet. A
 * file that is not a v1 progress file for this cutoff, or whose entries are
 * malformed, is refused outright — guessing which rows are already repaired
 * would risk double-applying the bonus (or skipping a row that still needs
 * repair). A file from a different cutoff run must not be trusted either.
 */
export function loadApplyProgress(path: string): ApplyProgress {
  if (!existsSync(path)) return emptyApplyProgress();
  // Read outside the try: only the JSON parse is guarded, so a read error
  // (EACCES, EISDIR) is reported as itself, not as "not valid JSON".
  const text = readFileSync(path, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`Progress file ${path} is not valid JSON; refusing to guess.`);
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    (parsed as { version?: unknown }).version !== 1 ||
    (parsed as { cutoff?: unknown }).cutoff !== RACIAL_BONUS_FIX_CUTOFF_ISO ||
    typeof (parsed as { applied?: unknown }).applied !== 'object' ||
    (parsed as { applied?: unknown }).applied === null ||
    Array.isArray((parsed as { applied?: unknown }).applied)
  ) {
    throw new Error(
      `Progress file ${path} is not a v1 racial-bonus backfill progress file for this cutoff; refusing to guess.`,
    );
  }
  const applied = (parsed as { applied: Record<string, unknown> }).applied;
  for (const [characterId, entry] of Object.entries(applied)) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !isAbilityScoreMap((entry as { previousScores?: unknown }).previousScores) ||
      !isAbilityScoreMap((entry as { newScores?: unknown }).newScores) ||
      !isDerivedStatValues((entry as { previousDerived?: unknown }).previousDerived) ||
      !isDerivedStatValues((entry as { newDerived?: unknown }).newDerived)
    ) {
      throw new Error(
        `Progress file ${path} has a malformed entry for ${characterId}; refusing to guess.`,
      );
    }
  }
  return parsed as ApplyProgress;
}

function isDerivedStatValues(value: unknown): value is DerivedStatValues {
  if (!value || typeof value !== 'object') return false;
  return ['armorClass', 'maxHitPoints', 'currentHitPoints'].every((key) => {
    const stat = (value as Record<string, unknown>)[key];
    return stat === null || (typeof stat === 'number' && Number.isFinite(stat));
  });
}

function isAbilityScoreMap(value: unknown): value is AbilityBonusMap {
  if (!value || typeof value !== 'object') return false;
  return ABILITIES.every((ability) => {
    const score = (value as Record<string, unknown>)[ability];
    return typeof score === 'number' && Number.isFinite(score);
  });
}

/**
 * Write the progress file atomically (tmp file + rename in the same
 * directory), so a crash mid-write cannot corrupt the audit record.
 */
export function saveApplyProgress(path: string, progress: ApplyProgress): void {
  const tmpPath = `${path}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(progress, null, 2)}\n`, 'utf8');
  renameSync(tmpPath, path);
}

/** What the apply leaves in each derived column: the new value, or the old one when it is left alone. */
export function derivedValues(plan: ApplyRowPlan): {
  previous: DerivedStatValues;
  next: DerivedStatValues;
} {
  return {
    previous: {
      armorClass: plan.previousArmorClass,
      maxHitPoints: plan.previousMaxHitPoints,
      currentHitPoints: plan.previousCurrentHitPoints,
    },
    next: {
      armorClass: plan.newArmorClass ?? plan.previousArmorClass,
      maxHitPoints: plan.newMaxHitPoints ?? plan.previousMaxHitPoints,
      currentHitPoints: plan.newCurrentHitPoints ?? plan.previousCurrentHitPoints,
    },
  };
}

export function recordApplied(progress: ApplyProgress, plan: ApplyRowPlan): ApplyProgress {
  const now = new Date().toISOString();
  const { previous, next } = derivedValues(plan);
  return {
    ...progress,
    updatedAt: now,
    applied: {
      ...progress.applied,
      [plan.characterId]: {
        appliedAt: now,
        previousScores: plan.previousScores,
        newScores: plan.newScores,
        previousDerived: previous,
        newDerived: next,
      },
    },
  };
}

/**
 * The SET object for the apply UPDATE: the six scores always, plus a derived
 * field only when its new value was verified (null = leave the stored value
 * alone). Pure, so the column choice is testable without a database.
 */
export function applySetColumns(plan: ApplyRowPlan): Record<string, number> {
  const set: Record<string, number> = {
    strength: plan.newScores.strength,
    dexterity: plan.newScores.dexterity,
    constitution: plan.newScores.constitution,
    intelligence: plan.newScores.intelligence,
    wisdom: plan.newScores.wisdom,
    charisma: plan.newScores.charisma,
  };
  if (plan.newArmorClass !== null) set.armor_class = plan.newArmorClass;
  if (plan.newMaxHitPoints !== null) set.max_hit_points = plan.newMaxHitPoints;
  if (plan.newCurrentHitPoints !== null) set.current_hit_points = plan.newCurrentHitPoints;
  return set;
}

export interface CurrentStatsRow extends AbilityBonusMap {
  character_id: string;
  armor_class: number | null;
  max_hit_points: number | null;
  current_hit_points: number | null;
}

function scoresFromStats(row: CurrentStatsRow): AbilityBonusMap {
  return {
    strength: row.strength,
    dexterity: row.dexterity,
    constitution: row.constitution,
    intelligence: row.intelligence,
    wisdom: row.wisdom,
    charisma: row.charisma,
  };
}

export function currentStatsMatch(row: CurrentStatsRow, plan: ApplyRowPlan): boolean {
  return (
    scoresEqual(scoresFromStats(row), plan.previousScores) &&
    row.armor_class === plan.previousArmorClass &&
    row.max_hit_points === plan.previousMaxHitPoints &&
    row.current_hit_points === plan.previousCurrentHitPoints
  );
}

/** Apply one plan atomically, with an optimistic old-state check inside the transaction. */
export async function applyPlanAtomically(sql: PostgresClient, plan: ApplyRowPlan): Promise<void> {
  await sql.begin(async (transaction) => {
    const currentRows = await transaction<CurrentStatsRow[]>`
      SELECT character_id,
             strength,
             dexterity,
             constitution,
             intelligence,
             wisdom,
             charisma,
             armor_class,
             max_hit_points,
             current_hit_points
      FROM character_stats
      WHERE character_id = ${plan.characterId}
      FOR UPDATE
    `;
    const current = currentRows[0];
    if (!current) throw new Error(`No character_stats row found for ${plan.characterId}.`);
    if (!currentStatsMatch(current, plan)) {
      throw new Error(
        `Stored state for ${plan.characterId} changed after dry-run; transaction rolled back.`,
      );
    }

    // The ledger row is written in the SAME transaction as the repair: if it
    // already exists the primary key conflict returns no row and the whole
    // transaction (including the score UPDATE below) rolls back, so a second
    // run can never add the bonus twice even with no progress file.
    const { previous, next } = derivedValues(plan);
    const ledgerRows = await transaction<{ character_id: string }[]>`
      INSERT INTO data_repairs (repair_name, character_id, previous, new)
      VALUES (
        ${REPAIR_NAME},
        ${plan.characterId},
        ${transaction.json({ scores: plan.previousScores, ...previous })},
        ${transaction.json({ scores: plan.newScores, ...next })}
      )
      ON CONFLICT (repair_name, character_id) DO NOTHING
      RETURNING character_id
    `;
    if (ledgerRows.length !== 1) {
      throw new Error(
        `${plan.characterId} is already in the data_repairs ledger for ${REPAIR_NAME}; transaction rolled back.`,
      );
    }

    const set = applySetColumns(plan);
    const updatedRows = await transaction<{ character_id: string }[]>`
      UPDATE character_stats
      SET ${transaction(set, ...Object.keys(set))}
      WHERE character_id = ${plan.characterId}
      RETURNING character_id
    `;
    if (updatedRows.length !== 1) {
      throw new Error(`Expected one updated character_stats row for ${plan.characterId}.`);
    }
  });
}

export interface BackfillRunResult {
  summary: RacialBonusBackfillSummary;
  breakdown: ApplyBreakdown;
  applied: number;
  failed: number;
}

/**
 * Apply each plan in order, recording it in the progress file after every
 * row. The progress file is the idempotency record: a row applied but not
 * recorded is still skipped by a re-run (its ledger row is in the same
 * transaction), but the file is the revert record, so two guards bound the hole. (1) Pre-flight: the file is written once before the first commit,
 * so a bad path (typo, read-only directory, full disk) fails before anything
 * is applied. (2) A save failure mid-run aborts the run (throws) instead of
 * continuing, so at most one row is ever left unrecorded. A DB-write failure
 * is different: nothing was applied for that row, so it is counted failed
 * and the run continues. The `save` parameter is the test seam: tests drive
 * the loop with a save that throws, proving the abort.
 */
export async function applyPlans(
  sql: PostgresClient,
  plans: ApplyRowPlan[],
  progress: ApplyProgress,
  progressFile: string,
  save: (path: string, progress: ApplyProgress) => void = saveApplyProgress,
): Promise<{ applied: number; failed: number; progress: ApplyProgress }> {
  // Pre-flight: prove the progress file is writable before the first commit.
  save(progressFile, progress);
  let running = progress;
  let applied = 0;
  let failed = 0;
  for (const plan of plans) {
    try {
      await applyPlanAtomically(sql, plan);
    } catch (error) {
      // The DB write itself failed: nothing was applied for this row.
      failed += 1;
      console.error(
        `Apply failed for ${plan.characterId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }
    running = recordApplied(running, plan);
    try {
      save(progressFile, running);
    } catch (error) {
      // The row IS applied but NOT recorded. Continuing would commit more
      // unrecorded rows, and a re-run would repair them again — stop now.
      throw new Error(
        `Progress-file write failed after applying ${plan.characterId} — stopping. That row was applied but NOT recorded in the progress file (its ledger row is committed, so a re-run skips it). Fix the progress file before re-running; it is the revert record. Cause: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    applied += 1;
  }
  return { applied, failed, progress: running };
}

export async function runBackfill(options: {
  dryRun: boolean;
  client: SupabaseClient;
  progressFile: string;
  excludedCampaignIds: string[];
  /** --expect-repair-set <N>: required with --apply; must equal the plan's repair set. */
  expectRepairSet?: number | null;
}): Promise<BackfillRunResult> {
  if (!options.dryRun && !process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is required for --apply transactional writes.');
  }
  if (
    !options.dryRun &&
    (options.expectRepairSet === null || options.expectRepairSet === undefined)
  ) {
    throw new Error(
      '--apply needs --expect-repair-set <N>: run the dry run, read "Repair set for --apply", and pass that number.',
    );
  }

  const [characters, stats, sessions, equipment, inventory, subclasses, templates] =
    await Promise.all([
      selectRows<BackfillCharacterRow>(
        options.client,
        'characters',
        'id, race, subrace, class, level, created_at, updated_at, class_features, fighting_styles',
      ),
      selectRows<BackfillStatsRow>(
        options.client,
        'character_stats',
        'character_id, strength, dexterity, constitution, intelligence, wisdom, charisma, armor_class, max_hit_points, current_hit_points',
      ),
      selectRows<{
        character_id: string | null;
        campaign_id: string | null;
        starter_campaign_id: string | null;
      }>(options.client, 'game_sessions', 'character_id, campaign_id, starter_campaign_id'),
      // These tables are small operator tables. Reading them without a giant
      // UUID `in (...)` filter avoids exceeding the production REST proxy's
      // URL limit after widening discovery.
      selectRows<CharacterEquipmentRow>(
        options.client,
        'character_equipment',
        'character_id, item_name, item_type, equipped',
      ),
      selectRows<CharacterInventoryRow>(
        options.client,
        'inventory_items',
        'character_id, name, item_type, is_equipped',
      ),
      selectRows<CharacterSubclassRow>(
        options.client,
        'character_subclasses',
        'character_id, subclass_name',
      ),
      selectRows<PremadeTemplateRow>(options.client, 'starter_character_templates', '*'),
    ]);

  // Starter-flow characters (premades): instantiated from starter templates.
  const starterIds = new Set<string>();
  for (const row of sessions) {
    if (row.character_id && row.starter_campaign_id) starterIds.add(row.character_id);
  }

  const excludedCampaignCharacterIds = new Set<string>();
  if (options.excludedCampaignIds.length > 0) {
    for (const row of sessions) {
      if (
        row.character_id &&
        row.campaign_id &&
        options.excludedCampaignIds.includes(row.campaign_id)
      ) {
        excludedCampaignCharacterIds.add(row.character_id);
      }
    }
  }

  const { summary, rows } = planRacialBonusBackfill({
    characters,
    stats,
    starterCharacterIds: starterIds,
    excludedCampaignCharacterIds,
  });

  const progress = loadApplyProgress(options.progressFile);
  const ledgerIds = await readLedgerIds(options.client, options.dryRun);
  const premadeCopyIds = findPremadeCopyMatches(characters, stats, templates);
  const { plans, breakdown } = planApplyRows({
    rows,
    characters,
    stats,
    equipment,
    inventory,
    subclasses,
    premadeCopyIds,
    alreadyAppliedIds: new Set([...Object.keys(progress.applied), ...ledgerIds]),
  });

  let applied = 0;
  let failed = 0;
  if (!options.dryRun) {
    // Count guard: the operator names the repair set they reviewed; any other
    // number stops the run before the first write.
    if (breakdown.repairSet !== options.expectRepairSet) {
      throw new Error(
        `--expect-repair-set ${options.expectRepairSet} does not match the plan's repair set (${breakdown.repairSet}); nothing was written.`,
      );
    }
    // The repair set, printed before the first write so the log shows what
    // the apply is about to do. The real review gate is the separate dry run
    // (counts, not a row list); this is the in-invocation record.
    console.log(
      `\n--apply repair set: ${breakdown.repairSet} rows ` +
        `(already applied — progress file or ledger: ${breakdown.alreadyApplied}, ` +
        `premade copies: ${breakdown.premadeCopyMatches}, ` +
        `AC not recomputed: ${breakdown.acNotRecomputed}, ` +
        `HP not recomputed: ${breakdown.hpNotRecomputed}).`,
    );
    const sql = postgres(process.env.DATABASE_URL as string, {
      max: 1,
      onnotice: () => {},
    });
    try {
      const result = await applyPlans(sql, plans, progress, options.progressFile);
      applied = result.applied;
      failed = result.failed;
    } finally {
      await sql.end();
    }
  }

  return { summary, breakdown, applied, failed };
}

/**
 * Character ids the data_repairs ledger already holds for this repair. The
 * ledger is the row-level proof a repair ran, so it counts even when the
 * progress file is lost. A dry run before migration 0047 reaches prod has no
 * ledger table yet: it warns and reads none. --apply refuses to run without it.
 */
export async function readLedgerIds(client: SupabaseClient, dryRun: boolean): Promise<Set<string>> {
  try {
    const rows = await selectRows<{ repair_name: string; character_id: string }>(
      client,
      'data_repairs',
      'repair_name, character_id',
      'character_id',
    );
    return new Set(
      rows.filter((row) => row.repair_name === REPAIR_NAME).map((row) => row.character_id),
    );
  } catch (error) {
    if (!dryRun) throw error;
    console.warn(
      `Warning: could not read the data_repairs ledger (${error instanceof Error ? error.message : String(error)}). ` +
        'Apply migration 0047 before --apply; this dry run counts no ledger rows.',
    );
    return new Set();
  }
}

export function printSummary(
  summary: RacialBonusBackfillSummary,
  breakdown?: ApplyBreakdown,
  dryRun = true,
): void {
  console.log(
    `\n#253 racial-bonus backfill — ${dryRun ? 'DRY RUN (no writes performed)' : 'APPLY'}`,
  );
  console.log(`  Cutoff: created before ${RACIAL_BONUS_FIX_CUTOFF_ISO} (PR #250 merge)`);
  console.log(`  Characters scanned: ${summary.scanned}`);
  console.log(`  Excluded (starter flow via game_sessions): ${summary.excludedStarterFlow}`);
  console.log(`  Excluded (seeded campaigns): ${summary.excludedSeededCampaign}`);
  console.log(`  Candidates: ${summary.candidates}`);
  console.log(
    `  Needing repair: ${summary.needingRepair} (upper bound — rows already at final scores are counted)`,
  );
  console.log(`  Already correct: ${summary.alreadyCorrect}`);
  console.log(`  Needs manual review (choices not stored): ${summary.needsManualReview}`);
  console.log(`  Skipped: ${summary.skipped}`);
  console.log(
    '  Note: premade copies with no starter_campaign_id link are counted as candidates; ' +
      'starter_template_id (#1744) is null for every pre-cutoff row, so it cannot exclude ' +
      'them — --apply instead skips rows whose stored scores match a starter template.',
  );
  if (breakdown) {
    console.log(`  Already applied (progress file): ${breakdown.alreadyApplied}`);
    console.log(
      `  Excluded (premade copy — scores match a starter template): ${breakdown.premadeCopyMatches}`,
    );
    console.log(`  Repair set for --apply: ${breakdown.repairSet}`);
    if (breakdown.acNotRecomputed > 0) {
      console.log(
        `  Rows whose AC cannot be verified (AC left unchanged by --apply): ${breakdown.acNotRecomputed}`,
      );
    }
    if (breakdown.hpNotRecomputed > 0) {
      console.log(
        `  Rows whose HP cannot be verified (HP left unchanged by --apply): ${breakdown.hpNotRecomputed}`,
      );
    }
  }
  if (summary.byRace.size > 0) {
    console.log('\n  Needing repair by race:');
    for (const [race, count] of [...summary.byRace.entries()].sort()) {
      console.log(`    ${race}: ${count}`);
    }
  }
  if (summary.hpNotRecomputable > 0) {
    console.log(
      `  Rows needing repair whose level-1 HP cannot be recomputed (class unknown or level > 1): ${summary.hpNotRecomputable}`,
    );
  }
  if (summary.byReason.size > 0) {
    console.log('\n  Skipped / manual-review reasons:');
    for (const [reason, count] of [...summary.byReason.entries()].sort()) {
      console.log(`    (${count}) ${reason}`);
    }
  }
}

/**
 * Read every row of a table, in pages. PostgREST silently caps a single
 * select at its max-rows default (1000), so an unbounded select under-reads
 * any table past that — the dry run undercounts, and the apply can miss a
 * starter-flow exclusion and repair a premade copy. Pages are requested
 * until a short page (or an empty one, when the row count is an exact
 * multiple of the page size). Pages are ordered by a unique key (`id`; the
 * ledger uses `character_id`), so OFFSET windows cannot overlap or skip. The
 * tables are read once at the start of a run, and a row created mid-read is
 * picked up by a re-run; a duplicated row is backstopped by the optimistic
 * check (the stored state no longer matches the plan, so the transaction
 * rolls back).
 */
const SELECT_PAGE_SIZE = 1000;

export async function selectRows<T>(
  client: SupabaseClient,
  table: string,
  columns: string,
  orderBy = 'id',
): Promise<T[]> {
  const rows: T[] = [];
  let offset = 0;
  let page: T[];
  do {
    const { data, error } = await client
      .from(table)
      .select(columns)
      .order(orderBy)
      .range(offset, offset + SELECT_PAGE_SIZE - 1);
    if (error) throw new Error(`Could not read ${table}: ${error.message}`);
    page = (data ?? []) as unknown as T[];
    rows.push(...page);
    offset += SELECT_PAGE_SIZE;
  } while (page.length === SELECT_PAGE_SIZE);
  return rows;
}

export function parseCliArgs(argv: string[]): {
  excludedCampaignIds: string[];
  dryRun: boolean;
  progressFile: string;
  expectRepairSet: number | null;
} {
  const excludedCampaignIds: string[] = [];
  let dryRun = true;
  let progressFile = DEFAULT_PROGRESS_FILE;
  let expectRepairSet: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--exclude-campaign') {
      const id = argv[i + 1];
      if (!id || id.startsWith('--')) throw new Error('--exclude-campaign needs an id');
      excludedCampaignIds.push(id);
      i += 1;
    } else if (arg === '--apply' || arg === '--no-dry-run') {
      dryRun = false;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--progress-file') {
      const path = argv[i + 1];
      if (!path || path.startsWith('--')) throw new Error('--progress-file needs a path');
      progressFile = path;
      i += 1;
    } else if (arg === '--expect-repair-set') {
      const raw = argv[i + 1];
      if (!raw || !/^\d+$/.test(raw)) {
        throw new Error("--expect-repair-set needs a whole number (the dry run's repair set)");
      }
      expectRepairSet = Number(raw);
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: bun scripts/backfill-racial-ability-bonuses.ts [--exclude-campaign <id> ...] [--apply --expect-repair-set <N>] [--dry-run] [--progress-file <path>]\n' +
          'Dry run (default): prints counts, performs no writes.\n' +
          '--apply: repair the verified subset (explicit flag only; requires DATABASE_URL and --expect-repair-set).\n' +
          '--expect-repair-set: the dry run\'s "Repair set for --apply" count; the apply stops before any write if the plan differs.\n' +
          '--progress-file: where applied rows are recorded (default ./backfill-racial-ability-bonuses-253-progress.json).',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return { excludedCampaignIds, dryRun, progressFile, expectRepairSet };
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  let options: ReturnType<typeof parseCliArgs>;
  try {
    options = parseCliArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(
      'Usage: bun scripts/backfill-racial-ability-bonuses.ts [--exclude-campaign <id> ...] [--apply --expect-repair-set <N>] [--dry-run] [--progress-file <path>]',
    );
    process.exitCode = 1;
    return;
  }

  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    // Names only; both values come from process.env above.
    console.error('Missing SUPABASE_URL (or VITE_SUPABASE_URL) / SUPABASE_SERVICE_ROLE_KEY.'); // process.env names
    process.exitCode = 1;
    return;
  }
  const client = createClient(supabaseUrl, serviceRoleKey);

  try {
    const result = await runBackfill({
      dryRun: options.dryRun,
      client,
      progressFile: options.progressFile,
      excludedCampaignIds: options.excludedCampaignIds,
      expectRepairSet: options.expectRepairSet,
    });
    printSummary(result.summary, result.breakdown, options.dryRun);

    if (options.dryRun) {
      console.log(
        '\nReminder: DRY RUN only — nothing was written. ' +
          "Running any repair on prod needs Rob's typed line (#253).",
      );
    } else {
      console.log(`\nApply complete: ${result.applied} applied, ${result.failed} failed.`);
      console.log(
        `Progress file: ${options.progressFile} (keep it — a re-run skips the ${result.applied} applied rows).`,
      );
      if (result.failed > 0) process.exitCode = 1;
    }
  } catch (error) {
    console.error(
      `Racial-bonus backfill failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  void main();
}
