/**
 * The memory rows the engine writes when a fight ends (#2177): one for the ending and one for
 * each named person who died. The Journal and the DM read memory rows, and until these the
 * only rows about a fight came from the DM's prose.
 */
import { eq } from 'drizzle-orm';

import { db } from '../../../../db/client';
import { gameSessions, type NewMemory } from '../../../../db/schema/index';
import { deadPersonSpellings } from '../../../../shared/dead-person-spellings.js';
import { logger } from '../../lib/logger.js';
import { MemoryService } from '../memory-service.js';

import type { CombatEndReason } from '../../types/combat.js';

const ENDINGS: Record<CombatEndReason, string> = {
  last_hostile_defeated: 'A fight ended: the party won.',
  party_defeated: 'A fight ended: the party was defeated.',
  player_down_stable: 'A fight ended: the hero fell and lived.',
  player_surrendered: 'A fight ended: the party surrendered.',
  abandoned: 'A fight ended: the party broke it off.',
  dm_ended_scene: 'A fight ended before it was decided.',
  ended_by_request: 'A fight ended before it was decided.',
  ended_idle: 'A fight ended before it was decided.',
};

/** Never throws: an ending must finish even when the memory write does not. */
export async function recordCombatEndMemories(params: {
  sessionId: string;
  userId: string;
  encounterId: string;
  reason: CombatEndReason;
  deadNames: string[];
}): Promise<void> {
  const { sessionId, userId, encounterId, reason, deadNames } = params;
  try {
    const [session] = await db
      .select({ campaignId: gameSessions.campaignId })
      .from(gameSessions)
      .where(eq(gameSessions.id, sessionId));
    const row = (type: string, content: string, importance: number): NewMemory => ({
      sessionId,
      campaignId: session?.campaignId,
      type,
      content,
      importance,
      metadata: { source: 'engine', encounterId },
    });
    const deaths = deadNames.length ? ` ${deadNames.map((name) => `${name} died.`).join(' ')}` : '';
    await MemoryService.insert(
      [
        row('plot_point', `${ENDINGS[reason]}${deaths}`, 7),
        // People lists a person; a numbered goblin belongs to the ending line only.
        ...deadNames
          .filter((name) => deadPersonSpellings(name).length > 0)
          .map((name) => row('npc', `${name} has died.`, 9)),
      ],
      userId,
    );
  } catch (error) {
    logger.warn({
      msg: 'COMBAT_END_MEMORY_WRITE_FAILED',
      encounterId,
      sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
