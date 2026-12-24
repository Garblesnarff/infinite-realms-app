import type { LocalNotice } from '@/hooks/ai/types';
import type { AIResponse } from '@/services/ai-service';
import type { CombatEngineBlock } from '@/utils/combat-engine-blocks';

/** What the DM's declaration still owes once the turn is told. */
export interface UntoldTurnRemainder {
  combatTransition?: 'end';
  combatExits?: AIResponse['combat_exits'];
  /** Lines the turn had for the player that its reply would have carried. */
  notices: LocalNotice[];
}

/**
 * #2160: a turn the engine has resolved and the DM has not told yet. It holds what the narration
 * request needs, so a retry asks for the telling again and never for the action. In memory only:
 * a reload drops it.
 */
export interface UntoldTurn {
  sessionId: string;
  /** The engine's lines, in the order the player reads them. */
  blocks: CombatEngineBlock[];
  remainder?: UntoldTurnRemainder;
  /** The lines are a saved row of their own, so the telling must not carry them again. */
  linesSaved: boolean;
  /** The last row the telling tells, kept so that a retry stands with its own turn (#2234). */
  tellsThroughRowId?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  retell: (signal?: AbortSignal) => Promise<any>;
}

let held: UntoldTurn | null = null;
const listeners = new Set<() => void>();

/** Held from the moment the engine is done, because a timed-out turn never sees the failure. */
export function holdUntoldTurn(turn: UntoldTurn | null): void {
  held = turn;
  listeners.forEach((listener) => listener());
}

export function subscribeUntoldTurn(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function untoldTurnFor(sessionId: string): UntoldTurn | null {
  return held?.sessionId === sessionId ? held : null;
}

export const untoldTurnLines = (turn: UntoldTurn): string[] =>
  turn.blocks.flatMap((block) => block.lines).filter(Boolean);

/** The telling without the engine lines that lead it (`prependCombatEngineTranscript`). */
export function withoutUntoldLines(turn: UntoldTurn, text: string): string {
  const lines = untoldTurnLines(turn).join('\n\n');
  return lines && text.startsWith(lines) ? text.slice(lines.length).trimStart() : text;
}
