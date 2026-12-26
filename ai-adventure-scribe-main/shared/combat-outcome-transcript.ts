/**
 * The small, deterministic part of combat narration that must not depend on the DM model.
 *
 * The server owns the numbers and attaches them to the intent result. This formatter turns those
 * facts into transcript text. Numeric HP is left out and the engine supplies the condition tier
 * instead, except for a hit on the player, whose own HP is theirs to see (`targetHp`, #2378).
 */
import { formatSpellEngineParts } from './combat-spell-transcript';
import {
  damagePartsSentence,
  damageRollCardFields,
  type DamagePart,
  type DamageRoll,
} from './damage-parts';
import { describeDeathSave, describeDeathSaveRollLine, describeWake } from './death-save-lines';
import {
  facingName,
  formatVersusArmorClass,
  playerFacingWeaponName,
  rosterEntryForParticipant,
  type EngineRosterEntry,
} from './engine-display-name';
import {
  damageAtZeroHpPart,
  damageEffectText,
  engineBadge,
  engineCardSide,
  playerHpOf,
  type EngineResultCard,
} from './engine-result-card';
import { combatEndPhrase } from './player-combat-wording';
import { criticalHitWords } from './weapon-critical';

import type { HealingOutcome } from './healing-line';

export type { DamagePart };

export { formatRefusedSpellOutcome, formatRefusedSpellPart } from './combat-spell-transcript';

/** One engine result as the player reads it: the transcript line and the card built beside it. */
export interface EngineTranscriptPart {
  line: string;
  card: EngineResultCard;
}

export interface EngineOutcomeOptions {
  /** The target is the player, whose own HP is theirs to see (#2378). */
  targetHp?: boolean;
  /** The player's maximum HP, for the HP bar on a card where the player is hit. */
  targetMaxHp?: number;
}

export interface CombatTranscriptAction {
  action_type?: string;
  actor_id?: string;
  target_ids?: string[];
}

type PlayerExitOutcome = {
  exit?: 'fled' | 'surrendered' | 'withdrew' | null;
  opportunityAttack?: {
    attackerName?: string;
    hit?: boolean;
    finalDamage?: number;
    /** The attack the creature swung (#2047). Absent on a result written before it was sent. */
    weaponName?: string;
    d20?: number;
    attackBonus?: number;
    totalAttackRoll?: number;
    targetAC?: number;
    isCritical?: boolean;
    targetNewHp?: number;
    targetIsConscious?: boolean;
    targetIsDead?: boolean;
  } | null;
};

