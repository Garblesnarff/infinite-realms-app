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
import { collectEntityMentions } from './attack-pair.js';
import { parseTacticalDigest } from './digest-parse.js';
import { translateLegacyAttackRolls } from './legacy-attack-translation.js';
import { readPlayerAttack, WEAPON_NOUN } from './player-attack-input.js';
import { groundPlayerDeclaredAction, requestPlayerAim } from './player-declared-action.js';
import { applyProseAttackIntent, inferProseAttackIntent } from './prose-attack-intent.js';

import type { LegacyAttackTranslationResult } from './legacy-attack-translation.js';
import type { ProseAttackInference } from './prose-attack-intent.js';
import type { DMResponse } from '../services/dm/dm-response-schema.js';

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

/**
 * The dead creature the player means to strike, when the declaring words name no living one
 * (#2253). Only those words count: "Dutch is dead. I swing my sword." is an attack on whoever is
 * nearest. Without this, a strike at a dead creature would fall to the nearest living one.
 */
function deadTargetOf(prompt: string, playerInput: string | undefined): string | null {
  const digest = playerInput ? parseTacticalDigest(prompt) : null;
  if (!digest?.dead.size) return null;
  const { source } = readPlayerAttack(playerInput!, {
    namesHostile: (text) => collectEntityMentions(digest, text).length > 0,
    namesWeapon: (text) => new RegExp(`\\b(?:${WEAPON_NOUN})\\b`, 'i').test(text),
  });
  const named = collectEntityMentions(digest, source)
    .flatMap((mention) => mention.ids)
    .filter((id) => id !== digest.activeId);
  if (!named.length || !named.every((id) => digest.dead.has(id))) return null;
  return digest.dead.get(named[0]!)!;
}

export function acceptWhateverWasEmitted(
  parsed: DMResponse,
  prompt: string,
  combatActive: boolean,
  playerMessage?: string,
): AcceptedResponse {
  // "I attack him to avenge Dutch": the avenged is not the one attacked (#2253).
  const playerInput = playerMessage?.replace(/\bto avenge\b[^,.;!?|]*/gi, '');
  const grounded = combatActive ? groundPlayerDeclaredAction(parsed, prompt, playerInput) : null;
  // A cone with a clear aim is grounded already, also when the player says that it goes over a body.
  const unaimed = combatActive && (!grounded || grounded.awaitingTarget);
  const deadTarget = unaimed ? deadTargetOf(prompt, playerInput) : null;
  if (deadTarget)
    return {
      response: requestPlayerAim(parsed, `${deadTarget} is already dead. Who do you aim at?`)
        .response,
      translation: null,
      inference: null,
      rewritten: true,
      awaitingTarget: true,
    };
  if (grounded)
    return {
      response: grounded.response,
      translation: null,
      inference: null,
      rewritten: true,
      awaitingTarget: grounded.awaitingTarget,
    };
  const translation = translateLegacyAttackRolls(parsed, prompt, combatActive);
  const translated = translation?.response ?? parsed;
  const inference = inferProseAttackIntent(translated, prompt, combatActive, playerInput);
  return {
    response: inference ? applyProseAttackIntent(translated, inference) : translated,
    translation,
    inference,
    rewritten: !!translation || !!inference,
  };
}
