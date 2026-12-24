import { collectEntityMentions } from './attack-pair.js';
import { readDeclaredHeal } from './declared-heal.js';
import { parseTacticalDigest } from './digest-parse.js';
import { narratedCastInsteadOfWeaponAttack } from './narrated-player-cast.js';
import {
  playerOwnWeapon,
  readPlayerAttack,
  strikesOnlyAPronoun,
  WEAPON_NOUN,
} from './player-attack-input.js';
import { nearestHostile, weaponIdFromProse } from './prose-attack-intent.js';
import {
  contradictsEngineOutcome,
  spliceContradictingSentences,
} from '../../../shared/narration-harm.js';
import { findPlayerCombatSpellInText } from '../data/spellData.js';

import type { DigestEntity, TacticalDigest } from './digest-parse.js';
import type { DMCombatAction, DMResponse } from '../services/dm/dm-response-schema.js';

/** An unrolled attack has not hit, missed, or dealt damage (#612). */
const UNROLLED_HIT = /\b(?:hits?|strikes?|damage[ds]?)\b/i;

/** Shown when every sentence was a verdict. Must not itself be a hit, miss, or damage claim. */
const UNROLLED_ATTACK_FALLBACK = 'The attack waits on your roll.';

/**
 * A declared attack has not been rolled yet (#612). Drop a sentence that already
 * calls it a miss or a hit. The shared detector, run both ways, catches a miss.
 * A hit or a damage figure is not a contradiction of either side, so those
 * sentences are dropped on their own. A reply that was only the verdict keeps
 * one neutral line.
 */
function withoutUnrolledAttackVerdict(text: string, description: string): string {
  let next = text;
  for (const success of [true, false]) {
    const claims = contradictsEngineOutcome(next, {
      success,
      requestType: 'attack',
      description,
    });
    if (claims.length) next = spliceContradictingSentences(next, claims, '');
  }
  const kept = next
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0 && !UNROLLED_HIT.test(sentence));
  const joined = kept.join(' ').trim();
  return joined.length > 0 ? joined : UNROLLED_ATTACK_FALLBACK;
}

/**
 * The creature a pronoun means (#2236): the nearest hostile, when it is the only one or the reply
 * aims its own attack at it too. The narration alone never picks a target for a player (#823), so
 * anything less sure still asks: another creature in the player's words, or a reply that aims at one.
 */
function hostilePointedAt(
  response: DMResponse,
  digest: TacticalDigest,
  actor: DigestEntity,
  playerInput: string,
): DigestEntity | null {
  if (!strikesOnlyAPronoun(playerInput)) return null;
  const nearest = nearestHostile(digest, actor);
  if (!nearest || nearest === 'tie') return null;
  const namesAnother = (text: string): boolean =>
    collectEntityMentions(digest, text).some(
      (mention) => !mention.ids.includes(nearest.id) && !mention.ids.includes(actor.id),
    );
  if (namesAnother(playerInput)) return null;
  const aimedAt = response.combat_actions.flatMap((action) =>
    action.actor_id === actor.id && 'target_ids' in action ? action.target_ids : [],
  );
  const aimsElsewhere =
    aimedAt.some((id) => id !== nearest.id) ||
    response.roll_requests.some(
      (request) => request.type === 'attack' && namesAnother(request.purpose),
    );
  if (aimsElsewhere) return null;
  return actor.relations.size === 1 || aimedAt.includes(nearest.id) ? nearest : null;
}

/** The reply's own attack, struck with the weapon the player named (#2236). Its target stays. */
function withPlayerOwnWeapon(
  response: DMResponse,
  actor: DigestEntity,
  playerInput: string,
): { response: DMResponse; awaitingTarget: boolean } | null {
  const weapon = playerOwnWeapon(playerInput);
  const isPlayerAttack = (action: DMCombatAction): boolean =>
    action.actor_id === actor.id && action.action_type === 'attack';
  if (!weapon || !response.combat_actions.some(isPlayerAttack)) return null;
  // An attack roll request beside it still needs the legacy translation.
  if (response.roll_requests.some((request) => request.type === 'attack')) return null;
  return {
    response: {
      ...response,
      combat_actions: response.combat_actions.map((action) =>
        isPlayerAttack(action) ? ({ ...action, weapon_id: weapon } as DMCombatAction) : action,
      ),
    },
    awaitingTarget: false,
  };
}

