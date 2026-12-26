/**
 * The combat-intent contract, and the sentence the route says when a body fails it.
 *
 * Kept beside the route rather than inside it because the rejection report is derived from
 * these schemas — it reads their own `required` lists and `type` literals — and that only
 * stays true if the two live together.
 */
import { getSchemaValidator, t } from 'elysia';

import { PLAYER_INPUT_MAX_CHARS } from '../../../../../shared/player-input-cap';

const participantId = t.String({ minLength: 1, maxLength: 255 });
const actionId = t.Optional(t.String({ minLength: 1, maxLength: 255 }));
const expectedVersion = t.Number({ minimum: 0 });

// Intents that mutate the encounter carry an optimistic-concurrency token; `move` and
// `end_turn` and `death_save` do not, in either dialect.
const unversionedIntentVariants = [
  t.Object({
    type: t.Literal('move'),
    actorId: participantId,
    actionId,
    x: t.Number(),
    y: t.Number(),
  }),
  t.Object({ type: t.Literal('end_turn'), actorId: participantId, actionId }),
  // The player's death saving throw. Bounded to a real d20 face, like the attack dice; absent
  // means the roll prompt ran out and the engine rolls it.
  t.Object({
    type: t.Literal('death_save'),
    actorId: participantId,
    actionId,
    d20: t.Optional(t.Number({ minimum: 1, maximum: 20 })),
  }),
];

const dieFace = t.Number({ minimum: 1, maximum: 20 });
/**
 * Both dice the popup rolled for advantage/disadvantage, `[kept, dropped]`. Each face is
 * bounded like `d20`: a body carrying a 40 is a malformed payload, not a lucky roll.
 */
const d20Pair = t.Optional(t.Tuple([dieFace, dieFace]));

const attackFields = {
  type: t.Literal('attack'),
  reckless: t.Optional(t.Boolean()),
  actorId: participantId,
  actionId,
  targetId: participantId,
  weaponId: t.Optional(t.String({ minLength: 1, maxLength: 255 })),
  advantage: t.Optional(t.Boolean()),
  disadvantage: t.Optional(t.Boolean()),
  // The player's own attack die. Bounded to a real d20 face here as well as in the service:
  // a body carrying `d20: 40` is a malformed payload, not a lucky roll.
  d20: t.Optional(dieFace),
  // The popup's dropped die, so the log can name both dice (#263 CB-028). Absent for a
  // hand-entered die, which has no dropped face, and for engine rolls.
  d20Rolls: d20Pair,
  // #1362: Divine Smite's slot level, spent only if the attack hits. Bounded to the spell slot
  // levels a character can hold.
  divineSmiteSlotLevel: t.Optional(t.Number({ minimum: 1, maximum: 9 })),
  offerSmite: t.Optional(t.Literal(true)),
  smiteChoiceId: t.Optional(t.String({ minLength: 1, maxLength: 128 })),
  // #1639: the off-hand attack, a bonus action. The engine refuses it unless the Attack action came first.
  offHand: t.Optional(t.Boolean()),
};

const spellFields = {
  type: t.Literal('spell'),
  actorId: participantId,
  actionId,
  targetIds: t.Array(participantId, { minItems: 1, maxItems: 100 }),
  spellId: t.Optional(t.String({ minLength: 1, maxLength: 255 })),
  spellName: t.String({ minLength: 1, maxLength: 255 }),
  slotLevel: t.Optional(t.Union([t.Number({ minimum: 1, maximum: 9 }), t.Null()])),
  // Like weapon attacks, spell-attack popups may supply the player's kept natural d20. Save
  // spells ignore this field; the resolver still owns save rolls, DCs, damage, and HP writes.
  d20: t.Optional(dieFace),
  // The popup's dropped die, so the log can name both dice (#263 CB-028).
  d20Rolls: d20Pair,
  // #1233: a known Metamagic option applied to this cast. The engine checks the stored list and
  // spends the sorcery points; the body only names the option.
  metamagic: t.Optional(t.String({ minLength: 1, maxLength: 20 })),
  // #2271: what the caster chose for the spell, the word of Command. The engine checks it.
  spellOption: t.Optional(t.String({ minLength: 1, maxLength: 20 })),
};

