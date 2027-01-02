/**
 * Turn-pipeline integration for the deterministic combat entry gate (#1779 §1–§2).
 *
 * `POST /v1/llm/generate` is the single funnel every DM turn passes through, which makes it the
 * only place where "before the turn's narration returns" is a statement about wall-clock rather
 * than a hope about client ordering. The gate runs here, after contract enforcement (so it
 * judges the accepted dialect, not the raw one) and before the response leaves the server.
 *
 * On entry the returned envelope receives `combat_entry_pending`, an explicit, auditable handoff
 * containing the server-derived combatants and sanitized scene. It is deliberately not seated
 * here: the player must confirm the entry and may provide their own initiative d20 through the
 * separate `/v1/combat/sessions/:sessionId/enter` endpoint.
 */
import {
  loadSessionCampaignMonsterIndex,
  loadSessionEncounterContext,
} from './combat/combat-entry-campaign-index.js';
import {
  detectCombatEntry,
  dmResponseTargetsDeclinedActor,
  isPlayerAttackOnDeclinedActor,
  mapActionTarget,
  synthesizeSceneSpec,
} from './combat/combat-entry-gate.js';
import { nameUnresolvedCombatants } from './combat/combat-entry-unnamed-hostile.js';
import { saysFullName, settleDeclaredAttack } from './combat/declared-attack-target.js';
import { expandDerivedCombatants } from './combat/encounter-sizing.js';
import {
  actorKeyOf,
  liftCombatEntryDecline,
  readDeclinedCombatEntryActorKeys,
} from './combat/pending-combat-entry.js';
import { sanitizeSceneSpec as defaultSanitizeSceneSpec } from './combat/scene-spec-sanitizer.js';
import { isSelfHarmAct } from '../../../shared/lethal-action-detector';
import { isUnresolvedNpcName } from '../../../shared/unresolved-creature-name';
import { logger } from '../lib/logger.js';
import {
  detectDeclaredAttack,
  type CombatIntentActor,
  type DeclaredAttack,
} from './combat/combat-intent-gate.js';

import type { CampaignMonsterIndex } from './combat/campaign-monster-index.js';
import type {
  CombatEntryGateDeps,
  CombatEntryPending,
  CombatEntryPlayer,
  CombatEntryResponse,
} from './combat/combat-entry-gate.js';
import type { EncounterContext } from './combat/encounter-sizing.js';
import type { LLMResponse } from './llm-provider-service.js';
import type { PlaceFightRecipe } from './story-map/story-map-service.js';

/** What the client must send for the server to be able to seat the player in an encounter. */
export interface CombatEntryContext {
  sessionId: string;
  player: CombatEntryPlayer;
}

