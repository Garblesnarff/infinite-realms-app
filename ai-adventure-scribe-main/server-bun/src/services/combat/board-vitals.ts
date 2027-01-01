import { vitalStateOf } from './vital-state.js';
import {
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
} from '../../../../db/schema/index.js';
import { eq } from '../../../../node_modules/drizzle-orm/index.js';

import type { db as Database } from '../../../../db/client.js';
import type { TacticalMap } from '../../tactical/types.js';

/**
 * Tells a board that was just read who on it is dead (#2253).
 *
 * The participant row owns life and death. A kill never touches the board, so the board asks each
 * time it is read, and the answer replaces whatever `isLiving` an earlier save left in the row: a
 * healed creature is living again with no extra step. Only `dead` counts. A hero who makes death
 * saves, a stable creature and a knocked-out one are living, and so is one that fled or yielded.
 * An entity with no participant row (a thing the DM placed) keeps what it was placed with.
 */
export async function markDeadOnBoard(
  map: TacticalMap,
  transaction?: Pick<typeof Database, 'select'>,
): Promise<void> {
  // Loaded here, as `consumeTacticalMapContext` does: the client throws at import with no database.
  const reader = transaction ?? (await import('../../../../db/client.js')).db;
  const rows = await reader
    .select({
      id: combatParticipants.id,
      participantType: combatParticipants.participantType,
      maxHp: combatParticipants.maxHp,
      status: combatParticipantStatus,
    })
    .from(combatParticipants)
    .innerJoin(combatEncounters, eq(combatEncounters.id, combatParticipants.encounterId))
    .leftJoin(
      combatParticipantStatus,
      eq(combatParticipantStatus.participantId, combatParticipants.id),
    )
    .where(eq(combatEncounters.sessionId, map.sessionId));
  const participants = new Map(rows.map((row) => [row.id, row]));
  for (const entity of map.entities) {
    const participant = participants.get(entity.id);
    if (!participant) continue;
    if (vitalStateOf(participant) === 'dead') entity.isLiving = false;
    else delete entity.isLiving;
  }
}
