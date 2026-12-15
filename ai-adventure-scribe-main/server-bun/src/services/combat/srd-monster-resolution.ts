import { boardSpeedFeet } from './creature-board-speed.js';
import {
  parseSrdActions,
  type SrdActionEntry,
  type SrdActionParse,
} from './monster-attack-profile.js';
import { monsterKeyTokens, normalizeMonsterKey } from './monster-key.js';
import { abilityModifier } from '../../../../shared/ability-modifier';
import monsterCatalog from '../../../../src/data/srd/monsters.json' with { type: 'json' };
import { logger } from '../../lib/logger.js';

import type { EntitySize } from '../../tactical/types.js';

/**
 * Structured DM combat starts name their enemies freely ("Aggressive Patron") while
 * identifying the stat block separately (`monster_id: "srd:bandit"`). Resolving that id
 * server-side is what turns a combatant into a real creature instead of a 10/10/30
 * placeholder. The id is a *catalog lookup key only* — never a database key — so a
 * hallucinated value can never become a foreign key.
 */
type CatalogEntry = {
  id: string;
  name: string;
  type?: string;
  size?: string;
  armorClass?: number;
  hitPoints?: number;
  speed?: Record<string, string>;
  abilities?: Record<string, number>;
  resistances?: string[];
  immunities?: string[];
  vulnerabilities?: string[];
  actions?: SrdActionEntry[];
  /** #374: the catalog's printed XP award, persisted at seating for exact 2014 awards. */
  xp?: number;
};

export interface ResolvedMonsterStats {
  creatureType?: string;
  monsterId: string;
  monsterName: string;
  size: EntitySize;
  armorClass: number;
  maxHp: number;
  speed: number;
  initiativeModifier: number;
  damageResistances: string[];
  damageImmunities: string[];
  damageVulnerabilities: string[];
  /**
   * The printed ability scores, keyed like `AbilityProfile.scores` (`str`…`cha`). Present only
   * when the catalog entry carries them; a mid-combat ability check reads them for a creature
   * that has no `npcs` row (#2420).
   */
  abilityScores?: Partial<Record<'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha', number>>;
  /**
   * The entry's own `actions`, classified into what the attack pipeline can swing and what
   * it cannot. Read here rather than at attack time because this is the only place holding
   * the catalog entry; the caller stores the result on the participant.
   */
  attacks: SrdActionParse;
  /**
   * #374: the XP value to persist at seating, from the authored stat block's XP field
   * (campaign bibles), else the SRD catalog entry it resolved to, else NULL. Never
   * re-derived from the display name.
   */
  xp?: number | null;
}

/** Stat line used when no SRD id was supplied — a deliberate generic NPC, not a lie. */
export const GENERIC_NPC_STATS = {
  size: 'medium' as EntitySize,
  armorClass: 12,
  maxHp: 11,
  speed: 30,
  initiativeModifier: 0,
} as const;

const TACTICAL_SIZES = new Set<EntitySize>([
  'tiny',
  'small',
  'medium',
  'large',
  'huge',
  'gargantuan',
]);

// The JSON's inferred literal type is a union of per-entry shapes (optional speed keys
// differ per monster), so it needs the `unknown` hop to widen to the read model above.
const catalog = monsterCatalog as unknown as CatalogEntry[];

/**
 * Catalog keys and incoming ids both go through `normalizeMonsterKey`, so the two can never
 * drift. Playtest run 15: the DM sent `srd:stone_golem` and the catalog holds
 * `srd:stone-golem`, so a CR 10 creature missed its own entry by one character and fought
 * as an 11 HP generic NPC -- a 16x HP swing. Verified collision-free: all 334 catalog ids
 * and all 334 catalog names remain distinct after normalization.
 */
const normalizeKey = normalizeMonsterKey;

const tokenize = monsterKeyTokens;

const byId = new Map(catalog.map((entry) => [normalizeKey(entry.id), entry]));
const byName = new Map(catalog.map((entry) => [normalizeKey(entry.name), entry]));

/** Token sets for near-miss matching, precomputed once alongside the exact-match maps. */
const tokenIndex = catalog.map((entry) => ({
  entry,
  tokenSets: [tokenize(entry.name), tokenize(entry.id)],
}));

