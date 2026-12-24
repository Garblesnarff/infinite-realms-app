/**
 * Memory rows against engine facts (#2177): which NPCs of a playthrough the ledger holds as
 * dead, and how a memory that says otherwise is marked and left out of every read.
 */
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import { contradictsLedgerDeath, withoutRevivingSentences } from './narrative/ledger-death-rule.js';
import { getOwnershipCondition } from './session/session-authorization.js';
import { db } from '../../../db/client';
import { gameSessions, narrativeFacts, npcs, type NewMemory } from '../../../db/schema/index';
import { logger } from '../lib/logger.js';

/** Metadata key on a row that was saved but contradicts the engine. No read returns it. */
export const SUPERSEDED_KEY = 'superseded_by_engine';

/** Rows the engine writes itself state the fact; no prose rule applies to them. */
const isEngineRow = (metadata: unknown): boolean =>
  (metadata as { source?: unknown } | null | undefined)?.source === 'engine';

export interface LedgerPeople {
  dead: string[];
  /** Cast and ledger names of the campaign: a shared first name is not enough to hide a row. */
  known: string[];
}

const NOBODY: LedgerPeople = { dead: [], known: [] };

/**
 * Names the engine killed anywhere in this session's playthrough (one character in one
 * campaign, the scope memories are read over). Fails open: a ledger read error hides nothing.
 */
export async function ledgerPeople(sessionId: string, userId: string): Promise<LedgerPeople> {
  try {
    const [session] = await db
      .select({ campaignId: gameSessions.campaignId, characterId: gameSessions.characterId })
      .from(gameSessions)
      .where(and(eq(gameSessions.id, sessionId), getOwnershipCondition(userId)));
    if (!session) return NOBODY;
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
    if (rows.length === 0) return NOBODY;
    const inLedger = await db
      .selectDistinct({ name: narrativeFacts.subjectName })
      .from(narrativeFacts)
      .where(and(sameStory, eq(narrativeFacts.subjectType, 'npc')));
    const cast = session.campaignId
      ? await db
          .select({ name: npcs.name })
          .from(npcs)
          .where(eq(npcs.campaignId, session.campaignId))
      : [];
    return {
      dead: rows.map((row) => row.name),
      known: [...inLedger, ...cast].map((row) => row.name),
    };
  } catch (error) {
    logger.warn({
      msg: 'MEMORY_LEDGER_CHECK_FAILED',
      sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
    return NOBODY;
  }
}

/** Whether a stored memory row must not be shown or recalled. */
export function isSupersededMemory(
  row: { content?: string | null; metadata?: unknown },
  people: LedgerPeople,
): boolean {
  if ((row.metadata as Record<string, unknown> | null | undefined)?.[SUPERSEDED_KEY]) return true;
  return (
    !isEngineRow(row.metadata) &&
    contradictsLedgerDeath(row.content ?? '', people.dead, people.known)
  );
}

/**
 * The rows to insert, with any that contradicts an engine death marked as superseded. A
 * periodic summary is a paragraph about many things, so only its reviving sentences are cut.
 */
export async function markContradictingMemories(
  records: NewMemory[],
  userId: string,
): Promise<NewMemory[]> {
  const peopleBySession = new Map<string, LedgerPeople>();
  const marked: NewMemory[] = [];
  for (const record of records) {
    const sessionId = record.sessionId;
    if (!sessionId || isEngineRow(record.metadata)) {
      marked.push(record);
      continue;
    }
    if (!peopleBySession.has(sessionId)) {
      peopleBySession.set(sessionId, await ledgerPeople(sessionId, userId));
    }
    const { dead, known } = peopleBySession.get(sessionId)!;
    if (record.memoryType === 'campaign_summary') {
      const content = withoutRevivingSentences(record.content, dead, known);
      if (content) {
        marked.push({ ...record, content });
        continue;
      }
    } else if (!contradictsLedgerDeath(record.content, dead, known)) {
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
