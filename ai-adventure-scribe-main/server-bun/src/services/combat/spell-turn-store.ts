/**
 * What a hero has cast this turn, for the bonus-action spell rule (#2271). It is kept beside the
 * other turn flags in `game_sessions.session_state`, with its encounter and turn, so an older entry
 * never counts. `combat-turn-flags.ts` keeps the key across a client's write and drops it with the fight.
 */
import { eq, sql } from 'drizzle-orm';

import { spellTurnMark, type SpellsThisTurn } from './spell-turn-rule.js';
import { combatEncounters, gameSessions } from '../../../../db/schema/index';

import type { Spell } from '../../data/spellData.js';

export const SPELL_TURN_KEY = 'spellsThisTurn';

export async function readSpellsThisTurn(
  encounterId: string,
  participantId: string,
): Promise<SpellsThisTurn> {
  const { db } = await import('../../../../db/client');
  const [row] = await db
    .select({
      entry: sql<
        (Partial<SpellsThisTurn> & { encounterId?: string; turn?: string }) | null
      >`${gameSessions.sessionState} -> ${SPELL_TURN_KEY}::text -> ${participantId}::text`,
      round: combatEncounters.currentRound,
      order: combatEncounters.currentTurnOrder,
    })
    .from(combatEncounters)
    .innerJoin(gameSessions, eq(combatEncounters.sessionId, gameSessions.id))
    .where(eq(combatEncounters.id, encounterId))
    .limit(1);
  const entry = row?.entry;
  const live = entry?.encounterId === encounterId && entry.turn === `${row.round}:${row.order}`;
  return {
    bonusAction: live && entry.bonusAction === true,
    action: live && entry.action === true,
  };
}

/** Remember a cast that landed, for the rest of this turn. */
export async function markSpellThisTurn(
  encounterId: string,
  participantId: string,
  spell: Spell,
  asBonusAction: boolean,
): Promise<void> {
  const mark = spellTurnMark(spell, asBonusAction);
  if (!mark) return;
  const cast = { ...(await readSpellsThisTurn(encounterId, participantId)), [mark]: true };
  const { db } = await import('../../../../db/client');
  await db
    .update(gameSessions)
    .set({
      sessionState: sql`jsonb_set(COALESCE(${gameSessions.sessionState}, '{}'::jsonb), ${`{${SPELL_TURN_KEY}}`}::text[],
        COALESCE(${gameSessions.sessionState} -> ${SPELL_TURN_KEY}::text, '{}'::jsonb) || jsonb_build_object(${participantId}::text,
          (SELECT jsonb_build_object('encounterId', ${combatEncounters.id}::text,
              'turn', ${combatEncounters.currentRound}::text || ':' || ${combatEncounters.currentTurnOrder}::text,
              'bonusAction', ${cast.bonusAction}::boolean, 'action', ${cast.action}::boolean)
            FROM ${combatEncounters} WHERE ${combatEncounters.id} = ${encounterId})), true)`,
      updatedAt: new Date(),
    })
    .where(
      eq(
        gameSessions.id,
        sql`(SELECT ${combatEncounters.sessionId} FROM ${combatEncounters} WHERE ${combatEncounters.id} = ${encounterId})`,
      ),
    );
}
