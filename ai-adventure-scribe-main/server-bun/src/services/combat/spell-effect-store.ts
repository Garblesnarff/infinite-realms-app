/**
 * The live spell effects of one fight (#2271): who cast what, on whom, against which DC, until when.
 * They stand beside the other turn flags in `game_sessions.session_state`; `combat-turn-flags.ts`
 * keeps the key across a client's write and drops it with the fight. A real condition is also a row
 * in `combat_participant_conditions`, and the effect holds the id of that row.
 */
import { eq, sql, type SQL } from 'drizzle-orm';

import { combatEncounters, gameSessions } from '../../../../db/schema/index';

import type { CommandWord } from '../../../../shared/fight-effects.js';

export const SPELL_EFFECTS_KEY = 'spellEffects';

export interface EffectTarget {
  id: string;
  /** Rows in `combat_participant_conditions` that this effect wrote. */
  conditionIds: string[];
  /** Movement that the creature had left when its speed became 0. */
  movementHeld?: number;
}

export interface LiveSpellEffect {
  id: string;
  spellId: string;
  casterId: string;
  /** The hero who concentrates. Null when the spell needs no concentration. */
  concentratorId: string | null;
  saveDc: number;
  /** It ends at the start of the caster's turn in this round. */
  lastRound: number;
  option?: CommandWord;
  targets: EffectTarget[];
  /** The spell holds the ground of an area, so it lasts with nobody in it. */
  holdsArea?: true;
}

/** A sentence for the player that no action row has carried yet. */
export interface SpellLine {
  id: string;
  text: string;
}

export interface SpellEffectState {
  encounterId: string;
  effects: LiveSpellEffect[];
  lines: SpellLine[];
  /** Creatures that stood up this turn, so half their movement is gone. */
  stoodUp: string[];
}

const emptyState = (encounterId: string): SpellEffectState => ({
  encounterId,
  effects: [],
  lines: [],
  stoodUp: [],
});

/** The effects of this fight in a session state that is read already. */
export function spellEffectsIn(sessionState: unknown, encounterId: string): SpellEffectState {
  const stored = (sessionState as Record<string, unknown> | null | undefined)?.[
    SPELL_EFFECTS_KEY
  ] as Partial<SpellEffectState> | undefined;
  if (stored?.encounterId !== encounterId) return emptyState(encounterId);
  return {
    encounterId,
    effects: Array.isArray(stored.effects) ? stored.effects : [],
    lines: Array.isArray(stored.lines) ? stored.lines : [],
    stoodUp: Array.isArray(stored.stoodUp) ? stored.stoodUp : [],
  };
}

const sessionOfEncounter = (encounterId: string): SQL =>
  sql`(SELECT ${combatEncounters.sessionId} FROM ${combatEncounters} WHERE ${combatEncounters.id} = ${encounterId})`;

export async function readSpellEffects(encounterId: string): Promise<SpellEffectState> {
  const { db } = await import('../../../../db/client');
  const [row] = await db
    .select({ stored: sql<unknown>`${gameSessions.sessionState} -> ${SPELL_EFFECTS_KEY}::text` })
    .from(gameSessions)
    .where(eq(gameSessions.id, sessionOfEncounter(encounterId)))
    .limit(1);
  return spellEffectsIn({ [SPELL_EFFECTS_KEY]: row?.stored }, encounterId);
}

/** Callers hold the encounter row in a transaction, so a read and this write are one step. */
export async function writeSpellEffects(state: SpellEffectState): Promise<void> {
  const { db } = await import('../../../../db/client');
  await db
    .update(gameSessions)
    .set({
      sessionState: sql`jsonb_set(COALESCE(${gameSessions.sessionState}, '{}'::jsonb), ${`{${SPELL_EFFECTS_KEY}}`}::text[], ${JSON.stringify(state)}::text::jsonb, true)`,
      updatedAt: new Date(),
    })
    .where(eq(gameSessions.id, sessionOfEncounter(state.encounterId)));
}

/**
 * What the spells did during an action, in the row of that action: on the attack or the last target of
 * a cast, or as notes of the turn that ended.
 */
export function withSpellLines(result: unknown, lines: readonly SpellLine[]): unknown {
  if (!lines.length || !result || typeof result !== 'object') return result;
  const said = lines.map(({ text }) => text).join(' ');
  const add = <T extends { featureLine?: string }>(one: T): T => ({
    ...one,
    featureLine: [one.featureLine, said].filter(Boolean).join(' '),
  });
  const { results } = result as { results?: Array<{ featureLine?: string }> };
  if (results?.length)
    return { ...result, results: [...results.slice(0, -1), add(results.at(-1)!)] };
  if (typeof (result as { hit?: unknown }).hit === 'boolean') return add(result);
  return withTurnNotes(result, lines);
}

/** What the spells did when the turn passed on, as sentences of their own in the row. */
export const withTurnNotes = (result: unknown, lines: readonly SpellLine[]): unknown =>
  lines.length && result && typeof result === 'object'
    ? { ...result, turnNotes: lines.map(({ text }) => text) }
    : result;

/** Take the sentences that wait for the transcript. A second taker gets none. */
export async function takeSpellLines(encounterId: string): Promise<SpellLine[]> {
  const state = await readSpellEffects(encounterId);
  if (state.lines.length) await writeSpellEffects({ ...state, lines: [] });
  return state.lines;
}