/**
 * Last-resort match for a *supplied* monster id that failed exact lookup. A supplied id
 * means the model was trying to name a real creature, which is a different situation from
 * no id at all.
 *
 * Rule — an entry matches only when ALL of these hold:
 *   1. Every token of the catalog entry's name (or id) appears in the query's token set.
 *   2. That catalog token set has at least two tokens.
 *   3. The query carries at most one token beyond the entry's own tokens.
 *   4. Exactly one catalog entry satisfies 1-3; any ambiguity resolves to no match.
 *
 * It cannot produce a wrong creature because a match requires the query to *contain the
 * entry's complete name*, not merely overlap it. `gluten-golem-01` does not match
 * `stone-golem` (no `stone`), `clay-golem` (no `clay`), or a bare `golem` (rule 2 bars
 * single-token entries, so common nouns like `golem`, `zombie` or `giant` can never carry
 * a match on their own). `the-void-maw` and `doorkeeper` match nothing, as they should —
 * they are homebrew. What it does catch: `ancient-red-dragon-boss` → `srd:ancient-red-dragon`,
 * `srd:dire_wolf_alpha` → `srd:dire-wolf`. Rule 3 keeps a long narrative title from
 * dragging in a short SRD name, and rule 4 means a near-miss is never a coin flip.
 */
const findNearMissEntry = (monsterId: string): CatalogEntry | null => {
  const queryTokens = new Set(tokenize(monsterId));
  if (queryTokens.size === 0) return null;

  const matches = tokenIndex.filter(({ tokenSets }) =>
    tokenSets.some((tokens) => {
      const unique = new Set(tokens);
      return (
        unique.size >= 2 &&
        tokens.every((token) => queryTokens.has(token)) &&
        queryTokens.size - unique.size <= 1
      );
    }),
  );

  return matches.length === 1 ? matches[0]!.entry : null;
};

/** SRD speeds are display strings ("30 ft.", "40 ft. swim"); combat needs the number. */
const speedFeet = (value: string | undefined): number | undefined => {
  const match = /(\d+)/.exec(value ?? '');
  return match ? Number(match[1]) : undefined;
};

const boardSpeedFromSrd = (speed: Record<string, string> | undefined): number =>
  boardSpeedFeet({
    walk: speedFeet(speed?.walk),
    fly: speedFeet(speed?.fly),
    swim: speedFeet(speed?.swim),
    burrow: speedFeet(speed?.burrow),
  }) ?? GENERIC_NPC_STATS.speed;

const tacticalSize = (size: string | undefined): EntitySize => {
  const normalized = size?.toLowerCase();
  return normalized && TACTICAL_SIZES.has(normalized as EntitySize)
    ? (normalized as EntitySize)
    : GENERIC_NPC_STATS.size;
};

type CatalogMatch = {
  entry: CatalogEntry;
  /** How the entry was found — 'near-miss' is logged, since it is an inference. */
  matchType: 'id' | 'name' | 'near-miss';
};

function matchSrdMonster(monsterId?: string | null, name?: string | null): CatalogMatch | null {
  const id = monsterId ? normalizeKey(monsterId) : '';
  if (id) {
    const direct = byId.get(id) ?? byName.get(id);
    if (direct) return { entry: direct, matchType: 'id' };
  }

  const label = name ? normalizeKey(name) : '';
  if (label) {
    const byLabel = byName.get(label) ?? byId.get(label);
    if (byLabel) return { entry: byLabel, matchType: 'name' };
  }

  // Only a *supplied* id earns a near-miss attempt; a bare narrative name is not evidence
  // that the model meant an SRD creature at all.
  //
  // Deliberately the *raw* id, not the normalized one. `normalizeMonsterKey` removes
  // separators outright (that is the point of it — `stonegolem` and `stone-golem` must be
  // one key), so the normalized form of `srd:dire_wolf_alpha` is `direwolfalpha`, a single
  // token that can never match the two-token `dire-wolf`. `findNearMissEntry` tokenizes what
  // it is given, and tokenizing needs the word boundaries the lookup key throws away.
  if (id && monsterId) {
    const near = findNearMissEntry(monsterId);
    if (near) return { entry: near, matchType: 'near-miss' };
  }

  return null;
}

