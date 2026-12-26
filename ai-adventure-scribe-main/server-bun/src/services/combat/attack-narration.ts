/**
 * What the engine did to whom, in the words the DM narrates from.
 *
 * The only import is the pure AC phrase. Callers pull in the combat logger, which pulls in
 * the shared pino instance — enough of a graph that a test wanting to assert on this one
 * string could not import it without the whole chain, and in the server suite that chain is
 * poisoned by a process-wide `mock.module` leak from an unrelated file.
 */
import { damagePartsSentence, type DamagePart } from '../../../../shared/damage-parts';
import { formatVersusArmorClass } from '../../../../shared/engine-display-name';
import { healingSentence, type HealingOutcome } from '../../../../shared/healing-line';
import { castCost, strikesOf } from '../../../../shared/spell-strikes';
import { criticalHitWords } from '../../../../shared/weapon-critical';
/**
 * The sentence the DM reads after an attack the engine actually rolled.
 *
 * Until now the only thing that ever reached `<engine_resolved_outcomes>` was an approach that
 * fell short, so a landed blow told the model nothing at all. Run 9's byte-identical paragraph
 * loop (seq 12 == seq 20, verbatim) is what feedback starvation looks like from the outside:
 * the model repeated itself because nothing ever confirmed that anything had happened.
 */
export function describeResolvedAttack(
  actorLabel: string,
  targetLabel: string,
  outcome: {
    hit?: boolean;
    finalDamage?: number;
    targetNewHp?: number;
    isCritical?: boolean;
    /** Set when the crit is the unconscious / paralyzed rule rather than a natural 20 (#2640). */
    autoCritReason?: 'unconscious' | 'paralyzed';
    /** The kept d20, and the feature that made it critical below 20 (#2261). */
    d20?: number;
    criticalBy?: 'Champion';
    targetIsDead?: boolean;
    targetIsConscious?: boolean;
    autoRolled?: boolean;
    /** Extra necrotic from Hex on a hit against its cursed target (#754). */
    hexDamage?: number;
    /** #1522: the hit split by type when Divine Smite added its radiant part. */
    damageParts?: DamagePart[];
  },
  weaponName?: string,
): string {
  const weapon = weaponName
    ? ` with ${weaponName.charAt(0).toUpperCase()}${weaponName.slice(1)}`
    : '';
  // Said out loud, never inferred. The player's own attack die is theirs to throw; when they
  // left the popup and the engine threw it for them, the record has to admit that rather than
  // present an engine die as the player's. A player who cannot tell the difference has to
  // wonder whether any of the dice are real.
  const auto = outcome.autoRolled ? ' (auto-rolled)' : '';
  if (!outcome.hit)
    return `${actorLabel} attacked ${targetLabel}${weapon} and MISSED${auto}. No damage.`;
  const crit = outcome.isCritical ? criticalHitWords(outcome) : 'HIT';
  const damage = Number(outcome.finalDamage ?? 0);
  // #1522: a split hit names each part (weapon, Hex, Divine Smite) with the same words the engine
  // line uses, so the DM can narrate the smite and not a single unexplained total.
  const split = damagePartsSentence(outcome.damageParts, outcome.finalDamage);
  // Hex's rider is already inside finalDamage; say so, so it is not read as extra damage.
  const hex =
    !split && outcome.hexDamage && outcome.hexDamage > 0
      ? ` (including ${outcome.hexDamage} necrotic from Hex)`
      : '';
  const dealt = split ? `: ${split}` : ` for ${damage} damage${hex}`;
  const hp =
    outcome.targetNewHp == null ? '' : ` ${targetLabel} is now at ${outcome.targetNewHp} HP`;
  const state = outcome.targetIsDead
    ? ` and is DEAD`
    : outcome.targetIsConscious === false
      ? ` and is UNCONSCIOUS`
      : '';
  return (
    `${actorLabel} attacked ${targetLabel}${weapon}: ${crit}${auto}${dealt}.${hp}${state}. ` +
    'Narrate this outcome; it already happened.'
  );
}

