/**
 * The words a resolved mid-combat check carries: the Engine line the player reads and the DM
 * fact. Pure text, no database, so the target-number rule (#157) is testable on its own.
 */
import { DEFAULT_PARLEY_DC, type ResolvedCombatCheck } from './combat-check-rules.js';
import { hideCheckTargetNumbers } from '../../../../shared/show-target-numbers.js';

/**
 * The one-line engine fact the DM must honour, and the Engine line the player reads.
 *
 * The narration restates this rather than inventing an outcome — the same contract #2396 gives
 * save results. A parley deliberately stops at "it holds its next action": the engine
 * records a parley, never a surrender, because a surrender is a disposition change the creature
 * stat block did not author and the DM did not grant.
 */
export function describeOutcome(params: {
  resolution: ResolvedCombatCheck;
  consequence: string;
  actorLabel: string;
  targetLabel: string | null;
  parleyDc?: number;
  showTargetNumbers: boolean;
}): { engineLine: string; dmEngineLine: string; dmFact: string; result?: string } {
  const { resolution, consequence, actorLabel, targetLabel, parleyDc, showTargetNumbers } = params;
  const targetPart = targetLabel ? targetLabel : 'the room';
  // `resolution.line` already ends in the one outcome word ("— success" / "— failure"); what
  // follows is only the consequence, so the word is never said twice.
  const engineLine = resolution.success
    ? consequence
      ? `${resolution.line}, ${consequence}`
      : resolution.line
    : resolution.kind === 'shove' && targetLabel
      ? `${resolution.line}, nothing changes: ${targetLabel} does not move`
      : `${resolution.line}, nothing changes`;
  const isParley = resolution.kind === 'persuade' || resolution.kind === 'intimidate';
  // The DM repeats the numbers it is told, so its copy of the line loses the DC or passive
  // Perception when target numbers are off. The player's own Engine line keeps it here, and the
  // client hides it on display (#157).
  const dmEngineLine = showTargetNumbers ? engineLine : hideCheckTargetNumbers(engineLine);
  // A parley fact may only assert the stand-down on a SUCCESS. Emitting the PARLEY clause for a
  // failed roll would tell the DM the creature held its action while the engine line beside it
  // says the check failed — the fabricated-outcome shape #2396 exists to prevent.
  const parleyClause = resolution.success
    ? `PARLEY: ${targetPart} holds its next action and does not attack. It has NOT surrendered and does not drop its weapon — narrate a stand-down, not a yielding. `
    : `The ${resolution.definition.skill} check FAILED: ${targetPart} does not stand down and still attacks this round. Narrate no stand-down and no surrender. `;
  const dmFact = isParley
    ? `${actorLabel} ${resolution.definition.skill} check ${resolution.actor.total}` +
      `${showTargetNumbers ? ` against DC ${parleyDc ?? DEFAULT_PARLEY_DC}` : ''}: ${resolution.success ? 'success' : 'failure'}. ${parleyClause}` +
      `Tell this result; never invent a surrender or a recruitment.`
    : `${actorLabel} ${resolution.definition.label}: ${dmEngineLine}. ` +
      `Tell this result; never contradict it.`;
  // A Search has no difficulty to beat, so it has no outcome to tell.
  if (resolution.opposedBy === null) return { engineLine, dmEngineLine, dmFact };
  // The narration contract says the same outcome as the line, without the roll (#2236).
  const result =
    (resolution.success ? 'success' : 'failure') + engineLine.slice(resolution.line.length);
  return { engineLine, dmEngineLine, dmFact, result };
}
