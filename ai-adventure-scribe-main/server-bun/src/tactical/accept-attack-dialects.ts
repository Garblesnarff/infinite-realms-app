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
import { collectEntityMentions, deadNamedIn } from './attack-pair.js';
import { nameTheDead } from './dead-names.js';
import { parseTacticalDigest } from './digest-parse.js';
import { translateLegacyAttackRolls } from './legacy-attack-translation.js';
import {
  MAX_TYPED_ACTION_LENGTH,
  playerAffirmedText,
  startsStrike,
} from './player-attack-input.js';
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

/** "I cast Hex on Dutch": a spell without damage is no attack to the readers, and has a target too. */
const CASTS = /^(?:i(?:'ll| will)?\s+)?cast\b/i;

interface Strikes {
  clauses: string[];
  declared: boolean;
}

/** The clauses that declare the player's attack: "I draw my sword and attack Dutch" is one too. */
function strikeClauses(
  digest: TacticalDigest,
  playerInput: string,
  heldSpells: readonly string[],
): Strikes {
  const { declared, source } = attackIn(playerInput, digest, heldSpells);
  // `source` joins the clauses with a comma, and no clause holds one.
  if (declared) return { clauses: source.split(', '), declared };
  const clauses = playerAffirmedText(playerInput)
    .split(/[,.;!?|]+|\s+(?:and|then|but)\s+/i)
    .map((clause) => clause.trim())
    .filter((clause) => startsStrike(clause) || CASTS.test(clause));
  return { clauses, declared };
}

/** The hero's own attack or spell, with a creature as its target. */
const actsOnCreature = (
  action: DMCombatAction,
  digest: TacticalDigest,
): action is Extract<DMCombatAction, { target_ids: string[] }> =>
  action.actor_id === digest.activeId &&
  'target_ids' in action &&
  (action.action_type === 'attack' || action.action_type === 'cast_spell') &&
  action.target_ids.length > 0;

/**
 * The dead creature the player means to strike, when the declaring words name no living one
 * (#2253). Only those words count: "Dutch is dead. I swing my sword." is an attack on whoever is
 * nearest. Without this, a strike at a dead creature would fall to the nearest living one.
 */
function deadTargetOf(
  response: DMResponse,
  digest: TacticalDigest,
  { clauses, declared }: Strikes,
  grounded: { awaitingTarget?: boolean } | null,
): string | null {
  // Words that no reader takes for an attack keep what the model wrote for the hero. A cast that is
  // grounded has no rule in a fight: Revivify is meant for the dead.
  const strikes = declared || !grounded ? clauses : clauses.filter((clause) => !CASTS.test(clause));
  const isModels =
    response.combat_actions.some((action) => actsOnCreature(action, digest)) ||
    response.roll_requests.some((request) => request.type === 'attack');
  if (declared ? grounded && !grounded.awaitingTarget : !isModels) return null;
  return deadNamedIn(digest, strikes.join(', '), true);
}

/**
 * "I draw my sword and attack the wolf": no reader takes these words for a declared attack, so the
 * attack that the model wrote stays. It goes to the one creature that the words name (#2253).
 */
function atTheNamedOne(
  response: DMResponse,
  digest: TacticalDigest,
  { clauses, declared }: Strikes,
): DMResponse {
  const hostiles = digest.entities.get(digest.activeId ?? '')?.relations;
  const named = collectEntityMentions(digest, clauses.join(', ')).filter(({ ids }) =>
    ids.some((id) => hostiles?.has(id)),
  );
  if (declared || named.length !== 1 || named[0]!.ids.length !== 1) return response;
  return {
    ...response,
    combat_actions: response.combat_actions.map((action) =>
      actsOnCreature(action, digest) && action.target_ids.every((id) => hostiles?.has(id))
        ? { ...action, target_ids: named[0]!.ids }
        : action,
    ),
  };
}

export function acceptWhateverWasEmitted(
  emitted: DMResponse,
  prompt: string,
  combatActive: boolean,
  playerMessage?: string,
  heldSpells: readonly string[] = [],
): AcceptedResponse {
  // "I attack him to avenge Dutch": the avenged is not the one attacked (#2253).
  const isStory = (playerMessage?.length ?? 0) > MAX_TYPED_ACTION_LENGTH;
  const words = isStory ? undefined : playerMessage?.replace(/\bto avenge\b[^,.;!?|]*/gi, '');
  const digest = combatActive && words ? parseTacticalDigest(prompt) : null;
  const named =
    words && digest?.dead.size
      ? nameTheDead(words, digest, {
          strikes: (text) => strikeClauses(digest, text, heldSpells).clauses,
          spellName: (clause) => findPlayerCombatSpellInText(clause, heldSpells)?.name,
        })
      : null;
  const playerInput = named?.text ?? words;
  const strikes = named && digest ? strikeClauses(digest, named.text, heldSpells) : null;
  const parsed = strikes && digest ? atTheNamedOne(emitted, digest, strikes) : emitted;
  const grounded = combatActive
    ? groundPlayerDeclaredAction(parsed, prompt, playerInput, heldSpells)
    : null;
  // A cone with a clear aim is grounded already, also when the player says that it goes over a body.
  const deadTarget = strikes && digest ? deadTargetOf(parsed, digest, strikes, grounded) : null;
  if (deadTarget)
    return {
      response: requestPlayerAim(
        parsed,
        `${named?.isNameless ? 'That creature' : deadTarget} is already dead. Who do you aim at?`,
      ).response,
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
  // With no player words the narration would be read, and a story message is not that case.
  const inference = isStory
    ? null
    : inferProseAttackIntent(translated, prompt, combatActive, playerInput, heldSpells);
  return {
    response: inference ? applyProseAttackIntent(translated, inference) : translated,
    translation,
    inference,
    rewritten: !!translation || !!inference,
  };
}
