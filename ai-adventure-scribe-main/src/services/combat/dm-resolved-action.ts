/**
 * How a resolved action is worded to the DM's narration pass (#2391).
 *
 * The narration pass is handed the engine's raw result, and for a saving-throw spell that raw
 * result is written in attack vocabulary: the server sets `hit: true` for a failed save, copies
 * the save roll into `totalAttackRoll`, and reports `targetAC: 0`. Run 16 turn 7: the engine
 * line said the target FAILED its DEX save and took 2 acid damage, and the DM wrote that the
 * spell "fizzles". The player-visible engine line never reached the prompt at all.
 *
 * Each resolved action now carries `engineFact`, a sentence the DM restates, and a save spell's
 * entry loses the attack fields it never had. The engine's numbers are read, never changed.
 */
import {
  formatCombatEngineOutcome,
  formatDeathSaveParts,
  type CombatEngineResult,
  type CombatTranscriptAction,
} from './combat-outcome-transcript';
import { displaySaveAbility } from './combat-spell-transcript';
import { facingName, type EngineRosterEntry } from '../../../shared/engine-display-name';

/** Sits next to `authoritativeCombatResults` whenever an entry carries an `engineFact`. */
export const ENGINE_FACT_NOTE =
  'Each engineFact is what the engine resolved. It already happened; restate it in the fiction: ' +
  'the outcome (a hit or a miss, or a saving throw passed or failed), the damage, and how the ' +
  'target is left. Never contradict it. A failed save that dealt damage is not a fizzle, a miss, ' +
  'or "no effect". A saving-throw spell has no attack roll, so it has no hit or miss: its ' +
  'target has already rolled its save, so request no roll for it. Every die for this turn is in ' +
  'these results; return no roll_requests.';

/** Fields that only describe an attack roll; a save spell never rolled one. */
const ATTACK_ONLY_FIELDS = [
  'hit',
  'd20',
  'attackBonus',
  'totalAttackRoll',
  'targetAC',
  'baseAc',
  'coverBonus',
  'cover',
  'isCritical',
  'isNaturalOne',
  'isNaturalTwenty',
] as const;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value));

/** The same test the transcript formatter uses to call an outcome a saving throw. */
const isSaveOutcome = (outcome: CombatEngineResult): boolean =>
  Boolean(outcome.saveAbility) &&
  isFiniteNumber(outcome.saveRoll) &&
  isFiniteNumber(outcome.saveDC) &&
  typeof outcome.saved === 'boolean';

const withoutAttackFields = (outcome: CombatEngineResult): Record<string, unknown> => {
  const kept: Record<string, unknown> = { ...outcome };
  for (const field of ATTACK_ONLY_FIELDS) delete kept[field];
  return kept;
};

function saveOutcomeFact(
  action: CombatTranscriptAction,
  outcome: CombatEngineResult,
  targetId: string | undefined,
  roster: readonly EngineRosterEntry[],
): string {
  const actor = facingName(outcome.actorName, action.actor_id, roster);
  const target = facingName(outcome.targetName, targetId, roster);
  const spell = outcome.spellName ?? 'a spell';
  const damage = isFiniteNumber(outcome.finalDamage) ? outcome.finalDamage : null;
  const dealt =
    damage === null ? '' : `${damage}${outcome.damageType ? ` ${outcome.damageType}` : ''} damage`;
  const verdict = outcome.saved
    ? `${target} PASSED the save and avoids the spell's effect${
        damage ? `, but still takes ${dealt}` : damage === 0 ? ': no damage' : ''
      }. The spell itself worked; ${target} simply avoided it.`
    : `${target} FAILED the save, so the spell took effect${dealt ? `: ${dealt}` : ''}.`;
  const state = outcome.targetIsDead
    ? ' and is DEAD'
    : outcome.targetIsConscious === false
      ? ' and is UNCONSCIOUS'
      : '';
  const left = isFiniteNumber(outcome.targetNewHp)
    ? ` ${target} is now at ${outcome.targetNewHp} HP${state}.`
    : '';
  return (
    `${actor} cast ${spell} at ${target}. ${spell} is a saving-throw spell: there was no attack ` +
    `roll, so there is no hit or miss. ${target} rolled a ${displaySaveAbility(outcome.saveAbility ?? '')} ` +
    `save of ${outcome.saveRoll} against DC ${outcome.saveDC}. ${verdict}${left}`
  );
}

