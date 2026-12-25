import { abilityModifier } from '../../../shared/ability-modifier';

import { jackOfAllTradesOf } from '@/utils/character/class-roll-bonuses';

const numeric = (value: unknown, fallback = 0): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

const dexterityModifier = (character: Record<string, unknown>): number => {
  const scores = (character.abilityScores || character.ability_scores) as
    | Record<string, unknown>
    | undefined;
  const dexterity = scores?.dexterity;
  if (dexterity && typeof dexterity === 'object') {
    const modifier = (dexterity as { modifier?: unknown }).modifier;
    if (typeof modifier === 'number' && Number.isFinite(modifier)) return modifier;
  }
  const stats = character.stats as Record<string, unknown> | undefined;
  const flatDexterity = character.dexterity ?? stats?.dexterity;
  if (typeof flatDexterity === 'number' && Number.isFinite(flatDexterity)) {
    return abilityModifier(flatDexterity);
  }
  const characterStats = character.character_stats;
  if (Array.isArray(characterStats)) {
    const row = characterStats.find((entry): entry is Record<string, unknown> =>
      Boolean(entry && typeof entry === 'object'),
    );
    const rowDexterity = row?.dexterity;
    if (typeof rowDexterity === 'number' && Number.isFinite(rowDexterity)) {
      return abilityModifier(rowDexterity);
    }
  }
  return 0;
};

/**
 * The player context the server's combat-entry detector needs (#1907 PR1).
 *
 * Sent with inactive-session DM turns so the detector can build a pending handoff. The explicit
 * entry endpoint later re-derives the participant row; this payload never seats combat itself.
 * The character record never leaves the client whole: only the values a participant row needs
 * travel with the turn.
 */
export type CombatEntryPlayerPayload = {
  characterId: string | null;
  name: string;
  initiativeModifier: number;
  hpCurrent?: number;
  hpMax?: number;
};

/** What `POST /v1/combat/sessions/:id/declared-attack` reads (#2341). */
export type DeclaredAttackCheckPayload = {
  playerInput: string;
  player: CombatEntryPlayerPayload;
  /** The last DM message: which creatures "him" can mean when a spell names no target. */
  recentNarration?: string;
  /** The creature the player picked when asked who a spell is for. */
  targetName?: string;
};

export type CombatEntryPayload = {
  combatants: Array<{ name: string; monsterId?: string; count: number }>;
  sceneSpec: unknown;
  player: CombatEntryPlayerPayload;
  /** Omit to make the server roll initiative and mark the seat `(auto-rolled)`. */
  playerInitiativeRoll?: number;
  /** Server-detected player declaration; `/enter` resolves this into the first engine action. */
  declaredAttack?: {
    verb: string;
    actorName: string;
    actorSlug?: string;
    monsterId?: string;
    attackSource?: 'unarmed' | 'weapon' | 'spell';
    // #877: `detectDeclaredAttack` sets this on a weapon declaration and the `/enter`
    // body declares it; the payload type names it so forwarding the pending's
    // declaredAttack verbatim cannot silently drop the stated weapon.
    weaponStated?: boolean;
    weaponName?: string;
    spellId?: string;
    spellName?: string;
  };
  seatingHint?: {
    targetName: string;
    reason: 'conversation' | 'asset_tag';
  };
};

export type PendingCombatIntentPayload = {
  actorId: string;
  actionType: string;
  targetIds: string[];
  sourceText: string;
};

export function buildCombatEntryPlayer(
  character: Record<string, unknown> | undefined | null,
): CombatEntryPlayerPayload | null {
  if (!character) return null;
  const name = typeof character.name === 'string' && character.name.trim() ? character.name : null;
  if (!name) return null;
  const hpCurrent = numeric(character.currentHitPoints ?? character.current_hit_points, 0);
  const hpMax = numeric(character.maxHitPoints ?? character.max_hit_points, 0);
  return {
    characterId: typeof character.id === 'string' ? character.id : null,
    name,
    initiativeModifier: dexterityModifier(character) + jackOfAllTradesOf(character),
    ...(hpCurrent > 0 ? { hpCurrent } : {}),
    ...(hpMax > 0 ? { hpMax } : {}),
  };
}
