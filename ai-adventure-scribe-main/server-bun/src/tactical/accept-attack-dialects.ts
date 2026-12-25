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
import { deadNamedIn } from './attack-pair.js';
import { nameTheDead } from './dead-names.js';
import { parseTacticalDigest } from './digest-parse.js';
import { translateLegacyAttackRolls } from './legacy-attack-translation.js';
import { playerAffirmedText, startsStrike } from './player-attack-input.js';
import {
  attackIn,
  groundPlayerDeclaredAction,
  requestPlayerAim,
} from './player-declared-action.js';
import { applyProseAttackIntent, inferProseAttackIntent } from './prose-attack-intent.js';
import { findPlayerCombatSpellInText } from '../data/spellData.js';

import type { TacticalDigest } from './digest-parse.js';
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

/** The clauses that declare the player's attack: "I draw my sword and attack Dutch" is one too. */
function strikeClauses(
  digest: TacticalDigest,
  playerInput: string,
  heldSpells: readonly string[],
): { clauses: string[]; declared: boolean } {
  const { declared, source } = attackIn(playerInput, digest, heldSpells);
  // `source` joins the clauses with a comma, and no clause holds one.
  if (declared) return { clauses: source.split(', '), declared };
  const clauses = playerAffirmedText(playerInput)
    .split(/[,.;!?|]+|\s+(?:and|then|but)\s+/i)
    .map((clause) => clause.trim())
    .filter(startsStrike);
  return { clauses, declared };
}

/**
 * The dead creature the player means to strike, when the declaring words name no living one
 * (#2253). Only those words count: "Dutch is dead. I swing my sword." is an attack on whoever is
 * nearest. Without this, a strike at a dead creature would fall to the nearest living one.
 */
function deadTargetOf(
  response: DMResponse,
  digest: TacticalDigest,
  playerInput: string,
  heldSpells: readonly string[],
  unaimed: boolean,
): string | null {
  const { clauses, declared } = strikeClauses(digest, playerInput, heldSpells);
  // Words that no reader takes for an attack keep the attack that the model wrote for the hero.
  const isModelsAttack =
    response.combat_actions.some(
      (action) => action.actor_id === digest.activeId && action.action_type === 'attack',
    ) || response.roll_requests.some((request) => request.type === 'attack');
  if (declared ? !unaimed : !isModelsAttack) return null;
  return deadNamedIn(digest, clauses.join(', '), true);
}

export function acceptWhateverWasEmitted(
  parsed: DMResponse,
  prompt: string,
  combatActive: boolean,
  playerMessage?: string,
  heldSpells: readonly string[] = [],
): AcceptedResponse {
  // "I attack him to avenge Dutch": the avenged is not the one attacked (#2253).
  const words = playerMessage?.replace(/\bto avenge\b[^,.;!?|]*/gi, '');
  const digest = combatActive && words ? parseTacticalDigest(prompt) : null;
  const playerInput =
    words && digest?.dead.size
      ? nameTheDead(
          words,
          digest,
          (text) => strikeClauses(digest, text, heldSpells).clauses,
          (clause) => findPlayerCombatSpellInText(clause, heldSpells)?.name,
        )
      : words;
  const grounded = combatActive
    ? groundPlayerDeclaredAction(parsed, prompt, playerInput, heldSpells)
    : null;
  // A cone with a clear aim is grounded already, also when the player says that it goes over a body.
  const deadTarget =
    playerInput && digest?.dead.size
      ? deadTargetOf(
          parsed,
          digest,
          playerInput,
          heldSpells,
          !grounded || !!grounded.awaitingTarget,
        )
      : null;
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
  const translation = translateLegacyAttackRolls(parsed, prompt, combatActive, heldSpells);
  const translated = translation?.response ?? parsed;
  const inference = inferProseAttackIntent(
    translated,
    prompt,
    combatActive,
    playerInput,
    heldSpells,
  );
  return {
    response: inference ? applyProseAttackIntent(translated, inference) : translated,
    translation,
    inference,
    rewritten: !!translation || !!inference,
  };
}
