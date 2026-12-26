import { and, asc, desc, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm';

import { CampaignService } from './campaign-service.js';
import {
  EmbeddingError,
  generateEmbedding,
  generateEmbeddingDetailed,
} from './embedding-service.js';
import {
  RECALL_BUDGET_MS,
  RECALL_EMBED_MAX_CHARS,
  recallWithBudget,
  rerankByQueryOverlap,
  rescueOverlapCandidates,
  shouldRunMatch,
  takeRecallSlot,
} from './memory-recall.js';
import { loadEngineFacts, markContradictingMemories, readableMemories } from './memory-truth.js';
import { getOwnershipCondition } from './session/session-authorization.js';
import { SessionService } from './session-service.js';
import { db } from '../../../db/client';
import { gameSessions, memories, type Memory, type NewMemory } from '../../../db/schema/index';
import { EMBEDDING_MODEL } from '../../../shared/embedding-limits.js';
import { alert } from '../lib/alerting.js';
import { NotFoundError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';

/** Wider importance pool the #353 candidate rescue picks from (see memory-recall.ts). */
const RESCUE_POOL_LIMIT = 40;

/**
 * Generate a memory's embedding and write it onto the row that already exists.
 *
 * Deliberately not awaited by `insert()`. The row is durable the moment the INSERT commits;
 * the vector is an enrichment, and a player's turn must not wait on Google to get its
 * confirmation. This is the same fire-and-forget contract as `alert()` in lib/alerting.ts:
 * it never throws into its caller and it never hands the caller a promise worth awaiting.
 *
 * The consequence is a race by design — for the few hundred milliseconds between the INSERT
 * and this UPDATE the row exists with a null embedding and cannot be matched by similarity.
 * That is the correct trade for a memory system that writes on every turn, and it is why the
 * failure case pages instead of passing silently: nine months of null embeddings (#1822) were
 * invisible precisely because nothing was told when a write produced no vector (#1816).
 *
 * `updatedAt` is left alone on purpose. The memory's content did not change; only the
 * system's index of it did, and bumping the timestamp would make an internal write look like
 * an edit to anything reading recency.
 */
/** Maximum total attempts for background memory embedding attachment (1 initial + 2 retries). */
export const ATTACH_EMBEDDING_MAX_ATTEMPTS = 3;
/** Fallback retry delay (ms) when 429 body carries no parsed retry hint. */
export const DEFAULT_ATTACH_RETRY_DELAY_MS = 2_000;
/** Ceiling cap (ms) on any single retry delay to prevent unbounded background waiting. */
export const MAX_ATTACH_RETRY_DELAY_MS = 10_000;

export interface AttachEmbeddingOptions {
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  maxAttempts?: number;
}

/**
 * Resolve the effective background attempt budget. The budget is never configurable past
 * ATTACH_EMBEDDING_MAX_ATTEMPTS: non-finite (Infinity/NaN), non-positive, or extreme inputs
 * fall back to (or are capped at) the default, so a misconfigured caller can never make
 * background retries unbounded.
 */
function resolveAttachAttempts(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw) || raw < 1) return ATTACH_EMBEDDING_MAX_ATTEMPTS;
  return Math.min(Math.floor(raw), ATTACH_EMBEDDING_MAX_ATTEMPTS);
}

export async function attachEmbedding(
  memoryId: string,
  content: string,
  sessionId?: string,
  options?: AttachEmbeddingOptions,
): Promise<void> {
  const maxAttempts = resolveAttachAttempts(options?.maxAttempts);
  const sleepFn =
    options?.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const signal = options?.signal;

  let attempt = 0;
  while (attempt < maxAttempts) {
    attempt++;

    if (signal?.aborted) {
      return;
    }

    try {
      const embedding = await generateEmbedding(content, 'RETRIEVAL_DOCUMENT', signal);
      await db.update(memories).set({ embedding }).where(eq(memories.id, memoryId));
      return;
    } catch (error) {
      if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
        return;
      }

      const is429 = error instanceof EmbeddingError && error.providerStatus === 429;
      if (!is429 || attempt >= maxAttempts) {
        alert('memory_embedding_failed', {
          sessionId,
          error: `memory=${memoryId} ${error instanceof Error ? error.message : String(error)}`,
        });
        return;
      }

      const delayFromError = error instanceof EmbeddingError ? error.retryDelayMs : null;
      const rawDelay =
        delayFromError != null && delayFromError > 0
          ? delayFromError
          : DEFAULT_ATTACH_RETRY_DELAY_MS;
      const delayMs = Math.min(rawDelay, MAX_ATTACH_RETRY_DELAY_MS);

      await sleepFn(delayMs);
    }
  }
}