function requestPlayerAim(
  response: DMResponse,
  text = 'Who do you aim at?',
): { response: DMResponse; awaitingTarget: boolean } {
  return {
    response: {
      ...response,
      text,
      combat_transition: 'none',
      narration_segments: [],
      roll_requests: [],
      combat_actions: [],
      map_actions: [],
      options: [],
    },
    awaitingTarget: true,
  };
}

/**
 * A typed healing spell is the player's own action with the player's own target (#2271). It goes
 * first in the batch, and an attack in the same message ("... and I hit the goblin") follows it.
 */
export function groundPlayerDeclaredAction(
  response: DMResponse,
  prompt: string,
  playerInput: string | undefined,
  heldHealingSpells: readonly string[] = [],
): { response: DMResponse; awaitingTarget: boolean } | null {
  const digest = playerInput ? parseTacticalDigest(prompt) : null;
  const actor = digest?.activeId ? digest.entities.get(digest.activeId) : null;
  const heal =
    playerInput && digest && actor
      ? readDeclaredHeal(playerInput, digest, actor, heldHealingSpells)
      : null;
  if (!heal || !actor) return groundPlayerDeclaredStrike(response, prompt, playerInput);
  if (!heal.targetIds.length) return requestPlayerAim(response, 'Who do you heal?');
  const modelCast = response.combat_actions.find(
    (action) =>
      action.actor_id === actor.id &&
      action.action_type === 'cast_spell' &&
      action.spell_id === heal.spellId,
  );
  const action: DMCombatAction = {
    actor_id: actor.id,
    action_type: 'cast_spell',
    spell_id: heal.spellId,
    slot_level: heal.slotLevel ?? modelCast?.slot_level ?? null,
    target_ids: heal.targetIds,
    weapon_id: null,
    movement_feet: 0,
  };
  const others: DMResponse = {
    ...response,
    combat_actions: response.combat_actions.filter((existing) => existing !== modelCast),
  };
  const strike = groundPlayerDeclaredStrike(others, prompt, heal.rest);
  if (strike?.awaitingTarget) return strike;
  // No attack in the player's words: an attack that the model added is not the player's.
  const kept =
    strike?.response ??
    ({
      ...others,
      combat_actions: others.combat_actions.filter(
        (existing) =>
          existing.actor_id !== actor.id ||
          (existing.action_type !== 'attack' && existing.action_type !== 'cast_spell'),
      ),
      roll_requests: others.roll_requests.filter((request) => request.type !== 'attack'),
    } satisfies DMResponse);
  return {
    response: { ...kept, combat_actions: [action, ...kept.combat_actions] },
    awaitingTarget: false,
  };
}

