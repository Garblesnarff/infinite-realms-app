import { damagePartsSentence, damageRollCardFields } from './damage-parts';
import { facingName, formatVersusArmorClass, type EngineRosterEntry } from './engine-display-name';
import {
  damageAtZeroHpPart,
  damageEffectText,
  engineBadge,
  engineCardSide,
  playerHpOf,
  type EngineResultCard,
} from './engine-result-card';
import { healingSentence } from './healing-line';
import { healthConditionForCombat } from './health-condition';
import { renderPlayerCombatWording } from './player-combat-wording';
import { castCost, strikesOf } from './spell-strikes';

import type {
  CombatEngineResult,
  CombatTranscriptAction,
  EngineOutcomeOptions,
  EngineTranscriptPart,
} from './combat-outcome-transcript';

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function targetState(result: CombatEngineResult): string | null {
  if (result.targetIsDead === true) return 'dead';
  if (result.targetIsConscious === false) return 'unconscious';
  return result.targetCondition ?? null;
}

export function displaySaveAbility(ability: string): string {
  const names: Record<string, string> = {
    str: 'STR',
    strength: 'STR',
    dex: 'DEX',
    dexterity: 'DEX',
    con: 'CON',
    constitution: 'CON',
    int: 'INT',
    intelligence: 'INT',
    wis: 'WIS',
    wisdom: 'WIS',
    cha: 'CHA',
    charisma: 'CHA',
  };
  return names[ability.toLowerCase()] ?? ability.toUpperCase();
}

function spellTargetTrailer(
  target: string,
  result: CombatEngineResult,
  options: EngineOutcomeOptions,
): string {
  if (options.targetHp === true && isFiniteNumber(result.targetNewHp)) {
    const state = result.targetIsDead
      ? ' and is DEAD'
      : result.targetIsConscious === false
        ? ' and is UNCONSCIOUS'
        : '';
    return ` ${target} is now at ${result.targetNewHp} HP${state}.`;
  }
  // Anyone but the player: no HP number (#87). The tier reads like the attack line's
  // (`targetState`: dead, unconscious, or the engine's condition word). 0 HP with no
  // state uses healthConditionForCombat, which is near death.
  const state = targetState(result);
  if (state) return ` ${target} is ${renderPlayerCombatWording(state)}.`;
  return isFiniteNumber(result.targetNewHp) && result.targetNewHp <= 0
    ? ` ${target} is ${healthConditionForCombat(result.targetNewHp, 1)}.`
    : '';
}

function terminalStatus(result: CombatEngineResult): string | undefined {
  // Only called when the card's HP line already names the target, so the status
  // line does not repeat the name in the same card (#2513).
  if (result.targetIsDead) return 'Dead.';
  if (result.targetIsConscious === false) return 'Unconscious.';
  return undefined;
}