export interface CombatEngineResult {
  resolvedAs?: string;
  actorName?: string;
  targetName?: string;
  movedFeet?: number;
  /** Movement left after the approach. Zero means the attack was refused for want of movement (#1642). */
  movementRemainingFeet?: number;
  /** Why an attack was not rolled, from the approach (#1642). `movement_exhausted` with no feet moved is the refusal the no-movement line names. */
  refusalReason?: string;
  distanceFeet?: number;
  reachFeet?: number;
  d20?: number;
  /** Both d20 faces `[kept, dropped]` when advantage/disadvantage rolled a second die (#263). */
  d20Rolls?: [number, number];
  advantage?: boolean;
  disadvantage?: boolean;
  attackBonus?: number;
  totalAttackRoll?: number;
  targetAC?: number;
  /** Seated armor class, before cover. The tracker shows this. */
  baseAc?: number;
  /** Added to {@link baseAc} to reach {@link targetAC}. Zero when there is no cover. */
  coverBonus?: number;
  /** Tactical cover grade 0–3. 1 is half cover (+2), 2 is three-quarters (+5). */
  cover?: number | null;
  hit?: boolean;
  finalDamage?: number;
  damageType?: string;
  /** #1522: a hit split by damage type when a rider (Divine Smite) added its own damage. */
  damageParts?: DamagePart[];
  /** The damage dice as they fell (#2134). On the card only; the line keeps the total. */
  damageRolls?: DamageRoll[];
  /** What was done to the whole hit when a rider added dice (#2134). */
  damageRollsNote?: string;
  isCritical?: boolean;
  targetCondition?: 'unharmed' | 'wounded' | 'bloodied' | 'near death';
  targetIsConscious?: boolean;
  targetIsDead?: boolean;
  targetNewHp?: number;
  autoRolled?: boolean;
  spellName?: string;
  /** #2271: what a healing spell gave this creature. */
  healing?: HealingOutcome;
  /** What the armed Metamagic option did to this cast, and its price (#2261). */
  metamagicLine?: string;
  saveAbility?: string;
  saveRoll?: number;
  /** The class features inside the save (#2261). */
  saveFeatures?: string;
  /** What a condition or Bane does to the save (#2271). */
  saveConditions?: string;
  saveDC?: number;
  saved?: boolean;
  autoHit?: boolean;
  /** The spell gives an effect and no damage (#2271). */
  spellEffect?: { applied: boolean };
  /** What Bane took off this attack roll (#2271). */
  baneDie?: number;
  /** A utility cast spends the action and wounds nothing (#715). */
  utilityCast?: boolean;
  /** The cast took the bonus action, not the action. */
  bonusActionCast?: boolean;
  results?: CombatEngineResult[];
  /** Each beam at one target, when there was more than one (#2271). */
  strikes?: CombatEngineResult[];
  /** "beam 2 of 3", or "2 darts" when several creatures share them. */
  strikeLabel?: string;
  /** Beams that had no target left. */
  spellNote?: string;
  weaponResolution?: {
    requested?: string | null;
    resolved?: string;
    substituted?: boolean;
  };
  /** One entry per death saving throw rolled at the turn boundary. */
  deathSaves?: EngineDeathSave[];
  /** Death-save failures added because the target was struck at 0 HP (#2457). */
  deathSaveFailuresAdded?: number;
  /** The target's death-save failure tally after those failures were added. */
  deathSavesFailures?: number;
  /** The target's death-save success tally, when the producer reports it. */
  deathSavesSuccesses?: number;
  /** The blow's overflow past 0 HP reached the target's maximum: instant death (#2518). */
  instantDeath?: boolean;
  /** Damage left after 0 HP and the maximum it was judged against (#2640). */
  damageOverflow?: number;
  hpMaximum?: number;
  /** A melee blow within 5 ft on an unconscious target: an automatic critical hit (#2518). */
  autoCritOnDowned?: boolean;
  /** What a class feature did on this hit or save (#2261). */
  featureLine?: string;
  /** Why a non-natural-20 hit is critical: the target's condition (#2640). */
  autoCritReason?: 'unconscious' | 'paralyzed';
  /** The feature that made a hit critical on a die below 20 (#2261). */
  criticalBy?: 'Champion';
}

export interface EngineDeathSave {
  participantId?: string;
  roll?: number;
  isSuccess?: boolean;
  isCritical?: boolean;
  successes?: number;
  failures?: number;
  isStabilized?: boolean;
  isDead?: boolean;
  wasRevived?: boolean;
  newCurrentHp?: number;
}

type EngineParticipant = {
  id: string;
  name?: string | null;
  displayName?: string | null;
  participantType?: string | null;
  maxHitPoints?: number;
  monsterAttack?: unknown;
};