const parseEnvelope = (text: string): Record<string, unknown> | null => {
  try {
    const parsed = JSON.parse(
      text
        .trim()
        .replace(/^```(?:json)?\s*/, '')
        .replace(/\s*```$/, ''),
    );
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

const hasAuthoredCombatant = (envelope: Record<string, unknown>): boolean =>
  Array.isArray(envelope.combatants) &&
  envelope.combatants.some(
    (combatant) =>
      combatant &&
      typeof combatant === 'object' &&
      typeof (combatant as { name?: unknown }).name === 'string' &&
      Boolean((combatant as { name: string }).name.trim()),
  );

const hasTargetedMapAction = (envelope: Record<string, unknown>): boolean =>
  Array.isArray(envelope.map_actions) &&
  envelope.map_actions.some(
    (action) =>
      action &&
      typeof action === 'object' &&
      Boolean(mapActionTarget(action as Parameters<typeof mapActionTarget>[0])),
  );

/**
 * Initiative is meaningful only when the response identifies who the roll belongs to. A model
 * asking for initiative during a peaceful action ("Cast Light") must not manufacture an entry
 * handoff. Other roll requests remain byte-for-byte represented in the accepted envelope.
 */
export function stripUntargetedInitiativeRollRequests(
  result: LLMResponse,
  declaredAttack?: DeclaredAttack | null,
): LLMResponse {
  if (result.error) return result;
  const envelope = parseEnvelope(result.text);
  if (!envelope || !Array.isArray(envelope.roll_requests)) return result;

  const initiativeRequests = envelope.roll_requests.filter(
    (request) =>
      request &&
      typeof request === 'object' &&
      (request as { type?: unknown }).type === 'initiative',
  );
  if (!initiativeRequests.length) return result;

  if (hasAuthoredCombatant(envelope) || hasTargetedMapAction(envelope) || declaredAttack) {
    return result;
  }

  const remainingRolls = envelope.roll_requests.filter(
    (request) =>
      !(
        request &&
        typeof request === 'object' &&
        (request as { type?: unknown }).type === 'initiative'
      ),
  );
  logger.warn({
    msg: 'initiative_without_target',
    event: 'initiative_without_target',
    removed: initiativeRequests.length,
  });
  return {
    ...result,
    text: JSON.stringify({ ...envelope, roll_requests: remainingRolls }),
  };
}

const declaredCombatOutcomePattern =
  /\b(?:hits?|strikes?|punch(?:es|ed)?|slashes?|stabs?|shoots?|fires?|deals?|damage|wounds?|bleeds?|falls?|collapses?|dies?|slain)\b/i;

const normalizeCombatantName = (value: string): string =>
  value
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim();

const isDeclaredCombatant = (
  combatant: { name: string; monsterId?: string },
  declaredAttack: DeclaredAttack,
): boolean => {
  if (declaredAttack.monsterId && combatant.monsterId === declaredAttack.monsterId) return true;

  const combatantName = normalizeCombatantName(combatant.name);
  const declaredName = normalizeCombatantName(declaredAttack.actorName);
  return (
    combatantName === declaredName ||
    combatantName.endsWith(` ${declaredName}`) ||
    declaredName.endsWith(` ${combatantName}`)
  );
};

/**
 * #2383: the caller took the target from the player's words alone. The DM's reply can name the
 * creature that the player meant.
 */
const settledAttack = (params: {
  result: LLMResponse;
  declaredAttack?: DeclaredAttack | null;
  playerInput?: string | null;
}): DeclaredAttack | null => {
  const { declaredAttack, playerInput } = params;
  if (!declaredAttack || !playerInput) return declaredAttack ?? null;
  const authored = parseEnvelope(params.result.text)?.combatants;
  const combatants = (Array.isArray(authored) ? authored : []).flatMap((combatant) => {
    const { name, monster_id: monsterId } = (combatant ?? {}) as Record<string, unknown>;
    if (typeof name !== 'string' || !name.trim()) return [];
    return [{ name: name.trim(), ...(typeof monsterId === 'string' ? { monsterId } : {}) }];
  });
  const settled = settleDeclaredAttack(declaredAttack, playerInput, combatants);
  if (settled !== declaredAttack) {
    logger.info({
      msg: 'COMBAT_INTENT_TARGET_SETTLED',
      from: declaredAttack.actorName,
      to: settled?.actorName ?? null,
    });
  }
  return settled;
};

/** The DM's reply with every field that could open or resolve a fight removed. */
const withoutCombatEntryFields = (envelope: Record<string, unknown>): Record<string, unknown> => {
  const rest = { ...envelope };
  delete rest.combatants;
  return {
    ...rest,
    combat_transition: 'none',
    map_actions: [],
    combat_actions: [],
    roll_requests: (Array.isArray(envelope.roll_requests) ? envelope.roll_requests : []).filter(
      (request) =>
        !(request && typeof request === 'object') ||
        !['attack', 'initiative'].includes((request as { type?: string }).type ?? ''),
    ),
  };
};

/**
 * Drop every reference to a combatant the roster does not know. Map and combat actions name
 * entities by id or slug, so a reference is invented when it equals the name, id or monster id of
 * a combatant the roster rejected. References to anything else stay: a map entity's id need not
 * match its roster slug. `entered` is every combatant the gate read for this turn, before the
 * roster filter: when the DM omits `combatants` they come from the action targets, and the actions
 * that name an invented one must go with it.
 */
const withoutInventedCreatures = (
  envelope: Record<string, unknown>,
  roster: readonly CombatIntentActor[],
  entered: readonly { name: string; monsterId?: string }[],
): Record<string, unknown> => {
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const field = (item: unknown, key: string): unknown =>
    item && typeof item === 'object' ? (item as Record<string, unknown>)[key] : undefined;
  const text = (value: unknown): string => (typeof value === 'string' ? value : '');

  const isOnRoster = (combatant: unknown): boolean =>
    roster.some((actor) =>
      isDeclaredCombatant(
        {
          name: text(field(combatant, 'name')),
          ...(text(field(combatant, 'monster_id'))
            ? { monsterId: text(field(combatant, 'monster_id')) }
            : {}),
        },
        {
          verb: 'cast',
          actorName: actor.name,
          ...(actor.monsterId ? { monsterId: actor.monsterId } : {}),
        },
      ),
    );
  const invented = new Set<string>();
  for (const combatant of list(envelope.combatants)) {
    if (isOnRoster(combatant)) continue;
    for (const key of ['name', 'monster_id']) {
      const reference = normalizeCombatantName(text(field(combatant, key)));
      if (reference) invented.add(reference);
    }
  }
  for (const combatant of entered) {
    if (isOnRoster({ name: combatant.name, monster_id: combatant.monsterId })) continue;
    for (const reference of [combatant.name, combatant.monsterId ?? '']) {
      const normalized = normalizeCombatantName(reference);
      if (normalized) invented.add(normalized);
    }
  }
  const isInvented = (reference: unknown): boolean =>
    invented.has(normalizeCombatantName(text(reference)));

  const mapReferences = (action: unknown): unknown[] => [
    mapActionTarget(action as Parameters<typeof mapActionTarget>[0]),
    field(field(action, 'changes'), 'id'),
    field(field(action, 'changes'), 'slug'),
    field(field(action, 'changes'), 'name'),
  ];

  return {
    ...envelope,
    ...(Array.isArray(envelope.combatants)
      ? { combatants: envelope.combatants.filter(isOnRoster) }
      : {}),
    ...(Array.isArray(envelope.map_actions)
      ? {
          map_actions: envelope.map_actions.filter(
            (action) => !mapReferences(action).some(isInvented),
          ),
        }
      : {}),
    ...(Array.isArray(envelope.combat_actions)
      ? {
          combat_actions: envelope.combat_actions.filter(
            (action) =>
              !isInvented(field(action, 'actor_id')) &&
              !list(field(action, 'target_ids')).some(isInvented),
          ),
        }
      : {}),
  };
};

/**
 * Run the gate for this turn and return the response the client should receive.
 *
 * A turn that does not trigger entry, cannot be parsed, or arrives without a session is
 * returned untouched — the gate is additive and can never withhold narration.
 */
export async function applyCombatEntryGate(params: {
  result: LLMResponse;
  userId: string;
  combatEntry?: CombatEntryContext | null;
  declaredAttack?: DeclaredAttack | null;
  /**
   * The player's words this turn. A line aimed at the hero's own body ("I plunge my dagger into
   * my own heart") never opens a fight, whatever the DM's reply asked for (#1873).
   */
  playerInput?: string | null;
  /**
   * Set when the player's words were a spell cast with no creature named (the sheet's Cast
   * button): the roster the turn was checked against. The player chose nobody, so a combatant
   * the DM made up from its own description ("shadows that do not cast light") is not a target.
   */
  untargetedSpellRoster?: readonly CombatIntentActor[] | null;
  /**
   * The session's already-seated encounter, when the caller can read it. A live fight must not
   * be handed back as a new entry (#2623).
   */
  liveEncounter?: (sessionId: string, userId: string) => Promise<unknown>;
  /** The session's authored creatures, read only to name a hostile the DM left unnamed. */
  campaignMonsterIndex?: (sessionId: string, userId: string) => Promise<CampaignMonsterIndex>;
  /**
   * Encounter sizing context (#2514): campaign difficulty + monster index.
   * When supplied (or loaded by default in production), a pending entry's
   * combatants are expanded to the difficulty-sized total before the
   * handoff reaches the client, so the popup, the tracker and the DM's
   * next narration all agree on how many creatures are present.
   */
  encounterContext?: (sessionId: string, userId: string) => Promise<EncounterContext>;
  deps?: CombatEntryGateDeps;
  /**
   * #1755: the fight-board recipe of the session campaign's current story map place, or null
   * when there is none. Loaded by default in production; tests pass a stub.
   */
  placeFightRecipe?: (sessionId: string, userId: string) => Promise<PlaceFightRecipe | null>;
  /**
   * #913: the generate route remembers a proposal and drops a second one for
   * the same actors. Pipeline tests omit this, so detection stays pure.
   */
  holdPending?: (pending: CombatEntryPending) => Promise<'keep' | 'drop'>;
  /** #1595: a declined offer was suppressed; the route tells the player how to start it. */
  onDeclinedSuppressed?: (combatantNames: string[], actorKey: string) => void;
  /** #2139: who the ledger holds as dead. Loaded by default in production; tests pass a stub. */
  deadActorCheck?: (
    sessionId: string,
    userId: string,
  ) => Promise<(name: string, words?: string) => boolean>;
}): Promise<LLMResponse> {
  const { combatEntry, untargetedSpellRoster } = params;
  const declaredAttack = settledAttack(params);
  const sanitizedResult = stripUntargetedInitiativeRollRequests(params.result, declaredAttack);
  if (sanitizedResult.error || !combatEntry?.sessionId || !combatEntry.player) {
    return sanitizedResult;
  }

  // A declared attack is allowed to force the handoff even when the model answered with pure
  // prose or omitted every structured combat field. The original narration remains in `text`;
  // only the server-owned envelope is added around it.
  let envelope =
    parseEnvelope(sanitizedResult.text) ?? (declaredAttack ? { text: sanitizedResult.text } : null);
  if (!envelope) {
    logger.info({ msg: 'COMBAT_ENTRY_NO_OFFER', reason: 'unparsed_reply' });
    return sanitizedResult;
  }

  // Detection is pure. Keep the optional dependency seam for tests that need to assert scene
  // sanitization, but never import or call the database-backed seating dependencies here.
  let pending = detectCombatEntry({
    sessionId: combatEntry.sessionId,
    playerName: combatEntry.player.name,
    response: envelope as unknown as CombatEntryResponse,
    declaredAttack,
    sanitizeSceneSpec: params.deps?.sanitizeSceneSpec ?? defaultSanitizeSceneSpec,
  });

  // #1873: the DM answered a self-stab with an attack roll, and the gate named the scene's hostile
  // as the foe. The player attacked no creature, so there is no fight to offer. Keyed on the
  // player's words only: a hostile's own attack in the same reply is dropped too, and the next
  // turn's hostile act offers the fight again.
  if (pending && !declaredAttack && params.playerInput && isSelfHarmAct(params.playerInput)) {
    logger.info({
      msg: 'COMBAT_ENTRY_SELF_TARGETED_DROPPED',
      sessionId: combatEntry.sessionId,
      trigger: pending.trigger,
      detail: pending.detail,
    });
    return { ...sanitizedResult, text: JSON.stringify(withoutCombatEntryFields(envelope)) };
  }

  if (declaredAttack) {
    if (!pending) {
      const declaredDetection = detectCombatEntry({
        sessionId: combatEntry.sessionId,
        playerName: combatEntry.player.name,
        response: { ...envelope, combat_transition: 'start' } as unknown as CombatEntryResponse,
        declaredAttack,
        sanitizeSceneSpec: params.deps?.sanitizeSceneSpec ?? defaultSanitizeSceneSpec,
      });
      const sceneSpec =
        declaredDetection?.sceneSpec ??
        synthesizeSceneSpec(
          combatEntry.sessionId,
          typeof envelope.text === 'string' ? envelope.text : undefined,
        );
      pending = {
        trigger: 'player_intent',
        detail: `player declared an attack on ${declaredAttack.actorName}`,
        combatants: [
          {
            name: declaredAttack.actorName,
            ...(declaredAttack.monsterId ? { monsterId: declaredAttack.monsterId } : {}),
            count: 1,
          },
        ],
        sceneSpec,
        sceneSpecSynthesized: declaredDetection?.sceneSpecSynthesized ?? true,
        ...(declaredDetection?.seatingHint ? { seatingHint: declaredDetection.seatingHint } : {}),
      };
    } else {
      // The declared target is the named creature. The gate's "Hostile Creature" stand-in beside
      // it would show in the popup and be seated as a second creature (#2532).
      const named = pending.combatants.filter((combatant) => !isUnresolvedNpcName(combatant.name));
      pending = {
        ...pending,
        combatants: named.some((combatant) => isDeclaredCombatant(combatant, declaredAttack))
          ? named
          : [
              ...named,
              {
                name: declaredAttack.actorName,
                ...(declaredAttack.monsterId ? { monsterId: declaredAttack.monsterId } : {}),
                count: 1,
              },
            ],
      };
    }

    pending = { ...pending, declaredAttack };

    const narration = typeof envelope.text === 'string' ? envelope.text : sanitizedResult.text;
    if (declaredCombatOutcomePattern.test(narration)) {
      logger.warn({
        msg: 'COMBAT_INTENT_DIRECTIVE_CONTRACT_VIOLATION',
        event: 'contract_violation',
        sessionId: combatEntry.sessionId,
        actorName: declaredAttack.actorName,
        verb: declaredAttack.verb,
      });
    }
  }

  if (pending && !declaredAttack && untargetedSpellRoster) {
    let spellRoster = untargetedSpellRoster;
    const isKnown = (combatant: CombatEntryPending['combatants'][number]): boolean =>
      spellRoster.some((actor) =>
        isDeclaredCombatant(combatant, {
          verb: 'cast',
          actorName: actor.name,
          ...(actor.monsterId ? { monsterId: actor.monsterId } : {}),
        }),
      );
    // #2373: the roster leaves a kind out after its first death. A second goblin is not invented.
    if (!pending.combatants.every(isKnown)) {
      spellRoster = [
        ...spellRoster,
        ...(await loadDefaultFallenKinds(combatEntry.sessionId, params.userId)),
      ];
    }
    const known = pending.combatants.filter(isKnown);
    if (known.length === 0) {
      logger.info({
        msg: 'COMBAT_ENTRY_INVENTED_TARGET_DROPPED',
        sessionId: combatEntry.sessionId,
        trigger: pending.trigger,
        combatants: pending.combatants.map((combatant) => combatant.name),
      });
      return { ...sanitizedResult, text: JSON.stringify(withoutCombatEntryFields(envelope)) };
    }
    // A target id that is the player's own is a hostile the gate derived by mistake, not an
    // invented creature: the player's actions must stay.
    const playerId = normalizeCombatantName(combatEntry.player.characterId ?? '');
    envelope = withoutInventedCreatures(
      envelope,
      spellRoster,
      pending.combatants.filter(
        (combatant) => !playerId || normalizeCombatantName(combatant.name) !== playerId,
      ),
    );
    pending = { ...pending, combatants: known };
  }

  // A fight the DM asked for without naming anyone (#2532): name it from the campaign's creatures
  // or this turn's prose. With no name anywhere there is no encounter and no popup; the DM's
  // narration stands and the creature is introduced by it.
  if (pending && !declaredAttack) {
    const text = typeof envelope.text === 'string' ? envelope.text : '';
    const named = await nameUnresolvedCombatants({
      combatants: pending.combatants,
      prose: [...new Set([text, pending.sceneSpec.sceneDescription ?? ''])]
        .filter(Boolean)
        .join('\n'),
      playerName: combatEntry.player.name,
      loadIndex: () =>
        (params.campaignMonsterIndex ?? loadSessionCampaignMonsterIndex)(
          combatEntry.sessionId,
          params.userId,
        ),
    });
    if (named.length === 0) {
      logger.info({
        msg: 'COMBAT_ENTRY_UNNAMED_HOSTILE_DEFERRED',
        event: 'engine_notice',
        sessionId: combatEntry.sessionId,
        trigger: pending.trigger,
        detail: pending.detail,
        combatants: pending.combatants.map((combatant) => combatant.name),
      });
      return { ...sanitizedResult, text: JSON.stringify(withoutCombatEntryFields(envelope)) };
    }
    pending = { ...pending, combatants: named };
  }

  // #2139: a person the ledger holds as dead is not a foe, whoever named them. The declared-attack
  // roster applies the same test. A failed read keeps the combatants as they were. #2373: another
  // creature of a dead one's kind is a foe; the words of this turn help to tell the two apart.
  let isDead: (name: string) => boolean = () => false;
  let deadDropped = 0;
  const dropDead = (entry: CombatEntryPending): CombatEntryPending => {
    const combatants = entry.combatants.filter((combatant) => !isDead(combatant.name));
    deadDropped += entry.combatants.length - combatants.length;
    return { ...entry, combatants };
  };
  if (pending) {
    try {
      const check = await (params.deadActorCheck ?? loadDefaultDeadActorCheck)(
        combatEntry.sessionId,
        params.userId,
      );
      const said = [envelope.text, params.playerInput].filter((text) => typeof text === 'string');
      isDead = (name) => check(name, said.join('\n'));
    } catch (error) {
      logger.warn({
        msg: 'COMBAT_ENTRY_DEAD_LEDGER_UNAVAILABLE',
        sessionId: combatEntry.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    pending = dropDead(pending);
    if (pending.combatants.length === 0) {
      logger.info({ msg: 'COMBAT_ENTRY_NO_OFFER', reason: 'ledger_dead' });
      return { ...sanitizedResult, text: JSON.stringify(withoutCombatEntryFields(envelope)) };
    }
  }

  // #1755: a fight at a known story map place uses that place's board, so the same place gives
  // the same board on every visit. The place's environment, size and seed replace the DM's (or
  // the synthesized) ones and the merged spec goes through the same sanitizer; a recipe the
  // sanitizer rejects, a failed read, or no current place leaves the scene as it was.
  if (pending) {
    const sanitize = params.deps?.sanitizeSceneSpec ?? defaultSanitizeSceneSpec;
    let recipe: PlaceFightRecipe | null = null;
    try {
      recipe = await (params.placeFightRecipe ?? loadDefaultPlaceFightRecipe)(
        combatEntry.sessionId,
        params.userId,
      );
    } catch (error) {
      logger.warn({
        msg: 'COMBAT_ENTRY_PLACE_BOARD_UNAVAILABLE',
        sessionId: combatEntry.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (recipe) {
      const placed = sanitize(
        {
          ...pending.sceneSpec,
          environment: recipe.environment,
          size: recipe.size,
          seed: recipe.seed,
        },
        combatEntry.sessionId,
      );
      if (placed.ok) {
        pending = { ...pending, sceneSpec: placed.sceneSpec };
        logger.info({
          msg: 'COMBAT_ENTRY_PLACE_BOARD',
          sessionId: combatEntry.sessionId,
          place: recipe.placeKey,
          environment: placed.sceneSpec.environment,
          size: placed.sceneSpec.size,
        });
      } else {
        logger.warn({
          msg: 'COMBAT_ENTRY_PLACE_BOARD_REJECTED',
          sessionId: combatEntry.sessionId,
          place: recipe.placeKey,
          detail: placed.detail,
        });
      }
    }
  }

  // #2514: size the encounter before the handoff leaves the server. The
  // engine decides the count (campaign difficulty + bible encounter note);
  // the DM's prose in this turn already introduced the named creature, and
  // every later turn reads the sized roster, so prose and tracker agree
  // from the popup onward. A sizing failure seats what was handed, as before.
  if (pending) {
    try {
      const context = params.encounterContext
        ? await params.encounterContext(combatEntry.sessionId, params.userId)
        : params.campaignMonsterIndex
          ? null
          : await loadSessionEncounterContext(combatEntry.sessionId, params.userId);
      if (context) {
        const combatants = expandDerivedCombatants(pending.combatants, { ...context, isDead });
        pending = dropDead({ ...pending, combatants });
      }
    } catch (sizingError) {
      logger.warn({
        msg: 'COMBAT_ENTRY_ENCOUNTER_SIZING_UNAVAILABLE',
        sessionId: combatEntry.sessionId,
        error: sizingError,
      });
    }
  }

  if (deadDropped > 0) {
    logger.info({
      msg: 'COMBAT_ENTRY_COMBATANT_DROPPED',
      reason: 'ledger_dead',
      dropped: deadDropped,
    });
  }

  if (!pending) {
    // #1595: the silent exit. Logged only when the player declared an attack or the DM wrote
    // combat actions, the two cases where "no pending" is a surprise rather than a plain narrative turn.
    const hasCombatActions =
      Array.isArray((envelope as { combat_actions?: unknown } | null)?.combat_actions) &&
      ((envelope as { combat_actions: unknown[] }).combat_actions?.length ?? 0) > 0;
    if (declaredAttack || hasCombatActions) {
      logger.info({
        msg: 'COMBAT_ENTRY_NO_PENDING',
        sessionId: combatEntry.sessionId,
        hadDeclaredAttack: !!declaredAttack,
        hasCombatActions,
      });
    }
    // #1595: no trigger. The reason code is what makes a prose-only turn countable. No ids.
    const rolls = (envelope as { roll_requests?: unknown }).roll_requests;
    logger.info({
      msg: 'COMBAT_ENTRY_NO_OFFER',
      reason:
        Array.isArray(rolls) && rolls.length > 0 ? 'non_combat_roll_only' : 'no_combat_signal',
    });
    return sanitizedResult;
  }

  // A fight that is already seated is not a new entry. The menu, a reload, or a turn whose
  // client refresh lagged must not be handed the confirmation popup again (#2623).
  if (params.liveEncounter) {
    try {
      const active = await params.liveEncounter(combatEntry.sessionId, params.userId);
      if (active) {
        logger.info({
          msg: 'COMBAT_ENTRY_SKIPPED_LIVE_ENCOUNTER',
          sessionId: combatEntry.sessionId,
        });
        const rest = { ...envelope } as Record<string, unknown>;
        delete rest.combat_entry_pending;
        return {
          ...sanitizedResult,
          text: JSON.stringify({ ...rest, combat_transition: 'none' }),
        };
      }
    } catch (error) {
      logger.warn({
        msg: 'COMBAT_ENTRY_LIVE_ENCOUNTER_UNREADABLE',
        sessionId: combatEntry.sessionId,
        error,
      });
    }
  }

  // #1328: a declined offer is not re-offered for the same actors until
  // the DM narrates a new hostile act by that hostile or the player
  // attacks it. Checked before holdPending so a suppressed offer is never
  // stored or broadcast. A bare `combat_transition: 'start'` does not lift:
  // the queue's lift is a hostile act or the player's attack, not a
  // re-declaration. The first offer is never suppressed: no decline exists
  // for it yet, and a different hostile has a different actor key.
  if (pending) {
    const declinedKeys = await readDeclinedCombatEntryActorKeys(combatEntry.sessionId);
    const actorKey = actorKeyOf(pending);
    if (actorKey && declinedKeys.includes(actorKey)) {
      const lifted =
        isPlayerAttackOnDeclinedActor(declaredAttack, actorKey) ||
        dmResponseTargetsDeclinedActor(
          envelope as unknown as CombatEntryResponse,
          actorKey,
          combatEntry.player.name,
        );
      if (lifted) {
        await liftCombatEntryDecline(combatEntry.sessionId, actorKey);
      } else {
        logger.info({
          msg: 'COMBAT_ENTRY_DECLINED_SUPPRESSED',
          sessionId: combatEntry.sessionId,
          trigger: pending.trigger,
          detail: pending.detail,
          actorKey,
        });
        params.onDeclinedSuppressed?.(
          pending.combatants.map((combatant) => combatant.name),
          actorKey,
        );
        const rest = { ...envelope } as Record<string, unknown>;
        delete rest.combat_entry_pending;
        return {
          ...sanitizedResult,
          text: JSON.stringify({ ...rest, combat_transition: 'none' }),
        };
      }
    }
  }

  // #2261: the reply can introduce the named foe for the first time. Re-read the
  // player's words against the surviving combatants before saving the handoff.
  // A new face cannot resolve an earlier pronoun.
  if (!pending.declaredAttack && params.playerInput) {
    const opening = detectDeclaredAttack(params.playerInput, pending.combatants, {
      antecedent: null,
    });
    if (opening && saysFullName(params.playerInput, opening.actorName)) {
      pending = { ...pending, declaredAttack: opening };
    }
  }

  // Drop before the detected log. A duplicate must not look like a new proposal.
  if (params.holdPending) {
    const decision = await params.holdPending(pending);
    if (decision === 'drop') {
      logger.info({
        msg: 'COMBAT_ENTRY_DUPLICATE_DROPPED',
        sessionId: combatEntry.sessionId,
        trigger: pending.trigger,
      });
      const rest = { ...envelope } as Record<string, unknown>;
      delete rest.combat_entry_pending;
      return {
        ...sanitizedResult,
        text: JSON.stringify({ ...rest, combat_transition: 'none' }),
      };
    }
  }

  logger.info({
    msg: 'COMBAT_ENTRY_DETECTED_PENDING_PLAYER_ENTRY',
    sessionId: combatEntry.sessionId,
    trigger: pending.trigger,
    detail: pending.detail,
    sceneSpecSynthesized: pending.sceneSpecSynthesized,
    participants: pending.combatants.reduce((total, combatant) => total + combatant.count, 1),
  });

  const rewritten = {
    ...envelope,
    // A pending entry is not a combat transition. This prevents old clients from treating the
    // model's `combat_transition: "start"` as proof that an encounter exists.
    combat_transition: 'none',
    combat_entry_pending: pending,
  };
  return { ...sanitizedResult, text: JSON.stringify(rewritten) };
}

/** Production loader for the place recipe; imported lazily so the gate stays DB-free to load. */
async function loadDefaultPlaceFightRecipe(
  sessionId: string,
  userId: string,
): Promise<PlaceFightRecipe | null> {
  const { loadPlaceFightRecipe } = await import('./story-map/story-map-service.js');
  return loadPlaceFightRecipe(sessionId, userId);
}

/** Production loader for the dead check; imported lazily so the gate stays DB-free to load. */
async function loadDefaultDeadActorCheck(
  sessionId: string,
  userId: string,
): Promise<(name: string, words?: string) => boolean> {
  const { loadDeadActorCheck } = await import('./combat/combat-intent-roster.js');
  return loadDeadActorCheck(sessionId, userId);
}

/** Production loader for the kinds of which one has died. A failed read adds no creature. */
async function loadDefaultFallenKinds(
  sessionId: string,
  userId: string,
): Promise<readonly CombatIntentActor[]> {
  try {
    const { loadFallenKinds } = await import('./combat/combat-intent-roster.js');
    return await loadFallenKinds(sessionId, userId);
  } catch (error) {
    logger.warn({
      msg: 'COMBAT_ENTRY_FALLEN_KINDS_UNAVAILABLE',
      sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}