/**
 * One `authoritativeCombatResults` entry as the DM reads it. An entry the engine printed nothing
 * for (a refusal, a bare movement) is returned as it was.
 */
export function dmFacingResolvedAction(
  entry: Record<string, unknown>,
  roster: readonly EngineRosterEntry[] = [],
): Record<string, unknown> {
  const action = entry.action as CombatTranscriptAction | undefined;
  if (!action || !isRecord(entry.engineResult)) return entry;
  const engineResult = entry.engineResult as CombatEngineResult;
  // The dying player's turn: the fact is the death save sentence, not a JSON tally.
  if (action.action_type === 'death_save') {
    const saves = formatDeathSaveParts(engineResult, roster);
    return saves.length
      ? {
          ...entry,
          engineFact: saves.map((part) => part.line.replace(/⚙️ Engine: /g, '')).join(' '),
        }
      : entry;
  }
  const results = Array.isArray(engineResult.results) ? engineResult.results : [engineResult];
  const isSaveSpell =
    action.action_type === 'cast_spell' && results.length > 0 && results.every(isSaveOutcome);

  if (!isSaveSpell) {
    const line = formatCombatEngineOutcome(action, engineResult, roster);
    return line ? { ...entry, engineFact: line.replace(/⚙️ Engine: /g, '') } : entry;
  }
  const { autoRolled: _noPlayerDie, ...rest } = entry;
  const outcomes = Array.isArray(entry.outcomes) ? entry.outcomes : [];
  return {
    ...rest,
    engineFact: results
      .map((outcome, index) => saveOutcomeFact(action, outcome, action.target_ids?.[index], roster))
      .join(' '),
    outcomes: outcomes.map((outcome, index) => {
      const { hit: _hit, isCritical: _isCritical, ...kept } = outcome as Record<string, unknown>;
      return { ...kept, saved: results[index]?.saved === true };
    }),
    engineResult: Array.isArray(engineResult.results)
      ? { ...engineResult, results: results.map(withoutAttackFields) }
      : withoutAttackFields(engineResult),
  };
}

/**
 * The whole `authoritativeCombatResults` list as the DM reads it (#905). Each entry is mapped by
 * `dmFacingResolvedAction` first, so its `engineFact` comes from the full engine result; then two
 * copies the model already has are dropped. The narration model is the only reader of this JSON.
 *
 * - `engineResult.engineRows`: the chat rows the client prints. Their facts are the entries'
 *   `engineFact`s.
 * - `engineResult.npcTurns`: the creature turns the server ran with this action. The resolution
 *   step also keeps each of those results as its own entry, with the same `engineResult` object.
 *   It is dropped only when every one of its results is such an entry. A death save that ended
 *   the fight is never kept entry by entry, so there `npcTurns` stays, without its rows.
 */
export function dmFacingResolvedActions(
  entries: readonly Record<string, unknown>[],
  roster: readonly EngineRosterEntry[] = [],
): Record<string, unknown>[] {
  const retainedNpcResults = new Set<unknown>();
  for (const entry of entries) {
    if (entry.actorIsPlayer === false && isRecord(entry.engineResult)) {
      retainedNpcResults.add(entry.engineResult);
    }
  }
  const isRetained = (result: unknown): boolean =>
    isRecord(result) &&
    isRecord(result.engineResult) &&
    retainedNpcResults.has(result.engineResult);
  return entries.map((entry) => {
    const mapped = dmFacingResolvedAction(entry, roster);
    if (!isRecord(mapped.engineResult)) return mapped;
    const { engineRows: _rows, npcTurns, ...engineResult } = mapped.engineResult;
    if (!isRecord(npcTurns) || !Array.isArray(npcTurns.results)) {
      return {
        ...mapped,
        engineResult: npcTurns === undefined ? engineResult : { ...engineResult, npcTurns },
      };
    }
    if (npcTurns.results.every(isRetained)) return { ...mapped, engineResult };
    const { engineRows: _batchRows, ...batch } = npcTurns;
    return { ...mapped, engineResult: { ...engineResult, npcTurns: batch } };
  });
}