const defensiveFields = {
  type: t.Union([
    t.Literal('dash'),
    t.Literal('dodge'),
    t.Literal('disengage'),
    // #2580: the player's own exits. Carried on the same machinery as the DM's `combat_exits`,
    // so a fight the player abandons reaches the same conclusion the guard already accepts.
    t.Literal('flee'),
    t.Literal('yield'),
  ]),
  actorId: participantId,
  actionId,
};

/**
 * Player dialect: `expectedVersion` is REQUIRED. Optimistic concurrency exists to arbitrate
 * racing player clients — two browsers on the same encounter — and a player intent that does
 * not say which version it read is a lost-update waiting to happen.
 */
/**
 * The mid-combat ability check (#2420).
 *
 * A check costs the action like an attack, so it carries `expectedVersion` in the player
 * dialect for the same reason the attack variant does. `d20` is the player's kept die when the
 * roll dialog rolled it, bounded to a real d20 face exactly as the attack die is — a body
 * carrying `d20: 40` is a malformed payload, not a lucky roll. Absent means the engine rolls it.
 *
 * `shoveOutcome` is the SRD's "either knock the target prone or push it 5 feet" choice the player
 * makes in the confirm; absent means prone, the default the rules name first.
 */
const checkFields = {
  type: t.Literal('check'),
  actorId: participantId,
  actionId,
  /** Absent for a hide, which is measured against everyone in the room. */
  targetId: t.Optional(participantId),
  /** Which check the player declared. */
  checkKind: t.Union([
    t.Literal('shove'),
    t.Literal('grapple'),
    t.Literal('escape'),
    t.Literal('hide'),
    t.Literal('parley'),
    t.Literal('search'),
  ]),
  /** Which Charisma skill a parley used; ignored by the other three kinds. */
  parleySkill: t.Optional(t.Union([t.Literal('persuade'), t.Literal('intimidate')])),
  shoveOutcome: t.Optional(t.Union([t.Literal('prone'), t.Literal('push')])),
  d20: t.Optional(t.Number({ minimum: 1, maximum: 20 })),
};

/**
 * The Fighter's short-rest features (#975): Second Wind (a bonus action) and Action
 * Surge (one additional action this turn). Both spend a tracked use on the sheet, so
 * they are versioned like the other mutating intents.
 */
const fighterFeatureFields = {
  type: t.Union([
    t.Literal('second_wind'),
    t.Literal('action_surge'),
    t.Literal('divine_sense'),
    /** #1638: Rage, a Barbarian's bonus action. */
    t.Literal('rage'),
  ]),
  actorId: participantId,
  actionId,
};

/**
 * Flexible Casting (#1233), a bonus action. `direction` is `convert` (a spell slot of
 * `slotLevel` becomes that many sorcery points) or `create` (sorcery points for `slotLevel`
 * become a spell slot of that level). The engine owns the point cost and the 2014 table; the
 * body only names the choice. Versioned like the other mutating feature intents.
 */
const flexibleCastingFields = {
  type: t.Literal('flexible_casting'),
  actorId: participantId,
  actionId,
  direction: t.Union([t.Literal('convert'), t.Literal('create')]),
  slotLevel: t.Integer({ minimum: 1, maximum: 9 }),
};

/**
 * #1635: Cunning Action, a Rogue's bonus action (level 2+). `mode` names the Dash, Disengage or
 * Hide the bonus action pays for. Versioned like the other mutating intents.
 */
const cunningActionFields = {
  type: t.Literal('cunning_action'),
  actorId: participantId,
  actionId,
  mode: t.Union([t.Literal('dash'), t.Literal('disengage'), t.Literal('hide')]),
};

/**
 * Drinking a healing consumable (#1147): the item spent, like the feature fields above
 * versioned because it mutates the sheet (quantity) and the board (HP).
 */
const useObjectFields = {
  type: t.Literal('use_object'),
  actorId: participantId,
  actionId,
  objectName: t.Optional(t.String({ minLength: 1, maxLength: 255 })),
};

const itemFields = {
  type: t.Literal('use_item'),
  actorId: participantId,
  actionId,
  itemId: t.String({ minLength: 1, maxLength: 255 }),
};

/**
 * #1554: Lay on Hands, an Action. `targetId` is the actor or an adjacent player-side ally; `amount`
 * is HP from the pool (the engine caps and refuses it), and `cure` spends 5 points on a disease or
 * poison instead. Versioned, because it mutates the pool and the target's HP.
 */
