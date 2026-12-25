/**
 * One typed attack is one attack (#2236).
 *
 * The DM sometimes writes the hero's one attack down two times, or names the hero by the
 * participant id of the game state, so that the attack read from the player's words stood beside
 * the model's own. The engine then refused the second one, and the story told the player that the
 * action was not resolved.
 */
import { collectEntityMentions } from './attack-pair.js';
import { parseTacticalDigest, resolveDigestEntity } from './digest-parse.js';
import { MAX_TYPED_ACTION_LENGTH, readPlayerAttack, WEAPON_NOUN } from './player-attack-input.js';

import type { DigestEntity, TacticalDigest } from './digest-parse.js';
import type { DMCombatAction, DMResponse } from '../services/dm/dm-response-schema.js';

/** Words that ask for more than one attack, or for the second weapon. */
const ASKS_FOR_MORE =
  /\b(?:twice|two|three|four|double|both|all|each|every|again|another|second|times|then|flurry|off[ -]?hand|other (?:hand|weapon|blade|sword|dagger|axe))\b/i;

/** The turn holder's line in `<turn_order>`: only a hero's attacks are the player's. */
const PLAYER_HOLDS_TURN = /^→ .*\| role:player\s*$/m;

/** The creature that holds the turn, and a reader for each way the request names a creature. */
function turnHolder(prompt: string): {
  digest: TacticalDigest;
  hero: DigestEntity;
  /** The digest slug for a slug, a name or the participant id of the game state. */
  slugFor: (token: string) => string | undefined;
} | null {
  const digest = parseTacticalDigest(prompt);
  const hero = digest?.activeId ? digest.entities.get(digest.activeId) : null;
  if (!digest || !hero) return null;
  const state = /<immutable_game_state>([\s\S]*?)<\/immutable_game_state>/.exec(prompt)?.[1];
  let participants: unknown;
  try {
    participants = (JSON.parse(state ?? '{}') as { participants?: unknown }).participants;
  } catch {
    participants = null;
  }
  const nameOf = new Map<unknown, unknown>(
    (Array.isArray(participants) ? participants : []).map((entry) => [entry?.id, entry?.name]),
  );
  const slugFor = (token: string): string | undefined => {
    const name = nameOf.get(token);
    return resolveDigestEntity(digest, typeof name === 'string' ? name : token)?.id;
  };
  return { digest, hero, slugFor };
}

/** The reply with the creature on turn named by its digest slug, as every later reader expects. */
export function withActorSlug(response: DMResponse, prompt: string): DMResponse {
  const turn = turnHolder(prompt);
  if (!turn) return response;
  const { hero, slugFor } = turn;
  const renamed = (action: DMCombatAction): boolean =>
    typeof action?.actor_id === 'string' &&
    action.actor_id !== hero.id &&
    slugFor(action.actor_id) === hero.id;
  if (!response.combat_actions?.some(renamed)) return response;
  return {
    ...response,
    combat_actions: response.combat_actions.map((action) =>
      renamed(action) ? { ...action, actor_id: hero.id } : action,
    ),
  };
}

/**
 * The hero's attacks but one, when the player's words declare one attack at most. The one that stays
 * is the first at the creature that the player named, or the first when none of them is. Empty
 * when the words may ask for more: a second strike, two named creatures, the other weapon.
 */
export function doubledAttacks(
  response: DMResponse,
  prompt: string,
  playerInput: string | undefined,
): DMCombatAction[] {
  if (!playerInput?.trim() || !PLAYER_HOLDS_TURN.test(prompt)) return [];
  if (playerInput.length > MAX_TYPED_ACTION_LENGTH) return [];
  const turn = turnHolder(prompt);
  if (!turn) return [];
  const { digest, hero, slugFor } = turn;
  const attacks = (response.combat_actions ?? []).filter(
    (action) => action.actor_id === hero.id && action.action_type === 'attack',
  );
  if (attacks.length < 2 || ASKS_FOR_MORE.test(playerInput)) return [];
  const { source } = readPlayerAttack(playerInput, {
    namesHostile: (clause) => collectEntityMentions(digest, clause).length > 0,
    namesWeapon: (clause) => new RegExp(`\\b(?:${WEAPON_NOUN})\\b`, 'i').test(clause),
  });
  // `source` joins the declaring clauses with a comma, and no clause holds one.
  if (source.includes(',')) return [];
  const named = collectEntityMentions(digest, playerInput).filter((mention) =>
    mention.ids.some((id) => hero.relations.has(id)),
  );
  if (named.length > 1) return [];
  const targets = new Set(
    attacks.flatMap((action) => ('target_ids' in action ? (action.target_ids ?? []) : [])),
  );
  // "I attack the goblins": no creature is read, and the reply aims at more than one.
  if (!named.length && targets.size > 1) return [];
  const atNamed = attacks.find(
    (action) =>
      'target_ids' in action &&
      action.target_ids?.some((target) => named[0]?.ids.includes(slugFor(target) ?? '')),
  );
  const kept = atNamed ?? attacks[0];
  return attacks.filter((action) => action !== kept);
}
