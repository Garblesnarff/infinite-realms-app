/**
 * Memory rows against engine facts (#2177): the NPCs the ledger holds as dead and the purse the
 * engine counts. A memory that says otherwise is marked and left out of every read.
 */
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import { withoutRevivingSentences } from './narrative/ledger-death-rule.js';
import { withoutPurseSentences } from './narrative/purse-rule.js';
import { getOwnershipCondition } from './session/session-authorization.js';
import { db } from '../../../db/client';
import {
  characters,
  gameSessions,
  narrativeFacts,
  npcs,
  type NewMemory,
} from '../../../db/schema/index';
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

export interface EngineFacts {
  deadNames: string[];
  knownNames: string[];
  heroNames: string[];
}

/** The engine facts a memory of this session is held against. Fails open like the ledger read. */
export async function loadEngineFacts(sessionId: string, userId: string): Promise<EngineFacts> {
  const { dead: deadNames, known: knownNames } = await ledgerPeople(sessionId, userId);
  try {
    const rows = await db
      .select({ name: characters.name })
      .from(gameSessions)
      .innerJoin(characters, eq(characters.id, gameSessions.characterId))
      .where(and(eq(gameSessions.id, sessionId), eq(characters.userId, userId)));
    return { deadNames, knownNames, heroNames: rows.map((row) => row.name) };
  } catch (error) {
    logger.warn({
      msg: 'MEMORY_HERO_NAME_FAILED',
      sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
    return { deadNames, knownNames, heroNames: [] };
  }
}

/** The text with every sentence an engine fact overrules taken out. */
const overruledRemoved = (content: string, facts: EngineFacts): string =>
  withoutPurseSentences(
    withoutRevivingSentences(content, facts.deadNames, facts.knownNames),
    facts.heroNames,
  );

type StoredMemory = { content?: string | null; metadata?: unknown; memoryType?: string | null };

/** The similarity leg returns no memory_type, so the extractor's metadata is read as well. */
const isSummary = (row: StoredMemory): boolean =>
  row.memoryType === 'campaign_summary' ||
  (row.metadata as { source?: unknown } | null | undefined)?.source === 'periodic_summary';

/**
 * The stored rows as they may be shown or recalled. A row an engine fact overrules is left
 * out; a summary is returned without its overruled sentences, as a new one is written.
 */
export function readableMemories<T extends StoredMemory>(rows: T[], facts: EngineFacts): T[] {
  return rows.flatMap((row) => {
    if ((row.metadata as Record<string, unknown> | null | undefined)?.[SUPERSEDED_KEY]) return [];
    if (isEngineRow(row.metadata)) return [row];
    const content = row.content ?? '';
    const kept = overruledRemoved(content, facts);
    if (kept === content) return [row];
    return isSummary(row) && kept ? [{ ...row, content: kept }] : [];
  });
}

/**
 * The rows to insert, with any an engine fact overrules marked as superseded. A periodic
 * summary is a paragraph about many things, so only its overruled sentences are cut.
 */
export async function markContradictingMemories(
  records: NewMemory[],
  userId: string,
): Promise<NewMemory[]> {
  const factsBySession = new Map<string, EngineFacts>();
  const marked: NewMemory[] = [];
  for (const record of records) {
    const sessionId = record.sessionId;
    if (!sessionId || isEngineRow(record.metadata)) {
      marked.push(record);
      continue;
    }
    if (!factsBySession.has(sessionId)) {
      factsBySession.set(sessionId, await loadEngineFacts(sessionId, userId));
    }
    const content = overruledRemoved(record.content, factsBySession.get(sessionId)!);
    if (content === record.content) {
      marked.push(record);
      continue;
    }
    if (record.memoryType === 'campaign_summary' && content) {
      marked.push({ ...record, content });
      continue;
    }
    logger.info({ msg: 'MEMORY_SUPERSEDED_BY_ENGINE', sessionId, type: record.type });
    marked.push({
      ...record,
      metadata: {
        ...((record.metadata as Record<string, unknown> | null | undefined) ?? {}),
        [SUPERSEDED_KEY]: true,
      },
    });
  }
  return marked;
}