const layOnHandsFields = {
  type: t.Literal('lay_on_hands'),
  actorId: participantId,
  actionId,
  targetId: participantId,
  amount: t.Optional(t.Integer({ minimum: 1, maximum: 999 })),
  cure: t.Optional(t.Union([t.Literal('disease'), t.Literal('poison')])),
};

const playerCombatIntentSchema = t.Union([
  ...unversionedIntentVariants,
  t.Object({ ...attackFields, expectedVersion }),
  t.Object({ ...spellFields, expectedVersion }),
  t.Object({ ...checkFields, expectedVersion }),
  t.Object({ ...defensiveFields, expectedVersion }),
  t.Object({ ...fighterFeatureFields, expectedVersion }),
  t.Object({ ...itemFields, expectedVersion }),
  t.Object({ ...useObjectFields, expectedVersion }),
  t.Object({ ...flexibleCastingFields, expectedVersion }),
  t.Object({ ...cunningActionFields, expectedVersion }),
  t.Object({ ...layOnHandsFields, expectedVersion }),
]);

/**
 * DM dialect: the same variants, with `expectedVersion` demoted to optional. A DM-sourced
 * intent has no racing peer — the server dispatch IS the authoritative sequencer — so when the
 * field is absent the handler reads the encounter's current version instead of rejecting.
 *
 * Deliberately a separate variant rather than making the field optional on one shared schema:
 * a player client that forgets its version must still be told so.
 */
const dmCombatIntentSchema = t.Union([
  ...unversionedIntentVariants,
  t.Object({ ...attackFields, expectedVersion: t.Optional(expectedVersion) }),
  t.Object({ ...spellFields, expectedVersion: t.Optional(expectedVersion) }),
  t.Object({ ...checkFields, expectedVersion: t.Optional(expectedVersion) }),
  t.Object({ ...defensiveFields, expectedVersion: t.Optional(expectedVersion) }),
  t.Object({ ...fighterFeatureFields, expectedVersion: t.Optional(expectedVersion) }),
  t.Object({ ...itemFields, expectedVersion: t.Optional(expectedVersion) }),
  t.Object({ ...useObjectFields, expectedVersion: t.Optional(expectedVersion) }),
  t.Object({ ...flexibleCastingFields, expectedVersion: t.Optional(expectedVersion) }),
  t.Object({ ...cunningActionFields, expectedVersion: t.Optional(expectedVersion) }),
  t.Object({ ...layOnHandsFields, expectedVersion: t.Optional(expectedVersion) }),
]);

/**
 * Where the action came from (#2305). `source` names the dialect the body speaks and is `dm` for
 * every client-submitted intent, the player's own casts included, so it cannot answer "who
 * initiated this". `origin` can: the first four are this turn's player input; `dm` and `repair`
 * are producers that must never act for the player.
 */
export const COMBAT_ACTION_ORIGINS = [
  'typed',
  'sheet_cast',
  'action_bar',
  'dice_roll',
  'dm',
  'repair',
] as const;
export type CombatActionOrigin = (typeof COMBAT_ACTION_ORIGINS)[number];
const originField = t.Optional(t.Union(COMBAT_ACTION_ORIGINS.map((origin) => t.Literal(origin))));

/**
 * The player's own words for this turn (#749). Optional and additive: an inline action bar carries
 * none, and an older client that predates the field is unaffected. The server reads it to let a
 * DM-declared player exit stand only when the player's text asked for one. The cap is the shared
 * player-turn cap, so a long move is not cut here.
 */
const playerInputField = t.Optional(t.String({ maxLength: PLAYER_INPUT_MAX_CHARS }));

/** The contract. Which dialect applies is decided by `source`, and by nothing else. */
const combatIntentRequestSchema = t.Union([
  t.Object({
    source: t.Literal('dm'),
    // Keep the existing route-level error response for a missing intent.
    intent: t.Optional(dmCombatIntentSchema),
    dmStartedAt: t.Optional(t.Number({ minimum: 0 })),
    phase: t.Optional(t.Union([t.Literal('propose'), t.Literal('commit')])),
    origin: originField,
    playerInput: playerInputField,
  }),
  t.Object({
    source: t.Optional(t.Literal('player')),
    intent: t.Optional(playerCombatIntentSchema),
    dmStartedAt: t.Optional(t.Number({ minimum: 0 })),
    phase: t.Optional(t.Union([t.Literal('propose'), t.Literal('commit')])),
    origin: originField,
    playerInput: playerInputField,
  }),
]);