export function findSrdMonster(
  monsterId?: string | null,
  name?: string | null,
): CatalogEntry | null {
  return matchSrdMonster(monsterId, name)?.entry ?? null;
}

/**
 * Resolves an SRD stat block for a combatant.
 *
 * Returns `null` when nothing matched. The miss is logged at warn level unless the caller
 * suppresses it: the caller still falls back to a generic NPC, but the fallback is never
 * silent.
 */
const SRD_ABILITY_KEYS = {
  str: 'strength',
  dex: 'dexterity',
  con: 'constitution',
  int: 'intelligence',
  wis: 'wisdom',
  cha: 'charisma',
} as const;

function srdAbilityScores(
  abilities: Record<string, number>,
): NonNullable<ResolvedMonsterStats['abilityScores']> {
  const scores: NonNullable<ResolvedMonsterStats['abilityScores']> = {};
  for (const [short, long] of Object.entries(SRD_ABILITY_KEYS)) {
    const value = Number(abilities[long]);
    if (Number.isFinite(value)) scores[short as keyof typeof SRD_ABILITY_KEYS] = value;
  }
  return scores;
}

export function resolveSrdMonsterStats(
  monsterId?: string | null,
  name?: string | null,
  context: Record<string, unknown> = {},
  options: { suppressFallbackWarn?: boolean } = {},
): ResolvedMonsterStats | null {
  const match = matchSrdMonster(monsterId, name);

  if (!match) {
    if (!options.suppressFallbackWarn) {
      // The old warn named only the cause ("unresolved id"), which reads as a lookup miss.
      // The consequence is what matters in play: a creature the DM chose deliberately is
      // now AC 12 / 11 HP. Say so, so the log shows a boss was downgraded.
      //
      // No longer gated on `monsterId` (#1858). A combatant identified only by name lands on
      // exactly the same generic stat line as an unresolved id does — the Brigade Warriors
      // fought at AC 12 / 11 HP with a NULL attack profile — and used to do it silently.
      logger.warn({
        msg: 'Unresolved SRD monster id on combat start; falling back to generic NPC stats',
        monsterId,
        combatantName: name,
        armorClass: GENERIC_NPC_STATS.armorClass,
        maxHp: GENERIC_NPC_STATS.maxHp,
        consequence: `combatant fights at generic NPC stats (AC ${GENERIC_NPC_STATS.armorClass}, ${GENERIC_NPC_STATS.maxHp} HP)`,
        ...context,
      });
    }
    return null;
  }

  const entry = match.entry;

  if (match.matchType === 'near-miss') {
    logger.info({
      msg: 'Resolved SRD monster id by near-miss match; supplied id was not an exact catalog key',
      monsterId,
      combatantName: name,
      resolvedId: entry.id,
      resolvedName: entry.name,
      ...context,
    });
  }

  const dexterity = Number(entry.abilities?.dexterity ?? 10);
  return {
    monsterId: entry.id,
    monsterName: entry.name,
    creatureType: entry.type?.toLowerCase(),
    size: tacticalSize(entry.size),
    armorClass: Number(entry.armorClass ?? GENERIC_NPC_STATS.armorClass),
    maxHp: Math.max(1, Number(entry.hitPoints ?? GENERIC_NPC_STATS.maxHp)),
    speed: boardSpeedFromSrd(entry.speed),
    initiativeModifier: abilityModifier(Number.isFinite(dexterity) ? dexterity : 10),
    damageResistances: entry.resistances ?? [],
    damageImmunities: entry.immunities ?? [],
    damageVulnerabilities: entry.vulnerabilities ?? [],
    // #374: the catalog's printed XP; the seating step persists it on the participant.
    xp: typeof entry.xp === 'number' && Number.isFinite(entry.xp) ? entry.xp : null,
    ...(entry.abilities ? { abilityScores: srdAbilityScores(entry.abilities) } : {}),
    attacks: parseSrdActions(entry.actions),
  };
}