/** Ground the player's cast/weapon before accepting a model-selected target or weapon (#823). */
function groundPlayerDeclaredStrike(
  response: DMResponse,
  prompt: string,
  playerInput: string | undefined,
): { response: DMResponse; awaitingTarget: boolean } | null {
  if (!playerInput) return null;
  const digest = parseTacticalDigest(prompt);
  const actor = digest?.activeId ? digest.entities.get(digest.activeId) : null;
  if (!digest || !actor) return null;
  const read = readPlayerAttack(playerInput, {
    namesHostile: (text) => collectEntityMentions(digest, text).length > 0,
    namesWeapon: (text) => new RegExp(`\\b(?:${WEAPON_NOUN})\\b`, 'i').test(text),
  });
  // A cast the engine cannot resolve must not keep the model's weapon attack (#1171).
  // A swing declared beside it still owns the turn: `read.declared` is already true.
  if (!read.declared) {
    return (
      narratedCastInsteadOfWeaponAttack(response, digest, actor, playerInput) ??
      withPlayerOwnWeapon(response, actor, playerInput)
    );
  }
  const spell = findPlayerCombatSpellInText(read.source);
  const targets = [
    ...new Set(
      collectEntityMentions(digest, read.source)
        .flatMap((mention) => mention.ids)
        .filter((id) => actor.relations.has(id)),
    ),
  ];
  const namedTarget = targets.length === 1 ? digest.entities.get(targets[0]) : null;
  const modelDeclaredAttack =
    response.combat_actions.some(
      (a) =>
        a.actor_id === actor.id && (a.action_type === 'attack' || a.action_type === 'cast_spell'),
    ) || response.roll_requests.some((r) => r.type === 'attack');
  const target =
    namedTarget ??
    (!spell && targets.length === 0 && modelDeclaredAttack
      ? hostilePointedAt(response, digest, actor, playerInput)
      : null);
  if (!spell) {
    // No named target: keep today's split. A model attack asks who to aim at. A model
    // that declared nothing falls through to the prose floor, which may take the nearest hostile.
    if (!target) {
      if (!modelDeclaredAttack) return null;
      return requestPlayerAim(response);
    }
    const action: DMCombatAction = {
      actor_id: actor.id,
      action_type: 'attack',
      target_ids: [target.id],
      weapon_id: weaponIdFromProse(read.source),
      spell_id: null,
      slot_level: null,
      movement_feet: 0,
    };
    // The player named one hostile. That is the attack, even when the model wrote
    // only a miss and no action (#612). The die has not been rolled.
    const description = `${action.weapon_id ?? 'attack'} against ${target.name || target.id}`;
    return {
      response: {
        ...response,
        text: withoutUnrolledAttackVerdict(response.text ?? '', description),
        // The die has not been rolled, so a fabricated hit cannot change HP (#612).
        damage: null,
        combat_actions: [
          ...response.combat_actions.filter(
            (a) =>
              a.actor_id !== actor.id ||
              (a.action_type !== 'attack' && a.action_type !== 'cast_spell'),
          ),
          action,
        ],
        roll_requests: response.roll_requests.filter(
          (r) => r.type !== 'attack' && r.type !== 'damage',
        ),
      },
      awaitingTarget: false,
    };
  }
  const cone = spell.areaOfEffect?.shape === 'cone';
  if (spell.areaOfEffect && !cone) return null;
  const modelCast = response.combat_actions.find(
    (a) => a.actor_id === actor.id && a.action_type === 'cast_spell' && a.spell_id === spell.id,
  );
  const slotLevel = spell.level === 0 ? null : (modelCast?.slot_level ?? spell.level);
  const compass = /\b(north(?:east|west)?|south(?:east|west)?|east|west)\b/i
    .exec(read.source)?.[1]
    .toLowerCase();
  const direction = target
    ? { x: target.x - actor.x, y: target.y - actor.y }
    : cone && compass
      ? {
          x: compass.includes('east') ? 1 : compass.includes('west') ? -1 : 0,
          y: compass.includes('north') ? -1 : compass.includes('south') ? 1 : 0,
        }
      : null;
  if ((!cone && !target) || (cone && (!direction || (!direction.x && !direction.y)))) {
    return requestPlayerAim(response);
  }
  if (!cone && !modelDeclaredAttack) return null;
  const action: DMCombatAction = cone
    ? {
        actor_id: actor.id,
        action_type: 'cast_spell',
        spell_id: spell.id,
        slot_level: slotLevel,
        origin: { x: actor.x, y: actor.y },
        direction,
      }
    : {
        actor_id: actor.id,
        action_type: 'cast_spell',
        spell_id: spell.id,
        slot_level: slotLevel,
        target_ids: [target!.id],
        weapon_id: null,
        movement_feet: 0,
      };
  return {
    response: {
      ...response,
      combat_actions: [
        ...response.combat_actions.filter(
          (a) =>
            a.actor_id !== actor.id ||
            (a.action_type !== 'attack' && a.action_type !== 'cast_spell'),
        ),
        action,
      ],
      roll_requests: response.roll_requests.filter((r) => r.type !== 'attack'),
    },
    awaitingTarget: false,
  };
}