/**
 * Embed a batch one row at a time rather than all at once: a 50-memory insert would
 * otherwise open 50 simultaneous connections to Google. Sequential is slower and nobody is
 * waiting on it. `attachEmbedding` never rejects, so neither does this.
 *
 * `takeUnit` counts each embedding before it starts. When it answers false, this row and the
 * rest of the batch stay saved without a vector.
 */
async function attachEmbeddingsInOrder(
  rows: Memory[],
  takeUnit?: () => Promise<boolean>,
): Promise<void> {
  for (const row of rows) {
    if (takeUnit && !(await takeUnit())) return;
    await attachEmbedding(row.id, row.content, row.sessionId ?? undefined);
  }
}

/**
 * Takes one background unit (`llm_system`) for one embedding. False when the day's units are
 * spent or cannot be counted. Never throws: nobody awaits the embedding of a saved memory.
 */
async function takeEmbeddingUnit(userId: string, plan: string): Promise<boolean> {
  try {
    const { AIUsageService } = await import('./ai-usage-service.js');
    const { allowed } = await AIUsageService.checkQuotaAndConsume({
      userId,
      plan,
      type: 'llm_system',
      units: 1,
    });
    if (!allowed) logger.warn({ msg: 'MEMORY_EMBEDDING_SKIPPED', userId, reason: 'quota' });
    return allowed;
  } catch (error) {
    logger.warn({
      msg: 'MEMORY_EMBEDDING_SKIPPED',
      userId,
      reason: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/** A memory row read back without its embedding, as `list()` returns it. */
type StoredMemory = Omit<Memory, 'embedding'>;

/**
 * The client marks the foundational memories it writes when a session opens with
 * `metadata.is_initial_memory` (#2386). Each session has one per (type, subcategory).
 */
const isInitialMemory = (record: NewMemory): boolean =>
  Boolean(record.sessionId) &&
  (record.metadata as { is_initial_memory?: unknown } | null | undefined)?.is_initial_memory ===
    true;

/**
 * A playthrough is one character in one campaign (the rule `GET /v1/sessions/:id/journal` uses).
 * Its memory read spans every session of that character, so session 2 recalls what happened in
 * session 1. The opening scene memories are written once per session, so only the current
 * session's set is returned. A session with no campaign or no character reads only itself.
 * Every session in the scope must also pass the caller's owner rule.
 */
function playthroughMemoryScope(
  session: { campaignId: string | null; characterId: string | null },
  sessionId: string,
  userId: string,
) {
  if (!session.campaignId || !session.characterId) return eq(memories.sessionId, sessionId);
  const sameStory = inArray(
    memories.sessionId,
    db
      .select({ id: gameSessions.id })
      .from(gameSessions)
      .where(
        and(
          eq(gameSessions.campaignId, session.campaignId),
          eq(gameSessions.characterId, session.characterId),
          // The session read above proved the caller owns this story. The subquery repeats the
          // owner rule so the scope does not rest only on how sessions were created (#1909).
          getOwnershipCondition(userId),
        ),
      ),
  );
  return and(
    sameStory,
    or(
      eq(memories.sessionId, sessionId),
      sql`${memories.metadata}->>'is_initial_memory' IS DISTINCT FROM 'true'`,
    ),
  )!;
}

export class MemoryService {
  static async list(
    sessionId: string,
    userId: string,
    options: {
      limit?: number;
      category?: string;
      recentSince?: Date;
      minNarrativeWeight?: number;
      top?: boolean;
      /** Only rows of these memory types, filtered in the query (#318). */
      types?: readonly string[];
    } = {},
  ) {
    const session = await SessionService.getSessionById(sessionId, userId);
    const conditions = [playthroughMemoryScope(session, sessionId, userId)];
    if (options.category)
      conditions.push(sql`${memories.metadata}->>'category' = ${options.category}`);
    if (options.recentSince) conditions.push(gte(memories.createdAt, options.recentSince));
    if (options.types) conditions.push(inArray(memories.type, [...options.types]));
    if (options.minNarrativeWeight) {
      conditions.push(gte(memories.narrativeWeight, options.minNarrativeWeight));
    }
    const rows = await db.query.memories.findMany({
      where: and(...conditions),
      // ⚡ Bolt: Explicitly exclude the heavy embedding column to prevent over-fetching (~3KB per row)
      // and reduce memory/network overhead for simple lists where similarity is not needed.
      columns: {
        embedding: false,
      },
      orderBy: options.top
        ? [desc(memories.importance), desc(memories.createdAt)]
        : [options.minNarrativeWeight ? asc(memories.createdAt) : desc(memories.createdAt)],
      limit: options.limit ?? 50,
    });
    // #2177: a row that an engine fact overrules is not shown to the player or the DM.
    const facts = await loadEngineFacts(sessionId, userId);
    return readableMemories(rows, facts);
  }

  /**
   * #846: extraction writes stamp every row with their job id (`metadata.jobId`).
   * A job whose execution was interrupted after the insert landed — a crash, or a
   * shutdown release that lost the completion race — is resumed or reclaimed, and
   * its executor asks this first so the same memories are never written twice.
   * Session-scoped: the caller owns the session, verified at job accept.
   */
  static async existsByExtractionJobId(jobId: string, sessionId: string): Promise<boolean> {
    const rows = await db
      .select({ id: memories.id })
      .from(memories)
      .where(and(eq(memories.sessionId, sessionId), sql`metadata ->> 'jobId' = ${jobId}`))
      .limit(1);
    return rows.length > 0;
  }

  /**
   * `countEmbeddings` is for a write that a client starts: each embedding then takes one
   * background unit of that plan. The server's own writes are bounded by the work that makes them.
   */
  static async insert(
    records: NewMemory[],
    userId: string,
    { countEmbeddings }: { countEmbeddings?: { plan: string } } = {},
  ) {
    if (records.length === 0) return [];

    // ⚡ Bolt: Batch ownership verification to avoid N+1 queries.
    // Instead of querying ownership for each record sequentially, we gather unique session
    // and campaign IDs and verify their ownership in parallel. Since records usually share
    // the same sessionId, this reduces queries from O(N) to O(1).
    const uniqueSessionIds = new Set<string>();
    const uniqueCampaignIds = new Set<string>();

    for (const record of records) {
      if (record.sessionId) {
        uniqueSessionIds.add(record.sessionId);
      } else if (record.campaignId) {
        uniqueCampaignIds.add(record.campaignId);
      } else {
        throw new NotFoundError('Memory parent', 'unknown');
      }
    }

    // Run verification for all unique IDs in parallel
    const sessionCampaigns = new Map<string, string | null>();
    await Promise.all([
      ...Array.from(uniqueSessionIds).map(async (sessionId) => {
        const session = await SessionService.getSessionById(sessionId, userId);
        sessionCampaigns.set(sessionId, session.campaignId);
      }),
      ...Array.from(uniqueCampaignIds).map(async (campaignId) => {
        const campaign = await CampaignService.getById(campaignId, userId);
        if (!campaign) {
          throw new NotFoundError('Memory parent', campaignId);
        }
      }),
    ]);

    // #2177: prose that an engine fact overrules is saved as superseded.
    // A memory of a session belongs to that session's campaign, whatever campaign it names.
    const checked = await markContradictingMemories(
      records.map((record) =>
        record.sessionId
          ? { ...record, campaignId: sessionCampaigns.get(record.sessionId) }
          : record,
      ),
      userId,
    );
    const { rows, fresh }: { rows: Array<Memory | StoredMemory>; fresh: Memory[] } = checked.some(
      isInitialMemory,
    )
      ? await MemoryService.insertInitialOnce(checked)
      : await db
          .insert(memories)
          .values(checked)
          .returning()
          .then((inserted) => ({ rows: inserted, fresh: inserted }));

    // The write is done; embedding happens after it and off the caller's clock. Explicitly
    // voided so it can never be awaited by accident and can never surface as an unhandled
    // rejection — see attachEmbedding above for why this is not a bug to be "fixed" by
    // awaiting it.
    void attachEmbeddingsInOrder(
      fresh,
      countEmbeddings && (() => takeEmbeddingUnit(userId, countEmbeddings.plan)),
    );

    return rows;
  }

  /**
   * #2386: a session has one set of opening memories. The game view can mount twice before the
   * first greeting lands, and each mount writes the set, so a record marked `is_initial_memory`
   * is skipped when the session already holds one of the same (type, subcategory) and that one
   * is returned in its place. Serialised on the session row like the once-per-session messages
   * in SessionMessageService.addMessages, so an overlapping write waits for the first to commit
   * and then sees it. `fresh` is what this call inserted, the only rows that need embedding.
   */
  private static async insertInitialOnce(
    records: NewMemory[],
  ): Promise<{ rows: Array<Memory | StoredMemory>; fresh: Memory[] }> {
    return db.transaction(async (tx) => {
      // In id order, so two batches that span the same sessions cannot lock them crosswise.
      const sessionIds = [...new Set(records.filter(isInitialMemory).map((r) => r.sessionId!))];
      for (const sessionId of sessionIds.sort()) {
        await tx
          .select({ id: gameSessions.id })
          .from(gameSessions)
          .where(eq(gameSessions.id, sessionId))
          .for('no key update');
      }

      const stored = new Map<NewMemory, StoredMemory>();
      for (const record of records.filter(isInitialMemory)) {
        const existing = await tx.query.memories.findFirst({
          where: and(
            eq(memories.sessionId, record.sessionId!),
            sql`${memories.metadata}->>'is_initial_memory' = 'true'`,
            record.type == null ? isNull(memories.type) : eq(memories.type, record.type),
            record.subcategory == null
              ? isNull(memories.subcategory)
              : eq(memories.subcategory, record.subcategory),
          ),
          columns: { embedding: false },
          orderBy: asc(memories.createdAt),
        });
        if (existing) stored.set(record, existing);
      }

      const toInsert = records.filter((record) => !stored.has(record));
      const fresh =
        toInsert.length > 0 ? await tx.insert(memories).values(toInsert).returning() : [];
      const freshRows = new Map(toInsert.map((record, index) => [record, fresh[index]!]));
      return {
        rows: records.map((record) => stored.get(record) ?? freshRows.get(record)!),
        fresh,
      };
    });
  }

  static async getById(memoryId: string, userId: string) {
    const memory = await db.query.memories.findFirst({
      where: eq(memories.id, memoryId),
      // ⚡ Bolt: Explicitly exclude the heavy embedding column to prevent over-fetching (~3KB per row)
      // and reduce memory/network overhead when fetching details of a memory.
      columns: {
        embedding: false,
      },
    });
    if (!memory) throw new NotFoundError('Memory', memoryId);
    try {
      await this.verifyRecordOwnership(memory, userId);
    } catch (error) {
      // Another user's memory reads as a missing one.
      if (error instanceof NotFoundError) throw new NotFoundError('Memory', memoryId);
      throw error;
    }
    return memory;
  }

  static async updateScores(
    memoryId: string,
    userId: string,
    updates: { importance?: number; narrativeWeight?: number },
  ): Promise<void> {
    await this.getById(memoryId, userId);
    await db
      .update(memories)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(memories.id, memoryId));
  }

  static async updateContent(memoryId: string, userId: string, content: string): Promise<void> {
    await this.getById(memoryId, userId);
    await db
      .update(memories)
      .set({ content, updatedAt: new Date() })
      .where(eq(memories.id, memoryId));
  }

  /**
   * DM recall: a few similar rows, then top-by-importance, deduped, same limit.
   * Embed + match are capped at {@link RECALL_BUDGET_MS}. Failure returns importance only.
   */
  static async recall(
    sessionId: string,
    userId: string,
    query: string,
    limit: number,
    plan: string,
  ) {
    await SessionService.getSessionById(sessionId, userId);
    const loadImportant = () => this.list(sessionId, userId, { limit, top: true });
    if (!query.trim()) {
      return loadImportant();
    }
    // 30 embeds per user per minute, and a cap for each day. Over a cap we still return importance,
    // and we never answer 402 or 429 — a DM turn must not fail because of recall.
    if (!takeRecallSlot(userId)) {
      logger.warn({ msg: 'MEMORY_RECALL_FALLBACK', sessionId, error: 'rate_limit' });
      logger.info({ msg: 'MEMORY_RECALL_MS', sessionId, ms: 0, fellBack: true });
      return loadImportant();
    }
    const started = Date.now();
    // Ids the similarity leg produced, captured for the candidate rescue:
    // those rows earned their slot semantically and are never displaced.
    let similarIds: ReadonlySet<string> = new Set();
    const result = await recallWithBudget({
      limit,
      loadImportant,
      loadSimilar: async () => {
        const remaining = RECALL_BUDGET_MS - (Date.now() - started);
        if (!shouldRunMatch(started, RECALL_BUDGET_MS)) {
          throw new Error('memory_recall_budget');
        }
        const embedded = await generateEmbeddingDetailed(
          query.slice(0, RECALL_EMBED_MAX_CHARS),
          'RETRIEVAL_QUERY',
          AbortSignal.timeout(Math.max(1, remaining)),
        );
        if (!shouldRunMatch(started, RECALL_BUDGET_MS)) {
          throw new Error('memory_recall_budget');
        }
        // Google Gemini embedding price, $0.15 / 1M input tokens. Output is empty.
        const costUsd = (embedded.inputTokens * 0.15) / 1_000_000;
        const { AIUsageService } = await import('./ai-usage-service.js');
        await AIUsageService.recordProviderUsage({
          userId,
          plan,
          type: 'llm_system',
          provider: 'google',
          model: EMBEDDING_MODEL,
          inputTokens: embedded.inputTokens,
          outputTokens: 0,
          costUsd,
          sessionId,
        });
        const vector = `[${embedded.values.join(',')}]`;
        const left = RECALL_BUDGET_MS - (Date.now() - started);
        const matched = await this.matchWithin(sessionId, userId, vector, limit, 0.7, left);
        const facts = await loadEngineFacts(sessionId, userId);
        const rows = readableMemories(
          matched.map((row) => matchRow(row as Record<string, unknown>)) as Awaited<
            ReturnType<typeof MemoryService.list>
          >,
          facts,
        );
        similarIds = new Set(rows.map((row) => row.id));
        return rows;
      },
      logFallback: (error) => {
        logger.warn({
          msg: 'MEMORY_RECALL_FALLBACK',
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    });
    // info, not debug: production logs at info, and Hetzner times recall from this line.
    logger.info({
      msg: 'MEMORY_RECALL_MS',
      sessionId,
      ms: result.elapsedMs,
      fellBack: result.fellBack,
    });
    // #353: candidate rescue. The merge can only return rows its two legs
    // produced; a fact under the similarity floor AND below the importance
    // cap never enters the set, and no re-rank of the set can recover it.
    // Swap in a wider-pool row that shares topical words with the query,
    // displacing a merged row that shares none.
    const rescued = await this.rescueCrowdedSet(
      result.rows,
      sessionId,
      userId,
      query,
      limit,
      similarIds,
    );
    // #353: re-rank by entity overlap so a question naming a fact surfaces the
    // memory that contains it, even when the store is crowded.
    if (!result.fellBack) {
      return rerankByQueryOverlap(rescued, query);
    }
    return rescued;
  }

  /**
   * Run the overlap rescue when the merged set filled the limit (a smaller
   * set already holds everything the legs found). One extra indexed list
   * read, only on a full set; the pool is wider than the merge's own list so
   * crowded-out rows are visible to it.
   *
   * Best-effort by contract: recall must never throw into a turn, and the
   * merged rows are already a good answer, so a failed pool read (transient
   * DB error, session deleted mid-turn) degrades to the un-rescued set.
   */
  private static async rescueCrowdedSet<
    T extends {
      id: string;
      content?: string | null;
      importance?: number | null;
      createdAt?: string | number | Date | null;
    },
  >(
    rows: T[],
    sessionId: string,
    userId: string,
    query: string,
    limit: number,
    protectedIds: ReadonlySet<string>,
  ): Promise<T[]> {
    if (rows.length < limit) return rows;
    try {
      const poolLimit = Math.max(RESCUE_POOL_LIMIT, limit * 2);
      const pool = (await this.list(sessionId, userId, {
        limit: poolLimit,
        top: true,
      })) as unknown as T[];
      if (pool.length <= rows.length) return rows;
      return rescueOverlapCandidates(rows, pool, query, limit, protectedIds);
    } catch (error) {
      logger.warn({
        msg: 'MEMORY_RECALL_RESCUE_FAILED',
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return rows;
    }
  }

  /** Match, but stop the statement if the recall budget has only this long left. */
  private static async matchWithin(
    sessionId: string,
    userId: string,
    embedding: string,
    limit: number,
    threshold: number,
    timeoutMs: number,
  ): Promise<unknown[]> {
    await SessionService.getSessionById(sessionId, userId);
    const ms = String(Math.max(1, Math.floor(timeoutMs)));
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('statement_timeout', ${ms}, true)`);
      return tx.execute(sql`
        SELECT * FROM match_memories(
          ${embedding}::vector,
          ${sessionId}::uuid,
          ${threshold}::float,
          ${limit}::int
        )
      `);
    });
    return Array.from(result as Iterable<unknown>);
  }

  static async match(
    sessionId: string,
    userId: string,
    embedding: string,
    limit: number,
    threshold: number,
  ): Promise<unknown[]> {
    await SessionService.getSessionById(sessionId, userId);
    const result = await db.execute(sql`
      SELECT * FROM match_memories(
        ${embedding}::vector,
        ${sessionId}::uuid,
        ${threshold}::float,
        ${limit}::int
      )
    `);
    return Array.from(result as Iterable<unknown>);
  }

  private static async verifyRecordOwnership(
    record: Pick<NewMemory, 'sessionId' | 'campaignId'>,
    userId: string,
  ): Promise<void> {
    if (record.sessionId) {
      await SessionService.getSessionById(record.sessionId, userId);
      return;
    }
    if (record.campaignId) {
      const campaign = await CampaignService.getById(record.campaignId, userId);
      if (campaign) return;
    }
    throw new NotFoundError('Memory parent', record.sessionId || record.campaignId || 'unknown');
  }
}

/** `match_memories` returns snake_case columns. List rows are camelCase. */
function matchRow(raw: Record<string, unknown>) {
  return {
    id: String(raw.id),
    campaignId: (raw.campaign_id as string | null) ?? null,
    sessionId: (raw.session_id as string | null) ?? null,
    type: (raw.type as string | null) ?? null,
    memoryType: (raw.memory_type as string | null) ?? null,
    subcategory: (raw.subcategory as string | null) ?? null,
    content: String(raw.content ?? ''),
    importance: (raw.importance as number | null) ?? null,
    narrativeWeight: (raw.narrative_weight as number | null) ?? null,
    context: raw.context ?? null,
    metadata: raw.metadata ?? null,
    emotionalTone: (raw.emotional_tone as string | null) ?? null,
    storyArc: (raw.story_arc as string | null) ?? null,
    proseQuality: Boolean(raw.prose_quality),
    chapterMarker: Boolean(raw.chapter_marker),
    createdAt: raw.created_at ?? null,
    updatedAt: raw.updated_at ?? null,
  };
}
