/**
 * Memory rows against engine facts (#2177): which NPCs of a playthrough the ledger holds as
 * dead, and how a memory that says otherwise is marked and left out of every read.
 */
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import { contradictsLedgerDeath, withoutRevivingSentences } from './narrative/ledger-death-rule.js';
import { getOwnershipCondition } from './session/session-authorization.js';
import { db } from '../../../db/client';
import { gameSessions, narrativeFacts, type NewMemory } from '../../../db/schema/index';
import { logger } from '../lib/logger.js';

/** Metadata key on a row that was saved but contradicts the engine. No read returns it. */
export const SUPERSEDED_KEY = 'superseded_by_engine';

/** Rows the engine writes itself state the fact; no prose rule applies to them. */
const isEngineRow = (metadata: unknown): boolean =>
  (metadata as { source?: unknown } | null | undefined)?.source === 'engine';

/**
 * Names the engine killed anywhere in this session's playthrough (one character in one
 * campaign, the scope memories are read over). Fails open: a ledger read error hides nothing.
 */
export async function ledgerDeadNames(sessionId: string, userId: string): Promise<string[]> {
  try {
    const [session] = await db
      .select({ campaignId: gameSessions.campaignId, characterId: gameSessions.characterId })
      .from(gameSessions)
      .where(and(eq(gameSessions.id, sessionId), getOwnershipCondition(userId)));
    if (!session) return [];
    const sameStory =
      session.campaignId && session.characterId
        ? inArray(
            narrativeFacts.sessionId,
            db
              .select({ id: gameSessions.id })
              .from(gameSessions)
              .where(
                and(
                  eq(gameSessions.campaignId, session.campaignId),
                  eq(gameSessions.characterId, session.characterId),
                  getOwnershipCondition(userId),
                ),
              ),
          )
        : eq(narrativeFacts.sessionId, sessionId);
    const rows = await db
      .select({ name: narrativeFacts.subjectName })
      .from(narrativeFacts)
      .where(
        and(
          sameStory,
          eq(narrativeFacts.subjectType, 'npc'),
          eq(narrativeFacts.predicate, 'status'),
          eq(narrativeFacts.source, 'engine'),
          isNull(narrativeFacts.invalidatedAt),
          sql`${narrativeFacts.value}->>'state' = 'dead'`,
        ),
      );
    return rows.map((row) => row.name);
  } catch (error) {
    logger.warn({
      msg: 'MEMORY_LEDGER_CHECK_FAILED',
      sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

/** Whether a stored memory row must not be shown or recalled. */
export function isSupersededMemory(
  row: { content?: string | null; metadata?: unknown },
  deadNames: readonly string[],
): boolean {
  if ((row.metadata as Record<string, unknown> | null | undefined)?.[SUPERSEDED_KEY]) return true;
  return !isEngineRow(row.metadata) && contradictsLedgerDeath(row.content ?? '', deadNames);
}

/**
 * The rows to insert, with any that contradicts an engine death marked as superseded. A
 * periodic summary is a paragraph about many things, so only its reviving sentences are cut.
 */
export async function markContradictingMemories(
  records: NewMemory[],
  userId: string,
): Promise<NewMemory[]> {
  const deadBySession = new Map<string, string[]>();
  const marked: NewMemory[] = [];
  for (const record of records) {
    const sessionId = record.sessionId;
    if (!sessionId || isEngineRow(record.metadata)) {
      marked.push(record);
      continue;
    }
    if (!deadBySession.has(sessionId)) {
      deadBySession.set(sessionId, await ledgerDeadNames(sessionId, userId));
    }
    const dead = deadBySession.get(sessionId)!;
    if (record.memoryType === 'campaign_summary') {
      const content = withoutRevivingSentences(record.content, dead);
      if (content) {
        marked.push({ ...record, content });
        continue;
      }
    } else if (!contradictsLedgerDeath(record.content, dead)) {
      marked.push(record);
      continue;
    }
    logger.info({ msg: 'MEMORY_SUPERSEDED_BY_LEDGER', sessionId, type: record.type });
    marked.push({
      ...record,
      metadata: {
        ...((record.metadata as Record<string, unknown> | null | undefined) ?? {}),
        [SUPERSEDED_KEY]: 'npc_dead',
      },
    });
  }
  return marked;
}
