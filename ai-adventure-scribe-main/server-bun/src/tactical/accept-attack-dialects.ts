/**
 * The acceptance ladder: whatever envelope an attack arrives in, it leaves here as an action.
 *
 * Three channels are read in descending order of explicitness, and exactly one claims each
 * response:
 *
 *   1. `combat_actions` the model wrote itself — passed through untouched.
 *   2. Attack-shaped `roll_requests` — rewritten by `legacy-attack-translation`. This is the
 *      dialect the prompt teaches, because it is the only one gemini-3.1-flash-lite reliably
 *      speaks (proven across runs 5-8 by eleven corrective firings that changed nothing).
 *   3. Narration alone — read by `prose-attack-intent`. Run 9 emptied the first two channels
 *      for thirty consecutive turns while narrating twenty-three attacks, so this floor is the
 *      difference between a fight and a slideshow.
 *
 * The ordering matters as much as the layers. The floor runs on the POST-translation response,
 * so an attack that was translated already counts as declared and cannot be read a second time
 * out of the paragraph that describes it — one swing, one roll.
 */
import { parseTacticalDigest } from './digest-parse.js';
import { translateLegacyAttackRolls } from './legacy-attack-translation.js';
import { endOfMessage, playerAffirmedText, wordsAfterStrike } from './player-attack-input.js';
import {
  attackIn,
  groundPlayerDeclaredAction,
  requestPlayerAim,
} from './player-declared-action.js';
import { applyProseAttackIntent, inferProseAttackIntent } from './prose-attack-intent.js';
import { targetAfterVerb } from './typed-target.js';
import { findPlayerCombatSpellInText } from '../data/spellData.js';

import type { TacticalDigest } from './digest-parse.js';
import type { LegacyAttackTranslationResult } from './legacy-attack-translation.js';
import type { ProseAttackInference } from './prose-attack-intent.js';
import type { TypedTarget } from './typed-target.js';
import type { DMCombatAction, DMResponse } from '../services/dm/dm-response-schema.js';

export type AcceptedResponse = {
  response: DMResponse;
  /** Set when layer 2 claimed the response. */
  translation: LegacyAttackTranslationResult | null;
  /** Set when layer 3 claimed it. Never set alongside a translation of the same attack. */
  inference: ProseAttackInference | null;
  /** False when the model already spoke the engine's dialect and nothing was rewritten. */
  rewritten: boolean;
  awaitingTarget?: boolean;
};

/** The hero's own attack or spell, with a creature as its target. */
const actsOnCreature = (
  action: DMCombatAction,
  digest: TacticalDigest,
): action is Extract<DMCombatAction, { target_ids: string[] }> =>
  action.actor_id === digest.activeId &&
  'target_ids' in action &&
  (action.action_type === 'attack' || action.action_type === 'cast_spell') &&
  action.target_ids.length > 0;

interface TypedAim {
  target: TypedTarget;
  /** The older readers take the words for an attack. */
  declared: boolean;
  isCast: boolean;
  /** The one living creature that all the words aim at. */
  only: string | null;
}

/** Whom the player's words aim at, on a board with a dead creature (#2253). */
function readAim(
  digest: TacticalDigest,
  playerInput: string,
  heldSpells: readonly string[],
): TypedAim | null {
  const { declared, source } = attackIn(playerInput, digest, heldSpells);
  // "I draw my sword and attack Dutch" is no declaration to that reader, nor is a spell with no
  // damage, but the DM can write an attack for both.
  const parts = (declared ? source : playerAffirmedText(playerInput)).split(
    /[,.;!?|]+|\s+(?:and|then|but)\s+/i,
  );
  // "I attack Dutch and the orc" is one attack on two, "I kick Dutch and hit the orc" is two.
  const clauses = declared ? [...source.split(', '), ...parts] : parts;
  const aims = [...new Set(clauses)].flatMap((clause) => {
    const spell = findPlayerCombatSpellInText(clause, heldSpells)?.name;
    const isCast = !!spell || /^\s*(?:i(?:'ll)?\s+)?cast\b/i.test(clause);
    const after = spell
      ? clause.slice(clause.toLowerCase().indexOf(spell.toLowerCase()) + spell.length)
      : isCast
        ? /\s(?:at|on)\s.*/is.exec(clause)?.[0]
        : wordsAfterStrike(clause.trim());
    const target = after ? targetAfterVerb(after, digest) : null;
    return target ? [{ target, isCast }] : [];
  });
  // "I attack Dutch, then I attack the orc": the living one is still attacked.
  // A declared spell is the one action that is made, so then only its own target counts.
  const casts = declared ? aims.filter(({ isCast }) => isCast) : [];
  const read = casts.length ? casts : aims;
  const aim = read.find(({ target }) => 'living' in target) ?? read[0];
  const named = aims.flatMap(({ target }) => ('living' in target ? target.living : [[]]));
  const id = named[0]?.[0];
  const only = id && named.every((ids) => ids.length === 1 && ids[0] === id) ? id : null;
  return aim ? { ...aim, declared, only } : null;
}

export function acceptWhateverWasEmitted(
  emitted: DMResponse,
  prompt: string,
  combatActive: boolean,
  playerMessage?: string,
  heldSpells: readonly string[] = [],
): AcceptedResponse {
  const playerInput = playerMessage && endOfMessage(playerMessage);
  const digest = combatActive && playerInput ? parseTacticalDigest(prompt) : null;
  const aim = playerInput && digest?.dead.size ? readAim(digest, playerInput, heldSpells) : null;
  const aimedAt = aim ? ('living' in aim.target ? aim.target.living : []) : undefined;
  // An action of the DM on a dead creature goes to the one living creature that the words name.
  // Each other action stays as the DM declared it.
  const only = !aim?.declared && aim?.only;
  const parsed =
    only && digest
      ? {
          ...emitted,
          combat_actions: emitted.combat_actions.map((action) =>
            actsOnCreature(action, digest) && action.target_ids.every((id) => digest.dead.has(id))
              ? { ...action, target_ids: [only] }
              : action,
          ),
        }
      : emitted;
  const grounded = combatActive
    ? groundPlayerDeclaredAction(parsed, prompt, playerInput, heldSpells, aimedAt)
    : null;
  if (aim && digest && 'dead' in aim.target) {
    // An area can go off over a body. Revivify, which has no rule in a fight, is meant for the dead.
    const isPlaced = grounded?.response.combat_actions.some((action) => 'origin' in action);
    const isAttack = aim.declared
      ? !isPlaced
      : !(aim.isCast && grounded) &&
        (parsed.combat_actions.some((action) => actsOnCreature(action, digest)) ||
          parsed.roll_requests.some((request) => request.type === 'attack'));
    if (isAttack)
      return {
        response: requestPlayerAim(
          parsed,
          `${aim.target.dead ?? 'That creature'} is already dead. Who do you aim at?`,
        ).response,
        translation: null,
        inference: null,
        rewritten: true,
        awaitingTarget: true,
      };
  }
  if (grounded)
    return {
      response: grounded.response,
      translation: null,
      inference: null,
      rewritten: true,
      awaitingTarget: grounded.awaitingTarget,
    };
  const translation = translateLegacyAttackRolls(parsed, prompt, combatActive, heldSpells);
  const translated = translation?.response ?? parsed;
  const inference = inferProseAttackIntent(
    translated,
    prompt,
    combatActive,
    playerInput,
    heldSpells,
    aimedAt,
  );
  return {
    response: inference ? applyProseAttackIntent(translated, inference) : translated,
    translation,
    inference,
    rewritten: !!translation || !!inference,
  };
}