/**
 * The envelope Elysia is allowed to reject on its own — deliberately permissive, so that a
 * body which merely fails the *intent* contract reaches the handler and gets an answer that
 * names what was wrong. Combat start does the same thing for the same reason: the framework's
 * catch-all cannot describe a domain payload, and this route paid for that in run 10.
 */
export const combatIntentEnvelopeSchema = t.Object({
  intent: t.Optional(t.Unknown()),
  source: t.Optional(t.Unknown()),
  dmStartedAt: t.Optional(t.Unknown()),
  phase: t.Optional(t.Unknown()),
  origin: t.Optional(t.Unknown()),
  playerInput: t.Optional(t.Unknown()),
});

export const combatIntentRequestValidator = getSchemaValidator(combatIntentRequestSchema, {});

/**
 * The shape of a `t.Object` variant as TypeBox emits it. Read rather than restated: the whole
 * point of this report is that it cannot drift away from the schema it describes.
 */
type IntentVariantSchema = {
  required?: readonly string[];
  properties: Record<string, { const?: unknown; anyOf?: ReadonlyArray<{ const?: unknown }> }>;
};

const variantsOf = (union: { anyOf: readonly unknown[] }) =>
  union.anyOf as readonly IntentVariantSchema[];

/** True when this variant's `type` literal (or literal union, for the defensive actions) admits `type`. */
function variantAccepts(variant: IntentVariantSchema, type: string): boolean {
  const discriminator = variant.properties?.type;
  if (!discriminator) return false;
  if (discriminator.anyOf) return discriminator.anyOf.some((option) => option.const === type);
  return discriminator.const === type;
}

export type IntentRejection = {
  error: string;
  stage: 'intent_schema';
  dialect: 'dm' | 'player';
  variant: string | null;
  missing: string[];
  detail: string;
};

/**
 * Turns a body that failed the intent union into a sentence that names what was wrong.
 *
 * Run 10 died three times on a body the server could describe precisely and instead answered
 * with `Internal Server Error`: the DM constructed a `type:"attack"` intent without
 * `expectedVersion`, the whole union failed inside the framework, and the pipeline's catch-all
 * — which has no idea what a combat intent is — claimed a server bug. Combat start learned
 * this lesson in its staged errors; this route missed that wave.
 */
export function describeIntentRejection(body: unknown): IntentRejection {
  const envelope = (body ?? {}) as { intent?: unknown; source?: unknown };
  const dialect: 'dm' | 'player' = envelope.source === 'dm' ? 'dm' : 'player';
  const union = dialect === 'dm' ? dmCombatIntentSchema : playerCombatIntentSchema;
  const base = { error: 'Invalid combat intent', stage: 'intent_schema' as const, dialect };

  if (!envelope.intent || typeof envelope.intent !== 'object') {
    return {
      ...base,
      variant: null,
      missing: ['intent'],
      detail: 'no typed combat intent was supplied',
    };
  }

  const intent = envelope.intent as Record<string, unknown>;
  const type = typeof intent.type === 'string' ? intent.type : '';
  const variant = variantsOf(union).find((candidate) => variantAccepts(candidate, type));
  if (!variant) {
    const known = variantsOf(union)
      .flatMap((candidate) => {
        const discriminator = candidate.properties.type;
        return discriminator.anyOf
          ? discriminator.anyOf.map((option) => String(option.const))
          : [String(discriminator.const)];
      })
      .join(', ');
    return {
      ...base,
      variant: null,
      missing: [],
      detail: `intent.type ${JSON.stringify(type)} matches no ${dialect} variant (known: ${known})`,
    };
  }

  const missing = (variant.required ?? []).filter((field) => intent[field] === undefined);
  return {
    ...base,
    variant: type,
    missing,
    detail: missing.length
      ? `the ${dialect} "${type}" variant requires ${missing.join(', ')}`
      : `the ${dialect} "${type}" variant rejected the supplied fields`,
  };
}
