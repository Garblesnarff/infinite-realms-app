import { collectEntityMentions } from './attack-pair.js';
import { askForEffect, readDeclaredEffect } from './declared-effect.js';
import { chooseHealingSpell, readDeclaredHeals } from './declared-heal.js';
import { parseTacticalDigest, resolveDigestEntity } from './digest-parse.js';
import { narratedCastInsteadOfWeaponAttack } from './narrated-player-cast.js';
import {
  playerOwnWeapon,
  readPlayerAttack,
  strikesOnlyAPronoun,
  WEAPON_NOUN,
} from './player-attack-input.js';
import { nearestHostile, weaponIdFromProse } from './prose-attack-intent.js';
import { readSplitTargets } from './split-targets.js';
import { targetAfterVerb } from './typed-target.js';
import {
  contradictsEngineOutcome,
  spliceContradictingSentences,
} from '../../../shared/narration-harm.js';
import { isPlayerCombatHealingSpellId } from '../../../shared/player-combat-spells.js';
import {
  findPlayerCombatSpellInText,
  getSpellById,
  resolveCatalogSpell,
} from '../data/spellData.js';

import type { DigestEntity, TacticalDigest } from './digest-parse.js';
import type { PlayerAttackRead } from './player-attack-input.js';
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

export function requestPlayerAim(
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

export const attackIn = (
  text: string,
  digest: TacticalDigest,
  heldSpells: readonly string[],
): PlayerAttackRead =>
  readPlayerAttack(text, {
    heldSpells,
    namesHostile: (clause) => collectEntityMentions(digest, clause).length > 0,
    namesWeapon: (clause) => new RegExp(`\\b(?:${WEAPON_NOUN})\\b`, 'i').test(clause),
  });

/** The words that `readDeclaredHeals` reads, with the hero's own spell and a companion's name. */
function askHowToHeal(heldSpells: readonly string[], ally: DigestEntity | undefined): string {
  const spell = getSpellById(heldSpells[0] ?? '')?.name ?? 'Cure Wounds';
  return `Which healing spell do you cast, and on whom? For example: "I cast ${spell} on ${ally ? (ally.name ?? ally.id) : 'myself'}."`;
}

/**
 * A typed healing spell is the player's own action with the player's own target (#2271). The model
 * never casts one for the hero: a healing cast that the player's words do not declare is asked about.
 */
export function groundPlayerDeclaredAction(
  response: DMResponse,
  prompt: string,
  playerInput: string | undefined,
  heldSpells: readonly string[] = [],
  /** The foes that the words aim at, when `typedTarget` read them (#2253). */
  aimedAt?: string[][],
): { response: DMResponse; awaitingTarget: boolean } | null {
  // The sheet's Cast button names its spell in a tag, and the client picks the target.
  const digest =
    playerInput && !/\[spell_id=/i.test(playerInput) ? parseTacticalDigest(prompt) : null;
  const actor = digest?.activeId ? digest.entities.get(digest.activeId) : null;
  if (!playerInput || !digest || !actor) {
    return groundPlayerDeclaredStrike(response, prompt, playerInput, heldSpells, aimedAt);
  }
  const effectCast = groundPlayerDeclaredEffect(
    response,
    prompt,
    playerInput,
    { digest, actor },
    heldSpells,
    aimedAt,
  );
  if (effectCast) return effectCast;
  const heldHealingSpells = heldSpells.filter(isPlayerCombatHealingSpellId);
  // The model writes the hero and the spell in several spellings ("Adda", "cure_wounds").
  const isHeroes = (action: DMCombatAction): boolean =>
    (resolveDigestEntity(digest, action.actor_id)?.id ?? actor.id) === actor.id;
  const isModelHeal = (action: DMCombatAction): boolean =>
    isHeroes(action) &&
    action.action_type === 'cast_spell' &&
    isPlayerCombatHealingSpellId(resolveCatalogSpell(action.spell_id)?.id);
  const hasModelHeal = response.combat_actions.some(isModelHeal);
  const withoutHeals: DMResponse = hasModelHeal
    ? { ...response, combat_actions: response.combat_actions.filter((a) => !isModelHeal(a)) }
    : response;

  const ally = [...digest.entities.values()].find(
    (entity) => entity.id !== actor.id && !actor.relations.has(entity.id),
  );
  const askHow = (): { response: DMResponse; awaitingTarget: boolean } =>
    requestPlayerAim(response, askHowToHeal(heldHealingSpells, ally));

  const declared = readDeclaredHeals(playerInput, digest, actor);
  // "I heal Bram" from a hero with no healing spell is the storyteller's (a potion, Lay on Hands).
  if (!declared || (!declared.heal?.spellId && !heldHealingSpells.length)) {
    const strike = groundPlayerDeclaredStrike(
      withoutHeals,
      prompt,
      playerInput,
      heldSpells,
      aimedAt,
    );
    return strike || !hasModelHeal ? strike : askHow();
  }
  const { heal, rest } = declared;
  if (!heal) {
    // The dead are not on the board, so the form does not read their names (#2253).
    const after = /\b(?:heal|cure wounds|healing word)\b(.*)/is.exec(playerInput)?.[1];
    const target = digest.dead.size && after ? targetAfterVerb(after, digest, true) : null;
    return target && 'dead' in target
      ? requestPlayerAim(
          response,
          `${target.dead ?? 'That creature'} is dead, and a healing spell does not bring back the dead. Who do you heal?`,
        )
      : askHow();
  }
  if (!heal.targetIds.length) return requestPlayerAim(response, 'Who do you heal?');
  const strike = groundPlayerDeclaredStrike(withoutHeals, prompt, rest, heldSpells, aimedAt, true);
  if (strike?.awaitingTarget) return strike;
  const declaresStrike = attackIn(rest, digest, heldSpells).declared;
  if (!strike && declaresStrike) return requestPlayerAim(response);
  // Words that nobody read may be the attack that the model wrote down: ask, do not drop it.
  const isHeroesAttack = (action: DMCombatAction): boolean =>
    isHeroes(action) && action.action_type === 'attack';
  if (!strike && declared.hasUnread && withoutHeals.combat_actions.some(isHeroesAttack)) {
    return askHow();
  }
  const spellId = chooseHealingSpell(heldHealingSpells, heal, { digest, actor }, declaresStrike);
  if (!spellId) return askHow();
  const cast: DMCombatAction = {
    actor_id: actor.id,
    action_type: 'cast_spell',
    spell_id: spellId,
    // No level named: the engine takes the lowest slot, never one that the model picked.
    slot_level: heal.slotLevel,
    target_ids: heal.targetIds,
    weapon_id: null,
    movement_feet: 0,
  };
  // No attack in the player's words: an attack that the model added is not the player's. Another
  // spell that the player named (Bless) stays.
  const kept: DMResponse = strike?.response ?? {
    ...withoutHeals,
    combat_actions: withoutHeals.combat_actions.filter(
      (existing) =>
        !isHeroes(existing) ||
        (existing.action_type !== 'attack' &&
          (existing.action_type !== 'cast_spell' ||
            rest
              .toLowerCase()
              .includes(getSpellById(existing.spell_id ?? '')?.name.toLowerCase() ?? '\n'))),
    ),
    roll_requests: withoutHeals.roll_requests.filter((request) => request.type !== 'attack'),
  };
  // A bonus-action spell goes before the attack, which can end the turn. A spell that needs the
  // Action keeps the player's order: the first of the two gets it.
  const needsAction = !getSpellById(spellId)?.castingTime.toLowerCase().includes('bonus action');
  return {
    response: {
      ...kept,
      combat_actions:
        needsAction && declared.strikeFirst
          ? [...kept.combat_actions, cast]
          : [cast, ...kept.combat_actions],
    },
    awaitingTarget: false,
  };
}

/**
 * #2271: a typed Hold Person, Bane or Command is the player's spell on the player's creature. An attack
 * beside it is read as ever, and a bonus-action spell goes before it.
 */
function groundPlayerDeclaredEffect(
  response: DMResponse,
  prompt: string,
  playerInput: string,
  { digest, actor }: { digest: TacticalDigest; actor: DigestEntity },
  heldSpells: readonly string[],
  aimedAt: string[][] | undefined,
): { response: DMResponse; awaitingTarget: boolean } | null {
  const declared = readDeclaredEffect(playerInput, digest, actor);
  // Nobody commands with a spell that they do not have: "I command the guard to halt" is talk then.
  if (!declared || !heldSpells.includes(declared.effect.id)) return null;
  const { effect, option, slotLevel } = declared;
  const allies = [...digest.entities.values()].filter(({ id }) => !actor.relations.has(id));
  const foes = [...actor.relations.keys()].flatMap((id) => digest.entities.get(id) ?? []);
  // Nobody named, and only one to choose: that one.
  const only = effect.aim === 'friend' ? allies : foes;
  const targets = declared.targets?.length
    ? declared.targets
    : declared.targets && only.length === 1
      ? only
      : null;
  if (!targets || (effect.options && !option)) {
    return requestPlayerAim(response, askForEffect(declared));
  }
  const isHeroes = (action: DMCombatAction): boolean =>
    (resolveDigestEntity(digest, action.actor_id)?.id ?? actor.id) === actor.id;
  const others: DMResponse = {
    ...response,
    combat_actions: response.combat_actions.filter(
      (action) =>
        !isHeroes(action) ||
        !(action.action_type === 'cast_spell' || action.action_type === 'attack'),
    ),
    roll_requests: response.roll_requests.filter((request) => request.type !== 'attack'),
  };
  const strike = declared.rest
    ? groundPlayerDeclaredStrike(others, prompt, declared.rest, heldSpells, aimedAt, true)
    : null;
  if (strike?.awaitingTarget) return strike;
  const base = {
    actor_id: actor.id,
    action_type: 'cast_spell' as const,
    spell_id: effect.id,
    // No level named: the engine takes the lowest slot that can pay.
    slot_level: slotLevel,
  };
  const cast: DMCombatAction =
    effect.aim === 'area'
      ? { ...base, origin: { x: targets[0].x, y: targets[0].y }, direction: null }
      : {
          ...base,
          target_ids: targets.map(({ id }) => id),
          weapon_id: null,
          movement_feet: 0,
          ...(option ? { spell_option: option } : {}),
        };
  const kept = strike?.response ?? others;
  return {
    response: { ...kept, combat_actions: [cast, ...kept.combat_actions] },
    awaitingTarget: false,
  };
}

/** Ground the player's cast/weapon before accepting a model-selected target or weapon (#823). */
function groundPlayerDeclaredStrike(
  response: DMResponse,
  prompt: string,
  playerInput: string | undefined,
  heldSpells: readonly string[],
  aimedAt: string[][] | undefined,
  /** A healing spell stands beside it, so no later reader looks for a cast the model left out. */
  besideHeal = false,
): { response: DMResponse; awaitingTarget: boolean } | null {
  if (!playerInput) return null;
  const digest = parseTacticalDigest(prompt);
  const actor = digest?.activeId ? digest.entities.get(digest.activeId) : null;
  if (!digest || !actor) return null;
  const read = attackIn(playerInput, digest, heldSpells);
  // A cast the engine cannot resolve must not keep the model's weapon attack (#1171).
  // A swing declared beside it still owns the turn: `read.declared` is already true.
  if (!read.declared) {
    return (
      narratedCastInsteadOfWeaponAttack(response, digest, actor, playerInput) ??
      withPlayerOwnWeapon(response, actor, playerInput)
    );
  }
  const spell = findPlayerCombatSpellInText(read.source, heldSpells);
  const named = aimedAt ?? collectEntityMentions(digest, read.source).map(({ ids }) => ids);
  const targets = [...new Set(named.flat().filter((id) => actor.relations.has(id)))];
  // "Magic Missile at the goblin and the wolf": a spell that can split names them all (#2271).
  const splitTargets = spell?.strikesByLevel
    ? readSplitTargets(playerInput, spell.name, digest, actor)
    : null;
  if (splitTargets && !splitTargets.targetIds.length) return requestPlayerAim(response);
  const namedTargets = splitTargets?.targetIds ?? targets;
  const namedTarget =
    splitTargets || namedTargets.length === 1 ? digest.entities.get(namedTargets[0]) : null;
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
  // An area that starts at the hero is aimed in a direction; a burst is aimed at a point (#2271).
  const aimed = !!spell.areaOfEffect && /^self\b/i.test(spell.range.trim());
  const burst = !!spell.areaOfEffect && !aimed;
  const modelCast = response.combat_actions.find(
    (a) => a.actor_id === actor.id && a.action_type === 'cast_spell' && a.spell_id === spell.id,
  );
  if (burst && !modelDeclaredAttack) return null;
  // The model's own point can take in more foes than the one that the player named.
  const point = !burst
    ? null
    : modelCast && 'origin' in modelCast
      ? modelCast.origin
      : target && { x: target.x, y: target.y };
  const slotLevel =
    spell.level === 0 ? null : (splitTargets?.slotLevel ?? modelCast?.slot_level ?? spell.level);
  const compass = /\b(north(?:east|west)?|south(?:east|west)?|east|west)\b/i
    .exec(read.source)?.[1]
    .toLowerCase();
  const direction = target
    ? { x: target.x - actor.x, y: target.y - actor.y }
    : aimed && compass
      ? {
          x: compass.includes('east') ? 1 : compass.includes('west') ? -1 : 0,
          y: compass.includes('north') ? -1 : compass.includes('south') ? 1 : 0,
        }
      : null;
  if ((!aimed && !target && !point) || (aimed && (!direction || (!direction.x && !direction.y)))) {
    return requestPlayerAim(response);
  }
  if (!spell.areaOfEffect && !modelDeclaredAttack && !besideHeal) return null;
  const action: DMCombatAction = spell.areaOfEffect
    ? {
        actor_id: actor.id,
        action_type: 'cast_spell',
        spell_id: spell.id,
        slot_level: slotLevel,
        origin: point ?? { x: actor.x, y: actor.y },
        direction: burst ? null : direction,
      }
    : {
        actor_id: actor.id,
        action_type: 'cast_spell',
        spell_id: spell.id,
        slot_level: slotLevel,
        target_ids: splitTargets?.targetIds ?? [target!.id],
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