function formatSpellPart(
  action: CombatTranscriptAction,
  result: CombatEngineResult,
  roster: readonly EngineRosterEntry[] = [],
  targetId: string | undefined,
  options: EngineOutcomeOptions,
): EngineTranscriptPart | null {
  const actor = facingName(result.actorName, action.actor_id, roster);
  const target = facingName(result.targetName, targetId, roster);
  const spell = result.spellName ?? 'a spell';
  const strike = result.strikeLabel ? ` (${result.strikeLabel})` : '';
  const side = engineCardSide(action.actor_id, roster, options.targetHp === true);
  const split = damagePartsSentence(result.damageParts, result.finalDamage);
  const damage = result.spellEffect
    ? ''
    : split
      ? `${split}.`
      : isFiniteNumber(result.finalDamage)
        ? `${result.finalDamage}${result.damageType ? ` ${result.damageType}` : ''} damage.`
        : result.hit === false
          ? 'No damage.'
          : '';
  const trailer = spellTargetTrailer(target, result, options);
  const hp = playerHpOf(result, target, options);
  const card = (
    engineLine: string,
    parts: Pick<EngineResultCard, 'badge' | 'math' | 'effect'> & { title?: string },
  ): EngineTranscriptPart => {
    const extra = [result.metamagicLine, result.featureLine, result.spellNote]
      .filter(Boolean)
      .join(' ');
    const line = extra ? `${engineLine} ${extra}` : engineLine;
    const status = hp ? terminalStatus(result) : trailer.trim() || undefined;
    const { title, ...rest } = parts;
    // A self-targeted cast does not name the same character twice in the title
    // line: "The Scholar casts Cure Wounds", not "... at The Scholar" (#2513).
    const defaultTitle =
      actor === target
        ? `${actor} casts ${spell}`
        : `${actor} casts ${spell} at ${target}${strike}`;
    return {
      line,
      card: {
        kind: 'spell',
        ...(extra ? { detail: extra } : {}),
        side,
        line,
        title: title ?? defaultTitle,
        ...rest,
        ...damageRollCardFields(result),
        ...(hp ? { hp } : {}),
        ...(status ? { status } : {}),
      },
    };
  };
  const effect = result.spellEffect ? undefined : damageEffectText(result);
  // #2271: a spell that gives an effect says what it does, never "0 damage".
  if (result.spellEffect && !result.saveAbility) {
    const cast =
      actor === target ? `${actor} casts ${spell}.` : `${actor} casts ${spell} at ${target}.`;
    return card(`⚙️ Engine: ${cast}`, { badge: engineBadge('cast', side) });
  }
  // A self-targeted cast repeats the name in one clause ("The Scholar cast
  // Cure Wounds at The Scholar"); when the target is the actor the cast
  // clause names them once (#2513). The damage and HP sentences that follow
  // are separate clauses and still name the target.
  const castClause =
    actor === target ? `${actor} cast ${spell}` : `${actor} cast ${spell} at ${target}${strike}`;

  if (result.utilityCast === true) {
    return card(
      `⚙️ Engine: ${actor} casts ${spell}. ${castCost(result)} No roll, no damage, no wound.`,
      { badge: engineBadge('cast', side) },
    );
  }
  if (result.autoHit === true) {
    return card(`⚙️ Engine: ${castClause} — AUTO-HIT.${damage ? ` ${damage}` : ''}${trailer}`, {
      badge: engineBadge('auto-hit', side),
      effect,
    });
  }
  if (result.saveAbility && isFiniteNumber(result.saveRoll) && isFiniteNumber(result.saveDC)) {
    const outcome = result.saved ? 'PASS' : 'FAIL';
    const detail = [result.saveFeatures, result.saveConditions].filter(Boolean).join(', ');
    const why = detail ? ` (${detail})` : '';
    const part = card(
      `⚙️ Engine: ${castClause} — ${displaySaveAbility(result.saveAbility)} ` +
        `save ${result.saveRoll} vs DC ${result.saveDC} — ${outcome}${why}.${damage ? ` ${damage}` : ''}${trailer}`,
      {
        badge: engineBadge(result.saved ? 'target-saved' : 'target-failed', side),
        math: {
          kind: 'save',
          ability: displaySaveAbility(result.saveAbility),
          roll: result.saveRoll,
          dc: result.saveDC,
        },
        effect,
      },
    );
    return detail ? { ...part, card: { ...part.card, detail } } : part;
  }
  if (
    isFiniteNumber(result.d20) &&
    isFiniteNumber(result.attackBonus) &&
    isFiniteNumber(result.totalAttackRoll)
  ) {
    const critical = result.autoCritReason
      ? `CRITICAL HIT (the target is ${result.autoCritReason})`
      : 'CRITICAL HIT';
    // Acid Arrow does half its damage on a miss (#2271).
    const hurtsOnMiss = !result.hit && (result.finalDamage ?? 0) > 0;
    const missed = hurtsOnMiss ? 'MISS (half damage)' : 'MISS';
    const outcome = result.isCritical && result.hit ? critical : result.hit ? 'HIT' : missed;
    const missDamage = result.hit || hurtsOnMiss ? damage : 'No damage.';
    // An unknown AC gets no versus clause in the line itself, so no surface
    // ever prints "vs AC ?" (#2513); the shared formatter is shared with the
    // server, so the omission happens here at the client producer.
    const versus = isFiniteNumber(result.targetAC) ? ` ${formatVersusArmorClass(result)}` : '';
    return card(
      `⚙️ Engine: ${castClause} — spell attack ${result.d20} + ${result.attackBonus}` +
        `${result.baneDie ? ` - ${result.baneDie} Bane` : ''} = ${result.totalAttackRoll}${versus} — ${outcome}.` +
        `${missDamage ? ` ${missDamage}` : ''}${trailer}`,
      {
        badge: engineBadge(
          result.isCritical && result.hit ? 'critical' : result.hit ? 'hit' : 'miss',
          side,
        ),
        math: {
          kind: 'attack',
          d20: result.d20,
          bonus: result.attackBonus,
          total: result.totalAttackRoll,
          ac: {
            targetAC: result.targetAC,
            baseAc: result.baseAc,
            coverBonus: result.coverBonus,
            cover: result.cover,
          },
          targetIsPlayer: options.targetHp === true,
        },
        effect,
      },
    );
  }
  if (result.healing) {
    // Hit points are shown for the party only, as in a damage line (#87).
    const targetRow = roster.find((row) => row.id === targetId || row.name === target);
    const showsHp = options.targetHp === true || targetRow?.participantType === 'player';
    const healed = healingSentence(
      target,
      result.healing,
      showsHp ? (result.targetNewHp ?? undefined) : undefined,
    );
    const healLine =
      'passedOver' in result.healing
        ? `⚙️ Engine: ${spell}: ${healed}`
        : `⚙️ Engine: ${castClause} — HEALS. ${healed}`;
    const line = [healLine, result.metamagicLine].filter(Boolean).join(' ');
    return {
      line,
      card: {
        kind: 'spell',
        side,
        line,
        title:
          actor === target ? `${actor} casts ${spell}` : `${actor} casts ${spell} at ${target}`,
        ...('passedOver' in result.healing ? {} : { badge: engineBadge('heals', side) }),
        effect: healed,
        ...(result.metamagicLine ? { detail: result.metamagicLine } : {}),
      },
    };
  }
  // A healing spell's result is `{hit: true, finalDamage: 0}` with no damage type.
  if (result.hit === true && result.finalDamage === 0 && !result.damageType) {
    const healingSpell = result.spellName ?? 'a healing spell';
    return card(
      `⚙️ Engine: ${actor === target ? `${actor} cast ${healingSpell}` : `${actor} cast ${healingSpell} at ${target}`} — HEALS.${trailer}`,
      {
        title:
          actor === target
            ? `${actor} casts ${healingSpell}`
            : `${actor} casts ${healingSpell} at ${target}`,
        badge: engineBadge('heals', side),
      },
    );
  }
  if (typeof result.hit === 'boolean') {
    const outcome = result.hit ? 'HIT' : 'MISS';
    return card(`⚙️ Engine: ${castClause} — ${outcome}.${damage ? ` ${damage}` : ''}${trailer}`, {
      badge: engineBadge(result.hit ? 'hit' : 'miss', side),
      effect,
    });
  }
  return null;
}