export type ResolvedSpellOutcome = {
  hit?: boolean;
  d20?: number;
  attackBonus?: number;
  totalAttackRoll?: number;
  targetAC?: number;
  baseAc?: number;
  coverBonus?: number;
  cover?: number | null;
  saveAbility?: string;
  saveRoll?: number;
  saveDC?: number;
  saved?: boolean;
  autoHit?: boolean;
  /** #2271: what a healing spell gave this creature. */
  healing?: HealingOutcome;
  /** What the armed Metamagic option did to this cast (#2261). */
  metamagicLine?: string;
  /** True for the Hex cast itself: a no-damage curse, narrated as such (#754). */
  hexCurse?: boolean;
  /** A utility cast: the action is spent and nothing is rolled or wounded (#715). */
  utilityCast?: boolean;
  /** The spell gives an effect and no damage (`shared/fight-effects.ts`). */
  spellEffect?: { applied: boolean };
  /** The cast took the bonus action, not the action. */
  bonusActionCast?: boolean;
  /** Extra necrotic from Hex on a spell-attack hit against its cursed target (#754). */
  hexDamage?: number;
  finalDamage?: number;
  damageType?: string;
  targetNewHp?: number;
  targetIsConscious?: boolean;
  targetIsDead?: boolean;
  /** Each beam at this target, when there was more than one (#2271). */
  strikes?: ResolvedSpellOutcome[];
  strikeLabel?: string;
  spellNote?: string;
};

const displaySaveAbility = (ability: string): string => {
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
};

const damageLine = (outcome: ResolvedSpellOutcome): string => {
  const damage = Number(outcome.finalDamage ?? 0);
  return damage > 0 ? `${damage} ${outcome.damageType ?? 'untyped'} damage.` : 'No damage.';
};

const authoritativeSpellTrailer = (targetLabel: string, outcome: ResolvedSpellOutcome): string => {
  const hp =
    outcome.targetNewHp == null ? '' : `${targetLabel} is now at ${outcome.targetNewHp} HP`;
  const state = outcome.targetIsDead
    ? 'is DEAD'
    : outcome.targetIsConscious === false
      ? 'is UNCONSCIOUS'
      : '';
  const targetFacts = [hp, state].filter(Boolean).join(' and ');
  return `${targetFacts ? `${targetFacts}. ` : ''}Narrate this outcome; it already happened.`;
};

const resolvedSpellLine = (
  targetLabel: string,
  outcome: ResolvedSpellOutcome,
  resolution: string,
): string =>
  [
    resolution,
    damageLine(outcome),
    outcome.metamagicLine,
    outcome.spellNote,
    authoritativeSpellTrailer(targetLabel, outcome),
  ]
    .filter(Boolean)
    .join(' ');

