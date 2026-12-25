/**
 * Marks for one coming attack roll (#2271, 2014 SRD 5.1): Guiding Bolt gives advantage to the next
 * attack against its target, Vicious Mockery gives disadvantage to the next attack that its target
 * makes. A mark ends when that attack is rolled, or at the end of a next turn. It is kept beside the
 * other turn flags in `game_sessions.session_state`; `combat-turn-flags.ts` keeps the key across a
 * client's write and drops it with the fight.
 */
import { eq, sql, type SQL } from 'drizzle-orm';

import { combatEncounters, combatParticipants, gameSessions } from '../../../../db/schema/index';

export const NEXT_ATTACK_KEY = 'nextAttackMarks';

/** `against`: attacks on the creature have advantage. `by`: the creature's attack has disadvantage. */
type MarkSide = 'against' | 'by';

export interface NextAttackMarks {
  /** The spell that gives advantage against the target, or null. */
  advantage: string | null;
  /** The spell that gives the attacker disadvantage, or null. */
  disadvantage: string | null;
}

const markKey = (side: MarkSide, participantId: string): string => `${side}:${participantId}`;

const sessionOfEncounter = (encounterId: string): SQL =>
  sql`(SELECT ${combatEncounters.sessionId} FROM ${combatEncounters} WHERE ${combatEncounters.id} = ${encounterId})`;

/** Mark a creature until the end of the next turn of `untilTurnOf`. */
export async function markNextAttack(input: {
  encounterId: string;
  side: MarkSide;
  participantId: string;
  spellName: string;
  untilTurnOf: string;
}): Promise<void> {
  const { encounterId, side, participantId, spellName, untilTurnOf } = input;
  const { db } = await import('../../../../db/client');
  await db
    .update(gameSessions)
    .set({
      sessionState: sql`jsonb_set(COALESCE(${gameSessions.sessionState}, '{}'::jsonb), ${`{${NEXT_ATTACK_KEY}}`}::text[],
        COALESCE(${gameSessions.sessionState} -> ${NEXT_ATTACK_KEY}::text, '{}'::jsonb) || jsonb_build_object(
          ${markKey(side, participantId)}::text,
          (SELECT jsonb_build_object('encounterId', ${combatEncounters.id}::text, 'spell', ${spellName}::text,
              'order', ${combatParticipants.turnOrder},
              'round', ${combatEncounters.currentRound}
                + CASE WHEN ${combatParticipants.turnOrder} > ${combatEncounters.currentTurnOrder} THEN 0 ELSE 1 END)
            FROM ${combatEncounters} INNER JOIN ${combatParticipants}
              ON ${combatParticipants.id} = ${untilTurnOf} AND ${combatParticipants.encounterId} = ${combatEncounters.id}
            WHERE ${combatEncounters.id} = ${encounterId})), true)`,
      updatedAt: new Date(),
    })
    .where(eq(gameSessions.id, sessionOfEncounter(encounterId)));
}

type StoredMark = { encounterId?: string; spell?: string; round?: number; order?: number };

export async function readNextAttackMarks(
  encounterId: string,
  attackerId: string,
  targetId: string,
): Promise<NextAttackMarks> {
  const { db } = await import('../../../../db/client');
  const [row] = await db
    .select({
      marks: sql<Record<
        string,
        StoredMark
      > | null>`${gameSessions.sessionState} -> ${NEXT_ATTACK_KEY}::text`,
      round: combatEncounters.currentRound,
      order: combatEncounters.currentTurnOrder,
    })
    .from(combatEncounters)
    .innerJoin(gameSessions, eq(combatEncounters.sessionId, gameSessions.id))
    .where(eq(combatEncounters.id, encounterId))
    .limit(1);
  const live = (side: MarkSide, participantId: string): string | null => {
    const mark = row?.marks?.[markKey(side, participantId)];
    if (!mark || mark.encounterId !== encounterId) return null;
    const last = mark.round ?? 0;
    const stands = row.round < last || (row.round === last && row.order <= (mark.order ?? -1));
    return stands ? (mark.spell ?? null) : null;
  };
  return { advantage: live('against', targetId), disadvantage: live('by', attackerId) };
}

/** The attack was rolled: the marks that it used are gone, hit or miss. */
export async function clearNextAttackMarks(
  encounterId: string,
  attackerId: string,
  targetId: string,
): Promise<void> {
  const { db } = await import('../../../../db/client');
  await db
    .update(gameSessions)
    .set({
      sessionState: sql`COALESCE(${gameSessions.sessionState}, '{}'::jsonb)
        #- ARRAY[${NEXT_ATTACK_KEY}, ${markKey('against', targetId)}]::text[]
        #- ARRAY[${NEXT_ATTACK_KEY}, ${markKey('by', attackerId)}]::text[]`,
      updatedAt: new Date(),
    })
    .where(eq(gameSessions.id, sessionOfEncounter(encounterId)));
}