export function formatSpellEngineParts(
  action: CombatTranscriptAction,
  result: CombatEngineResult,
  roster: readonly EngineRosterEntry[] = [],
  options: EngineOutcomeOptions = {},
): EngineTranscriptPart[] {
  const outcomes = Array.isArray(result.results) ? result.results : [result];
  // Each result of an area spell belongs to its own target, in `target_ids` order.
  return outcomes.flatMap((whole, index) =>
    strikesOf(whole).flatMap((outcome) => {
      const targetId = action.target_ids?.[index] ?? '';
      const spellPart = formatSpellPart(action, outcome, roster, targetId, options);
      const parts = spellPart ? [spellPart] : [];
      // Damage at 0 HP adds death-save failures: its own engine line and card (#2457).
      const damageAtZero = damageAtZeroHpPart(
        outcome,
        facingName(outcome.targetName, targetId, roster),
      );
      if (damageAtZero) parts.push(damageAtZero);
      return parts;
    }),
  );
}

/** A refused player spell: the line and its card. `actorId` is resolved once, against the roster. */
export function formatRefusedSpellPart(
  actorId: string,
  spellName: string,
  reason: string,
  roster: readonly EngineRosterEntry[] = [],
): EngineTranscriptPart {
  const actor = facingName(undefined, actorId, roster);
  const told = renderPlayerCombatWording(reason);
  const line = `⚙️ Engine: ${actor}'s spell "${spellName}" was refused (${told}). No roll, no damage, no wound.`;
  const side = engineCardSide(actorId, roster, false);
  return {
    line,
    card: {
      kind: 'refused',
      side,
      line,
      title: `${actor}'s ${spellName} was refused`,
      badge: engineBadge('refused', side),
      detail: `${told}. No roll, no damage, no wound.`,
    },
  };
}

/** Format a refused player spell. `actorId` is resolved once, against the roster. */
export function formatRefusedSpellOutcome(
  actorId: string,
  spellName: string,
  reason: string,
  roster: readonly EngineRosterEntry[] = [],
): string {
  return formatRefusedSpellPart(actorId, spellName, reason, roster).line;
}