/** The roster for engine lines and cards: the names, and the side each participant is on. */
export function engineRosterOf(
  participants: readonly EngineParticipant[] | undefined,
): EngineRosterEntry[] {
  return (participants ?? []).map((participant) => ({
    ...rosterEntryForParticipant(participant),
    participantType: participant.participantType ?? null,
  }));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function formatModifier(value: number): string {
  return value < 0 ? `- ${Math.abs(value)}` : `+ ${value}`;
}

/**
 * The d20 portion of an attack line. Advantage/disadvantage rolled two dice: the line names
 * both and the kept one (#263 CB-028). `d20Rolls` is `[kept, dropped]`.
 */
/** The split-damage sentence for a hit, or null when the hit has no split (#1522). */
export function damagePartsText(result: CombatEngineResult): string | null {
  return damagePartsSentence(result.damageParts, result.finalDamage);
}

/** " - 3 Bane", so the sum on the line is right. */
export const baneText = (result: CombatEngineResult): string =>
  result.baneDie ? ` - ${result.baneDie} Bane` : '';

function formatD20Roll(result: CombatEngineResult): string {
  const kept = result.d20 as number;
  const rolls = result.d20Rolls;
  if (
    Array.isArray(rolls) &&
    rolls.length === 2 &&
    (result.advantage === true || result.disadvantage === true)
  ) {
    const kind = result.advantage === true ? 'advantage' : 'disadvantage';
    return `rolled ${rolls[0]} and ${rolls[1]} (${kind}, kept ${kept})`;
  }
  return `rolled ${kept}`;
}

function targetState(result: CombatEngineResult): string | null {
  if (result.targetIsDead === true) return 'dead';
  if (result.targetIsConscious === false) return 'unconscious';
  return result.targetCondition ?? null;
}

function weaponSwapPart(
  result: CombatEngineResult,
  actor: string,
  side: EngineResultCard['side'],
): EngineTranscriptPart | null {
  const resolution = result.weaponResolution;
  if (
    !resolution?.substituted ||
    typeof resolution.requested !== 'string' ||
    !resolution.requested ||
    typeof resolution.resolved !== 'string' ||
    !resolution.resolved
  )
    return null;
  const line = `⚙️ Engine: Weapon swap: ${resolution.requested} → ${resolution.resolved} (requested weapon was not equipped).`;
  return {
    line,
    card: {
      kind: 'weapon_swap',
      side,
      line,
      title: `${actor} swaps ${resolution.requested} for ${resolution.resolved}`,
      detail: 'The requested weapon was not equipped.',
    },
  };
}

/** Format one authoritative attack or movement-only result as transcript lines and cards. */
export function formatCombatEngineParts(
  action: CombatTranscriptAction,
  value: unknown,
  roster: readonly EngineRosterEntry[] = [],
  options: EngineOutcomeOptions = {},
): EngineTranscriptPart[] {
  if (!isRecord(value)) return [];
  if (action.action_type === 'cast_spell') {
    return formatSpellEngineParts(action, value as CombatEngineResult, roster, options);
  }
  if (action.action_type !== 'attack') return [];
  const result = value as CombatEngineResult;
  const actor = facingName(result.actorName, action.actor_id, roster);
  const target = facingName(result.targetName, action.target_ids?.[0], roster);
  const side = engineCardSide(action.actor_id, roster, options.targetHp === true);
  const parts: EngineTranscriptPart[] = [];
  const swap = weaponSwapPart(result, actor, side);
  if (swap) parts.push(swap);

  if (result.resolvedAs === 'movement_only') {
    const movement = isFiniteNumber(result.movedFeet)
      ? result.movedFeet > 0
        ? `moved ${result.movedFeet} ft toward ${target}`
        : `could not move closer to ${target}`
      : `could not reach ${target}`;
    const spacing =
      isFiniteNumber(result.distanceFeet) && isFiniteNumber(result.reachFeet)
        ? `; distance ${result.distanceFeet} ft (reach ${result.reachFeet} ft)`
        : '';
    // #1642: a refused attack with no feet moved and no movement left says so, not "could not move
    // closer". A move that spent its movement keeps its "moves N ft" line. The sentence after the
    // classifier phrase keeps the move chip.
    if (
      result.movedFeet === 0 &&
      result.refusalReason === 'movement_exhausted' &&
      isFiniteNumber(result.distanceFeet) &&
      isFiniteNumber(result.reachFeet)
    ) {
      const advice = side === 'party' ? ' Use a ranged attack, Dash, or end the turn.' : '';
      const noMovementLine = `⚙️ Engine: ${actor} has no movement left this turn; ${target} is ${result.distanceFeet} ft away (reach ${result.reachFeet} ft); no attack was rolled.${advice}`;
      parts.push({
        line: noMovementLine,
        card: {
          kind: 'move',
          side,
          line: noMovementLine,
          title: `${actor} has no movement left this turn. No attack this turn.`,
        },
      });
      return parts;
    }
    const line = `⚙️ Engine: ${actor} ${movement}${spacing}; no attack was rolled.`;
    parts.push({
      line,
      card: {
        kind: 'move',
        side,
        line,
        title: `${actor} ${movement.replace(/^moved /, 'moves ')}. No attack this turn.`,
      },
    });
    return parts;
  }

  if (typeof result.hit !== 'boolean') return parts;

  const weaponName =
    typeof result.weaponResolution?.resolved === 'string'
      ? playerFacingWeaponName(result.weaponResolution.resolved, actor)
      : null;
  const weapon = weaponName ? ` with ${weaponName}` : '';
  const hasRoll =
    isFiniteNumber(result.d20) &&
    isFiniteNumber(result.attackBonus) &&
    isFiniteNumber(result.totalAttackRoll) &&
    isFiniteNumber(result.targetAC);
  const roll = hasRoll
    ? `${formatD20Roll(result)} ${formatModifier(result.attackBonus as number)}${baneText(result)} = ${result.totalAttackRoll} ${formatVersusArmorClass(result)}`
    : `resolved an attack against ${target}`;
  const outcome =
    result.isCritical && result.hit ? criticalHitWords(result) : result.hit ? 'HIT' : 'MISS';
  const auto = result.autoRolled === true ? ' (auto-rolled)' : '';
  let line = `⚙️ Engine: ${actor} ${roll}${roll.startsWith('rolled ') ? ` against ${target}` : ''}${weapon} — ${outcome}${auto}.`;
  if (result.hit) {
    const split = damagePartsText(result);
    if (split) {
      line += ` ${split}.`;
    } else {
      const damage = isFiniteNumber(result.finalDamage) ? result.finalDamage : 0;
      line += ` ${damage}${result.damageType ? ` ${result.damageType}` : ''} damage.`;
    }
  } else {
    line += ' No damage.';
  }
  const state = targetState(result);
  const hp = result.hit ? playerHpOf(result, target, options) : undefined;
  if (options.targetHp && result.hit && isFiniteNumber(result.targetNewHp)) {
    line += ` ${target} is now at ${result.targetNewHp} HP${state ? ` and is ${state}` : ''}.`;
  } else if (state) {
    line += ` ${target} is ${state}.`;
  }
  if (result.featureLine) line += ` ${result.featureLine}`;
  const terminal = state === 'dead' || state === 'unconscious' ? state : null;
  // With HP on the card, the HP line already names the target, so the status line
  // under it does not name them again: "The Scholar · HP 0 of 7" then "Unconscious.",
  // not "The Scholar is unconscious." a second time in the same card (#2513).
  const status = hp
    ? terminal
      ? `${terminal.charAt(0).toUpperCase()}${terminal.slice(1)}.`
      : undefined
    : state
      ? `${target} is ${state}.`
      : undefined;
  const detail = [
    ...(result.criticalBy ? [`Critical on ${result.d20}: ${result.criticalBy}`] : []),
    ...(result.featureLine ? [result.featureLine] : []),
  ].join('. ');
  const attackCard: EngineResultCard = {
    kind: 'attack',
    side,
    line,
    title: `${actor} attacks ${target}${weapon}`,
    badge: engineBadge(
      result.isCritical && result.hit ? 'critical' : result.hit ? 'hit' : 'miss',
      side,
    ),
    ...(hasRoll
      ? {
          math: {
            kind: 'attack' as const,
            d20: result.d20 as number,
            bonus: result.attackBonus as number,
            total: result.totalAttackRoll as number,
            ac: {
              targetAC: result.targetAC,
              baseAc: result.baseAc,
              coverBonus: result.coverBonus,
              cover: result.cover,
            },
            targetIsPlayer: options.targetHp === true,
          },
        }
      : {}),
    ...damageRollCardFields(result),
    effect: damageEffectText(result),
    ...(detail ? { detail } : {}),
    ...(hp ? { hp } : {}),
    ...(status ? { status } : {}),
  };
  // Damage at 0 HP is the attack's consequence, not a second attack (#1431 card 8). Failure
  // facts and the attack's own roll/damage share one article; instant death stays its own
  // terminal card because it has no failure tally.
  const damageAtZero = damageAtZeroHpPart(result, target, actor);
  if (damageAtZero && result.hit && result.instantDeath !== true) {
    const combinedLine = `${line}\n\n${damageAtZero.line}`;
    parts.push({
      line: combinedLine,
      card: {
        ...damageAtZero.card,
        line: combinedLine,
        math: attackCard.math,
        ...damageRollCardFields(attackCard),
        effect: attackCard.effect,
        ...(attackCard.hp ? { hp: attackCard.hp } : {}),
        ...(attackCard.status ? { status: attackCard.status } : {}),
      },
    });
  } else {
    parts.push({ line, card: attackCard });
    if (damageAtZero) parts.push(damageAtZero);
  }
  return parts;
}

function formatPlayerExitParts(
  action: CombatTranscriptAction,
  value: Record<string, unknown>,
  roster: readonly EngineRosterEntry[],
): EngineTranscriptPart[] | null {
  if (action.action_type !== 'flee' && action.action_type !== 'yield') return null;
  if (!('exit' in value) && !('opportunityAttack' in value)) return null;

  const outcome = value as PlayerExitOutcome;
  const actor = facingName(undefined, action.actor_id, roster);
  const parts: EngineTranscriptPart[] = [];
  const opportunityAttack = outcome.opportunityAttack;
  if (
    opportunityAttack &&
    typeof opportunityAttack.attackerName === 'string' &&
    typeof opportunityAttack.hit === 'boolean'
  ) {
    parts.push(
      ...formatCombatEngineParts(
        {
          actor_id: opportunityAttack.attackerName,
          action_type: 'attack',
          target_ids: [actor],
        },
        {
          actorName: opportunityAttack.attackerName,
          targetName: actor,
          hit: opportunityAttack.hit,
          finalDamage: isFiniteNumber(opportunityAttack.finalDamage)
            ? opportunityAttack.finalDamage
            : 0,
          // #2047: the same name, roll and critical flag an ordinary attack line shows.
          ...(typeof opportunityAttack.weaponName === 'string' && opportunityAttack.weaponName
            ? { weaponResolution: { resolved: opportunityAttack.weaponName } }
            : {}),
          d20: opportunityAttack.d20,
          attackBonus: opportunityAttack.attackBonus,
          totalAttackRoll: opportunityAttack.totalAttackRoll,
          targetAC: opportunityAttack.targetAC,
          isCritical: opportunityAttack.isCritical,
          targetNewHp: opportunityAttack.targetNewHp,
          targetIsConscious: opportunityAttack.targetIsConscious,
          targetIsDead: opportunityAttack.targetIsDead,
        },
        roster,
        { targetHp: true },
      ),
    );
  }

  const exitLine =
    outcome.exit === 'fled'
      ? `⚙️ Engine: ${actor} fled from combat.`
      : outcome.exit === 'surrendered'
        ? `⚙️ Engine: ${actor} yielded.`
        : outcome.exit === 'withdrew'
          ? `⚙️ Engine: ${actor} withdrew from combat.`
          : opportunityAttack?.targetIsDead === true
            ? `⚙️ Engine: ${actor} did not get away; they are dead.`
            : `⚙️ Engine: ${actor} did not get away; they are downed.`;
  parts.push({
    line: exitLine,
    card: {
      kind: 'move',
      side: 'party',
      line: exitLine,
      title:
        outcome.exit === 'fled'
          ? `${actor} fled from combat`
          : outcome.exit === 'surrendered'
            ? `${actor} yielded`
            : outcome.exit === 'withdrew'
              ? `${actor} withdrew from combat`
              : opportunityAttack?.targetIsDead === true
                ? `${actor} did not get away; dead`
                : `${actor} did not get away; downed`,
    },
  });
  return parts;
}

/** Format any action-bar engine result, including tactical movement results. */
export function formatCombatActionParts(
  action: CombatTranscriptAction,
  value: unknown,
  roster: readonly EngineRosterEntry[] = [],
  options: EngineOutcomeOptions = {},
): EngineTranscriptPart[] {
  const combatParts = formatCombatEngineParts(action, value, roster, options);
  if (combatParts.length || !isRecord(value)) return combatParts;

  const playerExitParts = formatPlayerExitParts(action, value, roster);
  if (playerExitParts) return playerExitParts;

  if (action.action_type === 'move') {
    const path = Array.isArray(value.path) ? value.path : [];
    const destination = path.at(-1);
    if (isRecord(destination) && isFiniteNumber(destination.x) && isFiniteNumber(destination.y)) {
      const actor = facingName(undefined, action.actor_id, roster);
      const line = `⚙️ Engine: ${actor} moved to (${destination.x}, ${destination.y}).`;
      return [
        {
          line,
          card: {
            kind: 'move',
            side: engineCardSide(action.actor_id, roster, false),
            line,
            title: `${actor} moves to (${destination.x}, ${destination.y})`,
          },
        },
      ];
    }
  }

  // #1638: Rage names the uses left and the round it ends at, both engine numbers.
  if (action.action_type === 'rage' && isFiniteNumber(value.expiresRound)) {
    const actor = facingName(undefined, action.actor_id, roster);
    const usesLeft = isFiniteNumber(value.usesRemaining)
      ? ` (${value.usesRemaining} use(s) left)`
      : '';
    // The mark expires at the start of its round, so the last raging round is one before it.
    const concentration =
      typeof value.droppedConcentration === 'string'
        ? ` ${actor} loses concentration on ${value.droppedConcentration}.`
        : '';
    const line = `⚙️ Engine: ${actor} rages${usesLeft}. Rage lasts through round ${value.expiresRound - 1}.${concentration}`;
    return [
      {
        line,
        card: {
          kind: 'move',
          side: engineCardSide(action.actor_id, roster, false),
          line,
          title: `${actor} rages`,
        },
      },
    ];
  }

  // #975: the Fighter features carry their numbers in the result, so their engine
  // lines name them (the heal and the new HP; the extra action) instead of the bare
  // verb the map below gives the resource-free actions.
  if (action.action_type === 'second_wind' && isFiniteNumber(value.healed)) {
    const actor = facingName(undefined, action.actor_id, roster);
    const hpSuffix =
      isFiniteNumber(value.newHp) && isFiniteNumber(value.maxHp)
        ? ` (HP ${value.newHp}/${value.maxHp})`
        : '';
    const line = `⚙️ Engine: ${actor} used Second Wind and regained ${value.healed} HP${hpSuffix}.`;
    return [
      {
        line,
        card: {
          kind: 'move',
          side: engineCardSide(action.actor_id, roster, false),
          line,
          title: `${actor} uses Second Wind`,
        },
      },
    ];
  }
  if (action.action_type === 'action_surge') {
    const actor = facingName(undefined, action.actor_id, roster);
    const line = `⚙️ Engine: ${actor} used Action Surge — one additional action this turn.`;
    return [
      {
        line,
        card: {
          kind: 'move',
          side: engineCardSide(action.actor_id, roster, false),
          line,
          title: `${actor} uses Action Surge`,
        },
      },
    ];
  }
  if (action.action_type === 'use_object' && typeof value.engineLine === 'string') {
    const line = `⚙️ Engine: ${value.engineLine}`;
    return [
      {
        line,
        card: {
          kind: 'move',
          side: engineCardSide(action.actor_id, roster, false),
          line,
          title: 'Use an Object',
        },
      },
    ];
  }
  if (
    (action.action_type === 'use_item' || action.action_type === 'use_object') &&
    isFiniteNumber(value.healed)
  ) {
    const actor = facingName(undefined, action.actor_id, roster);
    const itemName = typeof value.itemName === 'string' ? value.itemName : 'an item';
    const hpSuffix =
      isFiniteNumber(value.newHp) && isFiniteNumber(value.maxHp)
        ? ` (HP ${value.newHp}/${value.maxHp})`
        : '';
    const line = `⚙️ Engine: ${actor} used ${itemName} and regained ${value.healed} HP${hpSuffix}.`;
    return [
      {
        line,
        card: {
          kind: 'move',
          side: engineCardSide(action.actor_id, roster, false),
          line,
          title: `${actor} uses ${itemName}`,
        },
      },
    ];
  }

  // #1618: Lay on Hands, Divine Sense and Flexible Casting resolve in the engine, which
  // returns its own message with the numbers (the HP healed, the pool left, the uses left).
  // The line quotes that message, so the timeline shows what the engine did.
  const featureName =
    action.action_type === 'lay_on_hands'
      ? 'Lay on Hands'
      : action.action_type === 'divine_sense'
        ? 'Divine Sense'
        : action.action_type === 'flexible_casting'
          ? 'Flexible Casting'
          : null;
  if (featureName && typeof value.message === 'string' && value.message.length > 0) {
    const actor = facingName(undefined, action.actor_id, roster);
    const line = `⚙️ Engine: ${actor} used ${featureName} — ${value.message}`;
    return [
      {
        line,
        card: {
          kind: 'move',
          side: engineCardSide(action.actor_id, roster, false),
          line,
          title: `${actor} uses ${featureName}`,
        },
      },
    ];
  }

  if (action.action_type === 'dash' && isFiniteNumber(value.movementGainedFeet)) {
    const actor = facingName(undefined, action.actor_id, roster);
    const line = `⚙️ Engine: ${actor} dashed and gained ${value.movementGainedFeet} ft of movement.`;
    return [
      {
        line,
        card: {
          kind: 'move',
          side: engineCardSide(action.actor_id, roster, false),
          line,
          title: `${actor} Dashes (+${value.movementGainedFeet} ft)`,
        },
      },
    ];
  }

  const verb: Record<string, string> = {
    dash: 'dashed',
    dodge: 'dodged',
    disengage: 'disengaged',
    flee: 'fled from combat',
    yield: 'yielded',
  };
  const actionVerb = verb[action.action_type ?? ''];
  if (!actionVerb) return [];
  const actor = facingName(undefined, action.actor_id, roster);
  const line = `⚙️ Engine: ${actor} ${actionVerb}.`;
  return [
    {
      line,
      card: {
        kind: 'move',
        side: engineCardSide(action.actor_id, roster, false),
        line,
        title: `${actor} ${actionVerb}`,
      },
    },
  ];
}

const joinedLines = (parts: readonly EngineTranscriptPart[]): string | null =>
  parts.length ? parts.map((part) => part.line).join('\n\n') : null;

/** Format one authoritative attack or movement-only result for the player transcript. */
export function formatCombatEngineOutcome(
  action: CombatTranscriptAction,
  value: unknown,
  roster: readonly EngineRosterEntry[] = [],
  /** `targetHp`: the target is the player, whose own HP is theirs to see (#2378). */
  options: EngineOutcomeOptions = {},
): string | null {
  return joinedLines(formatCombatEngineParts(action, value, roster, options));
}

/**
 * SRD 5.1 death-save threshold as static rules copy on the card. The server does not
 * provide a DC field on the wire (`EngineDeathSave` has none); the card displays this
 * value without comparing, and never claims it was engine-supplied.
 */
const DEATH_SAVE_DC = 10;

/**
 * One death-save card. The NPC-turn card covers the line the server already printed;
 * the single-action card carries the line itself.
 */
function deathSaveCard(
  name: string,
  save: EngineDeathSave,
  line: string,
  covers?: string[],
): EngineResultCard {
  const revivedHp =
    typeof save.newCurrentHp === 'number' && Number.isFinite(save.newCurrentHp)
      ? save.newCurrentHp
      : null;
  const detail = save.wasRevived
    ? revivedHp !== null
      ? `Rolled a natural 20: ${name} is back on their feet at ${revivedHp} HP.`
      : `Rolled a natural 20: ${name} is back on their feet.`
    : save.isDead
      ? `Rolled ${save.roll}: the third failure. ${name} is dead.`
      : save.isStabilized
        ? `Rolled ${save.roll}: the third success. ${name} is stable.`
        : `Rolled ${save.roll}.`;
  const successes = save.successes ?? 0;
  const failures = save.failures ?? 0;
  const effect = save.wasRevived
    ? revivedHp !== null
      ? `You wake with ${revivedHp} HP`
      : undefined
    : save.isDead
      ? `${name} is dead.`
      : save.isStabilized
        ? `${name} is stable.`
        : save.roll === 1 && save.isCritical === true
          ? 'Two death-save failures'
          : save.isSuccess
            ? `${successes} of 3 successes`
            : `${failures} of 3 failures`;
  return {
    kind: 'death_save',
    side: 'party',
    line,
    ...(covers ? { covers } : {}),
    title: `${name} makes a death saving throw`,
    badge: engineBadge(save.isSuccess ? 'death-save-passed' : 'death-save-failed', 'party'),
    math: { kind: 'save' as const, ability: 'death', roll: save.roll as number, dc: DEATH_SAVE_DC },
    ...(effect !== undefined ? { effect } : {}),
    detail,
    deathSave: { successes, failures },
  };
}

/**
 * The player-visible engine lines and cards for death saves on a single executed
 * action (#2457). The NPC-turn path keeps pairing its cards against the server's
 * printed lines; a single action was never given server lines, so the card carries
 * the line itself.
 */
export function formatDeathSaveParts(
  value: unknown,
  roster: readonly EngineRosterEntry[] = [],
): EngineTranscriptPart[] {
  const saves = (
    isRecord(value) && Array.isArray(value.deathSaves) ? value.deathSaves : []
  ) as EngineDeathSave[];
  return saves.flatMap((save) => {
    if (!save || !isFiniteNumber(save.roll)) return [];
    const name = facingName(undefined, save.participantId, roster);
    // The Engine: prefix marks this as engine fact, not DM fiction (#2457).
    const line = `⚙️ Engine: ${describeDeathSave(name, save)}`;
    return [{ line, card: deathSaveCard(name, save, line) }];
  });
}

/** The server's row for a save that came with no die: the server cannot know why none came. */
export const DEATH_SAVE_ENGINE_ROLLED_LINE =
  '⚙️ Engine: No die was rolled, so the engine rolled this save.';

/**
 * The parts for a death saving throw the actor made on their own turn (#874): the compact chat
 * line, with the roll, the outcome word and the running count. The terminal states (revived,
 * stable, dead) keep the full sentence. Used by the server's row and the client's reply.
 */
export function formatOwnDeathSaveParts(
  value: unknown,
  roster: readonly EngineRosterEntry[] = [],
): EngineTranscriptPart[] {
  const saves = (
    isRecord(value) && Array.isArray(value.deathSaves) ? value.deathSaves : []
  ) as EngineDeathSave[];
  const rolled = saves.filter((save) => save && isFiniteNumber(save.roll));
  return formatDeathSaveParts(value, roster).map((part, index) => {
    const rollLine = describeDeathSaveRollLine(rolled[index]);
    if (!rollLine) return part;
    const line = `⚙️ Engine: ${rollLine}`;
    return { ...part, line, card: { ...part.card, line } };
  });
}

/**
 * The line and card for a stable hero waking after a fight that ended on them (#2518): the engine
 * rolled the 1d4 hours and put them back on 1 HP. Carried on the result that ended the fight.
 */
export function formatWakeParts(value: unknown): EngineTranscriptPart[] {
  const wakes = (isRecord(value) && Array.isArray(value.wake) ? value.wake : []) as Array<{
    name?: string;
    hours?: number;
  }>;
  return wakes.flatMap((wake) => {
    if (typeof wake?.name !== 'string' || !isFiniteNumber(wake.hours)) return [];
    const description = describeWake(wake.name, wake.hours);
    const line = `⚙️ Engine: ${description}`;
    return [
      {
        line,
        card: {
          kind: 'death_save' as const,
          side: 'party' as const,
          line,
          title: `${wake.name} wakes`,
          detail: description,
        },
      },
    ];
  });
}

/**
 * Explain the authoritative reason for a terminal combat boundary, in player text.
 * Every `CombatEndReason` maps to a sentence the player can read; the internal key
 * itself never reaches the line (it stays on the encounter row, in telemetry, and in
 * the row's stored result). An unmapped key falls back to a plain ending rather than
 * printing the key (#976).
 */
export function formatCombatEndLine(reason: string | null | undefined): string | null {
  if (!reason) return null;
  return `⚙️ Engine: Combat ended — ${combatEndPhrase(reason)}.`;
}

/** Put engine facts before model prose so option parsing cannot discard them as trailing text. */
export function prependCombatEngineTranscript(text: string, lines: readonly string[]): string {
  const facts = lines.filter(Boolean);
  if (!facts.length) return text;
  return `${facts.join('\n\n')}${text ? `\n\n${text}` : ''}`;
}