/** The engine line the DM receives for one of the bounded player spell actions. */
export function describeResolvedSpell(
  actorLabel: string,
  targetLabel: string,
  spellName: string,
  outcome: ResolvedSpellOutcome,
  showTargetNumbers: boolean,
): string {
  if (outcome.strikes?.length) {
    return strikesOf(outcome)
      .map((strike) =>
        describeResolvedSpell(actorLabel, targetLabel, spellName, strike, showTargetNumbers),
      )
      .join(' ');
  }
  const at = `${targetLabel}${outcome.strikeLabel ? ` (${outcome.strikeLabel})` : ''}`;
  // #754: the Hex cast is a no-damage curse, not a spell attack. One engine line, exactly.
  if (outcome.hexCurse) {
    return `${actorLabel} curses ${targetLabel} with ${spellName}.`;
  }
  if (outcome.healing) {
    return (
      ('passedOver' in outcome.healing
        ? `${spellName}: `
        : `${actorLabel} cast ${spellName} at ${targetLabel} — HEALS. `) +
      `${healingSentence(targetLabel, outcome.healing, outcome.targetNewHp ?? undefined)} ` +
      (outcome.metamagicLine ? `${outcome.metamagicLine} ` : '') +
      'Narrate this outcome; it already happened.'
    );
  }
  if (outcome.utilityCast) {
    return (
      `${actorLabel} casts ${spellName}. ${castCost(outcome)} No roll, no damage, no wound. ` +
      (outcome.metamagicLine ? `${outcome.metamagicLine} ` : '') +
      (outcome.spellNote ? `${outcome.spellNote} ` : '') +
      'Narrate the spell; there is no attack to resolve.'
    );
  }
  // #2271: Shield of Faith, or a creature that the spell does not touch: no roll to report.
  if (outcome.spellEffect && !outcome.saveAbility) {
    return `${actorLabel} cast ${spellName} at ${at}. ${outcome.spellNote ?? ''} Narrate this outcome; it already happened.`;
  }
  if (outcome.autoHit) {
    return resolvedSpellLine(
      targetLabel,
      outcome,
      `${actorLabel} cast ${spellName} at ${at} — AUTO-HIT.`,
    );
  }
  if (outcome.saveAbility && outcome.saveRoll != null && outcome.saveDC != null) {
    // A successful save deals damage only when the spell halves it, so damage on a pass means
    // the reader has to be told the 5 is half, not full.
    const passed =
      Number(outcome.finalDamage ?? 0) > 0 ? 'PASS (half damage on a successful save)' : 'PASS';
    const result = outcome.saved ? passed : 'FAIL';
    // The save's DC is a target number: on a campaign that hides them the DM is never
    // told it, or it will say it. The target's own roll stays either way.
    const versus = showTargetNumbers ? ` vs DC ${outcome.saveDC}` : '';
    return resolvedSpellLine(
      targetLabel,
      outcome,
      `${actorLabel} cast ${spellName} at ${targetLabel} — ${displaySaveAbility(
        outcome.saveAbility,
      )} save ${outcome.saveRoll}${versus} — ${result}.`,
    );
  }
  if (outcome.d20 != null && outcome.attackBonus != null && outcome.totalAttackRoll != null) {
    // Damage on a miss is the spell's own rule (Acid Arrow), so it is named as half (#2271).
    const missed = Number(outcome.finalDamage ?? 0) > 0 ? 'MISS (half damage on a miss)' : 'MISS';
    const result = outcome.hit ? 'HIT' : missed;
    // Same rule for AC, and an unknown AC drops the clause rather than printing
    // "vs AC ?": an unknown target number is not a number the DM can be told.
    const versus =
      showTargetNumbers && outcome.targetAC != null && Number.isFinite(outcome.targetAC)
        ? ` ${formatVersusArmorClass(outcome)}`
        : '';
    // Hex's rider is already inside finalDamage (#754); name it on the damage line, not as extra.
    const hex =
      outcome.hexDamage && outcome.hexDamage > 0
        ? ` (including ${outcome.hexDamage} necrotic from Hex)`
        : '';
    const line = resolvedSpellLine(
      targetLabel,
      outcome,
      `${actorLabel} cast ${spellName} at ${at} — spell attack ${outcome.d20} + ${
        outcome.attackBonus
      } = ${outcome.totalAttackRoll}${versus} — ${result}.`,
    );
    return hex ? line.replace(/ damage\. /, ` damage${hex}. `) : line;
  }
  return resolvedSpellLine(
    targetLabel,
    outcome,
    `${actorLabel} cast ${spellName} at ${targetLabel} — NO RESULT.`,
  );
}

/** A refused spell is an engine fact, never an invitation for the DM to fill in an outcome. */
export function describeRefusedSpell(
  actorLabel: string,
  spellName: string,
  reason: string,
): string {
  return `${actorLabel}'s spell "${spellName}" was refused (${reason}). No roll, no damage, no wound.`;
}
