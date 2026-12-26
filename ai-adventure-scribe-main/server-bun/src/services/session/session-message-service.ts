/* eslint-disable max-lines */
import { and, eq, asc, desc, inArray, sql, exists } from 'drizzle-orm';

import { getOwnershipCondition } from './session-authorization.js';
import { db } from '../../../../db/client';
import {
  gameSessions,
  dialogueHistory,
  type GameSession,
  type DialogueHistory,
} from '../../../../db/schema/index';
import { transactionContext } from '../../../../db/transaction-context';
import { placeOfStory } from '../../../../shared/dialogue-order';
import { ConflictError, InternalServerError, NotFoundError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';

/**
 * Message with pagination metadata
 */
export interface MessagePage {
  messages: DialogueHistory[];
  hasMore: boolean;
  total: number;
}

/**
 * DM messages a session holds once: the opening scene (`context.initial_greeting`, #2379) and
 * the "Previously On" recap of a continuation session (`context.previously_on`, #2386). The
 * client marks them when it saves them.
 */
const ONCE_PER_SESSION_MARKS = ['initial_greeting', 'previously_on'] as const;
type OncePerSessionMark = (typeof ONCE_PER_SESSION_MARKS)[number];

const oncePerSessionMark = (message: {
  speakerType: string;
  context?: Record<string, unknown>;
}): OncePerSessionMark | undefined =>
  message.speakerType === 'dm'
    ? ONCE_PER_SESSION_MARKS.find((mark) => message.context?.[mark] === true)
    : undefined;

/**
 * Context key carrying a completed DM-turn response for replay under its reply
 * id (#51). Follows the `rollTurnResult` / `npcResult` precedents: the response
 * lives in a dialogue row's context, so it needs no new table and no TTL — it
 * lives as long as the row does.
 */
const CACHED_TURN_RESPONSE_KEY = 'cachedTurnResponse';

/**
 * Sibling key binding a cached turn response to the player input it was
 * generated for (#1270). A retry reuses the reply id with the identical
 * input, so the binding matches; a reused id with a different input is a
 * different turn and must 409, never replay the old body. Rows cached before
 * this key existed carry no binding and still replay (legacy entries).
 */
const CACHED_TURN_RESPONSE_INPUT_KEY = 'cachedTurnResponseInput';

/**
 * A completed turn body is replayable: a plain object carrying reply text,
 * not an error, and not a degraded placeholder. A degraded body ("try your
 * action again") must never be frozen as the canonical replay — the retry has
 * to generate anew.
 */
function asCachedTurnResponse(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if ('error' in record || record.degraded === true || typeof record.text !== 'string')
    return undefined;
  return record;
}

/**
 * Best-effort: store a completed turn response under its reply id, then read
 * back whatever the row now holds under that key (#51). A failed write
 * degrades to today's behavior (the retry regenerates) — but a read-back
 * mismatch does not degrade: when the row's stored input differs from the
 * requested input, the cached body belongs to a different turn, so this
 * throws ConflictError (409) instead of serving it (#1270). The first
 * completed response wins: the write is a no-op once the key exists, so a
 * concurrent duplicate cannot overwrite the canonical response — and the
 * read-back lets a duplicate that also generated return the winner's body
 * instead of its own, when the winner's write is still the row's context at
 * read-back time and the stored input matches the duplicate's input; on a
 * mismatch the read-back 409s instead (#1270). It is not airtight under concurrency: the duplicate's own
 * provisional persist replaces a provisional row's context wholesale (#2218),
 * so a persist that lands after the winner's write drops the cached entry
 * and the duplicate keeps its own body. The guaranteed case is the
 * sequential lost-response retry. The write runs under a 500 ms lock bound
 * (#1270): it must never stall the response behind a contended row, and a
 * contended write degrades to today's behavior (the retry regenerates).
 *
 * Returns the cached body when the row exists, or undefined when there is no
 * row to cache onto: turns the server does not persist (the dmReply skip
 * reasons — in-combat, roll-request, and like cases) have no provisional row,
 * so a retry of one regenerates. That miss is logged, so the boundary stays
 * observable instead of silent.
 */
async function cacheTurnResponseAndReplay(
  sessionId: string,
  replyId: string,
  response: Record<string, unknown>,
  playerInput: string | null,
): Promise<Record<string, unknown> | undefined> {
  try {
    const outcome = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '500ms'`);
      await tx
        .update(dialogueHistory)
        .set({
          context: sql`coalesce(${dialogueHistory.context}, '{}'::jsonb) || ${JSON.stringify({ [CACHED_TURN_RESPONSE_KEY]: response, [CACHED_TURN_RESPONSE_INPUT_KEY]: playerInput })}::jsonb`,
        })
        .where(
          and(
            eq(dialogueHistory.id, replyId),
            eq(dialogueHistory.sessionId, sessionId),
            eq(dialogueHistory.speakerType, 'dm'),
            sql`${dialogueHistory.context}->>(${CACHED_TURN_RESPONSE_KEY}::text) IS NULL`,
          ),
        );
      const [row] = await tx
        .select({ context: dialogueHistory.context })
        .from(dialogueHistory)
        .where(
          and(
            eq(dialogueHistory.id, replyId),
            eq(dialogueHistory.sessionId, sessionId),
            eq(dialogueHistory.speakerType, 'dm'),
          ),
        )
        .limit(1);
      if (!row) return { found: false as const };
      const rowContext = row.context as Record<string, unknown> | null;
      return {
        found: true as const,
        cached: asCachedTurnResponse(rowContext?.[CACHED_TURN_RESPONSE_KEY]),
        storedInput: rowContext?.[CACHED_TURN_RESPONSE_INPUT_KEY],
        hasStoredInput: !!rowContext && CACHED_TURN_RESPONSE_INPUT_KEY in rowContext,
      };
    });
    if (!outcome.found) {
      logger.info({
        msg: 'DM_TURN_RESPONSE_CACHE_ROW_MISSING',
        sessionId,
        messageId: replyId,
      });
      return undefined;
    }
    // #1270: the read-back after a lost write race must compare the stored
    // input. The winner's write may have landed between this turn's lookup
    // (which missed, so this turn generated) and its read-back; its write
    // then loses (the UPDATE above is a no-op once the key exists) and the
    // row holds the winner's body. A stored input different from the
    // requested input means that body belongs to a different turn: 409,
    // never the old body. The catch below rethrows ConflictError on purpose:
    // it degrades write failures to a regenerate, and a mismatch must not
    // degrade into serving the wrong body. Rows cached before the binding
    // key existed carry no binding and still replay.
    if (outcome.hasStoredInput && outcome.storedInput !== playerInput)
      throw new ConflictError('This reply id was already used for a different turn.');
    return outcome.cached;
  } catch (error) {
    // The read-back mismatch above is a ConflictError, not a write failure:
    // rethrow it so it surfaces as a 409 instead of degrading to a regenerate.
    if (error instanceof ConflictError) throw error;
    logger.warn({
      msg: 'DM_TURN_RESPONSE_CACHE_WRITE_FAILED',
      sessionId,
      messageId: replyId,
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

/**
 * Where a row stands (#2234): the key of `shared/dialogue-order.ts` in SQL. Pages are cut and sorted
 * by it. A row without a number stands after the numbered rows that existed when it was made.
 */
const rowPlace = sql`COALESCE(
  CASE WHEN jsonb_typeof(${dialogueHistory.context}->'tellsThroughSequence') = 'number'
    THEN (${dialogueHistory.context}->>'tellsThroughSequence')::int END,
  ${dialogueHistory.sequenceNumber},
  (SELECT MAX(earlier.sequence_number) FROM dialogue_history earlier
    WHERE earlier.session_id = ${dialogueHistory.sessionId}
      AND earlier.created_at <= ${dialogueHistory.createdAt}),
  0)`;
const isPlacedStory = sql`(jsonb_typeof(${dialogueHistory.context}->'tellsThroughSequence') IS NOT DISTINCT FROM 'number')`;
const OLDEST_FIRST = [
  sql`${rowPlace} ASC`,
  sql`${isPlacedStory} ASC`,
  sql`${dialogueHistory.sequenceNumber} ASC NULLS LAST`,
  asc(dialogueHistory.createdAt),
  asc(dialogueHistory.id),
];
export const NEWEST_FIRST = [
  sql`${rowPlace} DESC`,
  sql`${isPlacedStory} DESC`,
  sql`${dialogueHistory.sequenceNumber} DESC NULLS FIRST`,
  desc(dialogueHistory.createdAt),
  desc(dialogueHistory.id),
];

/** The transaction of `db.transaction`. */
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * The normal rows after the place `anchor` that were saved before the row `id`. That is all of them
 * when the row is not saved yet; a provisional row keeps the number that it has.
 */
async function rowsUntilStory(
  tx: Transaction,
  sessionId: string,
  anchor: number,
  id: string | undefined,
): Promise<Parameters<typeof placeOfStory>[1]> {
  const { context, sequenceNumber, speakerType } = dialogueHistory;
  const rows = await tx
    .select({
      place: sequenceNumber,
      sender: speakerType,
      combatEncounterId: sql`${context}->'combatEncounterId'`,
      actionId: sql`${context}->'actionId'`,
      kind: sql`${context}->'kind'`,
    })
    .from(dialogueHistory)
    .where(
      and(
        eq(dialogueHistory.sessionId, sessionId),
        sql`${sequenceNumber} > ${anchor}`,
        sql`NOT ${isPlacedStory}`,
        id
          ? sql`${sequenceNumber} < COALESCE((SELECT own.sequence_number FROM dialogue_history own
              WHERE own.session_id = ${sessionId} AND own.id::text = ${id}), 2147483647)`
          : undefined,
      ),
    )
    .orderBy(asc(sequenceNumber))
    // The next turn is a few rows away. A caller can name a row at the top of a long session.
    .limit(100);
  return rows.map(({ place, sender, ...marks }) => ({
    row: { sender, context: marks },
    place: place as number,
  }));
}

/**
 * #2234: a story names the last row that it tells (`tellsThroughRowId`). Its number is written here
 * from that row in the same session, and never taken from the caller. The lines that were written
 * for the same turn after that row stay above the story too (`placeOfStory`). A row that is not in the
 * session is dropped from the context, so the story keeps its own place. An engine line that belongs
 * to a reply (`storyReplyId`) takes the place of that reply when it is saved already.
 */
async function withTellsThroughSequence<
  T extends { id?: string; context?: Record<string, unknown> },
>(tx: Transaction, sessionId: string, messages: T[]): Promise<T[]> {
  const named = messages.flatMap(({ context }) =>
    typeof context?.tellsThroughRowId === 'string' ? [context.tellsThroughRowId] : [],
  );
  const rows = named.length
    ? await tx
        .select({ id: dialogueHistory.id, place: sql<number>`${rowPlace}` })
        .from(dialogueHistory)
        .where(
          and(
            eq(dialogueHistory.sessionId, sessionId),
            // As text: a value that is not a uuid is an unknown row, not an error.
            inArray(sql`${dialogueHistory.id}::text`, named),
          ),
        )
    : [];
  const anchorOf = new Map(rows.map((row) => [row.id, row.place]));
  const replyIds = messages.flatMap(({ context }) =>
    typeof context?.storyReplyId === 'string' ? [context.storyReplyId] : [],
  );
  const replies = replyIds.length
    ? await tx
        .select({ id: dialogueHistory.id, context: dialogueHistory.context })
        .from(dialogueHistory)
        .where(
          and(
            eq(dialogueHistory.sessionId, sessionId),
            inArray(sql`${dialogueHistory.id}::text`, replyIds),
            isPlacedStory,
          ),
        )
    : [];
  const placeOfReply = new Map(
    replies.map(({ id, context }) => {
      const { tellsThroughRowId, tellsThroughSequence } = context as Record<string, unknown>;
      return [id, { tellsThroughRowId, tellsThroughSequence }];
    }),
  );
  const placed: T[] = [];
  for (const message of messages) placed.push(await withPlace(message));
  return placed;

  async function withPlace(message: T): Promise<T> {
    const { context } = message;
    const ofReply = placeOfReply.get(context?.storyReplyId as string);
    if (ofReply) return { ...message, context: { ...context, ...ofReply } };
    if (!context || !('tellsThroughRowId' in context || 'tellsThroughSequence' in context)) {
      return message;
    }
    const { tellsThroughRowId, tellsThroughSequence: _callers, ...rest } = context;
    const anchor = anchorOf.get(tellsThroughRowId as string);
    if (anchor === undefined) return { ...message, context: rest };
    const between = await rowsUntilStory(tx, sessionId, anchor, message.id);
    const tellsThroughSequence = placeOfStory(anchor, between);
    return { ...message, context: { ...rest, tellsThroughRowId, tellsThroughSequence } };
  }
}

/**
 * #2234: the engine lines of a reply (a paid or a refused price) are written before the reply is
 * saved. When the reply names its place, the lines below that place move there with it.
 */
async function placeLinesWithTheirReply(
  tx: Transaction,
  sessionId: string,
  replies: Array<{ id: string; context?: Record<string, unknown> }>,
): Promise<void> {
  for (const { id, context } of replies) {
    if (typeof context?.tellsThroughSequence !== 'number') continue;
    const { tellsThroughRowId, tellsThroughSequence } = context;
    const place = JSON.stringify({ tellsThroughRowId, tellsThroughSequence });
    await tx
      .update(dialogueHistory)
      .set({ context: sql`${dialogueHistory.context} || ${place}::text::jsonb` })
      .where(
        and(
          eq(dialogueHistory.sessionId, sessionId),
          eq(dialogueHistory.speakerType, 'system'),
          sql`${dialogueHistory.context}->>'storyReplyId' = ${id}`,
          sql`${dialogueHistory.sequenceNumber} > ${tellsThroughSequence}`,
        ),
      );
  }
}

/**
 * Session Message Service
 * Handles message history and dialogue management for game sessions.
 */
export class SessionMessageService {
  /**
   * Get session with message history
   */
  static async getSessionWithMessages(
    sessionId: string,
    userId: string,
    options?: {
      limit?: number;
      offset?: number;
    },
  ): Promise<{
    session: GameSession;
    messages: DialogueHistory[];
    total: number;
  }> {
    const limit = options?.limit || 50;
    const offset = options?.offset || 0;

    // ⚡ Bolt: Parallelize session fetch and combined message/count query to reduce total latency.
    // Reducing database round-trips from 3 to 2 by using PostgreSQL window function count(*) OVER().
    const [session, messagesWithCount] = await Promise.all([
      db.query.gameSessions.findFirst({
        where: (session, { and, eq }) =>
          and(eq(session.id, sessionId), getOwnershipCondition(userId, session)),
        columns: { id: true }, // ⚡ Bolt: Only fetch ID for existence/ownership check
      }),
      db
        .select({
          message: dialogueHistory,
          totalCount: sql<number>`(count(*) OVER())::int`.as('total_count'),
        })
        .from(dialogueHistory)
        .where(
          and(
            eq(dialogueHistory.sessionId, sessionId),
            // 🛡️ Sentinel: Incorporate ownership check directly into the dialogue history query
            // for defense-in-depth, ensuring no messages are leaked even if session check is bypassed.
            exists(
              db
                .select()
                .from(gameSessions)
                .where(
                  and(
                    eq(gameSessions.id, dialogueHistory.sessionId),
                    getOwnershipCondition(userId),
                  ),
                ),
            ),
          ),
        )
        .orderBy(...OLDEST_FIRST)
        .limit(limit)
        .offset(offset),
    ]);

    if (!session) {
      throw new NotFoundError('Session', sessionId);
    }

    return {
      session: session as GameSession,
      messages: messagesWithCount.map((r) => r.message),
      total: messagesWithCount[0]?.totalCount || 0,
    };
  }

  /**
   * #1477: the roll request the DM row issued in this session under `rollRequestId`, or null.
   * Owner-scoped: a session the user does not own resolves to null, so no card is written for it.
   * The id is `<dmRowId>:roll:<index>` (the client's reservation, `dm-roll-recovery.ts`), or an
   * explicit `rollRequestId` the DM row stored on the request.
   */
  static async findIssuedRollRequest(
    sessionId: string,
    userId: string,
    rollRequestId: string,
  ): Promise<Record<string, unknown> | null> {
    const session = await db.query.gameSessions.findFirst({
      where: (session, { and, eq }) =>
        and(eq(session.id, sessionId), getOwnershipCondition(userId, session)),
      columns: { id: true },
    });
    if (!session) return null;

    const requestFrom = (context: unknown): Record<string, unknown> | undefined => {
      const list = (context as { rollRequests?: unknown } | null)?.rollRequests;
      if (!Array.isArray(list)) return undefined;
      const explicit = list.find(
        (request): request is Record<string, unknown> =>
          !!request &&
          typeof request === 'object' &&
          (request as { rollRequestId?: unknown }).rollRequestId === rollRequestId,
      );
      if (explicit) return explicit;
      const match = rollRequestId.match(/^(.+):roll:(\d+)$/);
      if (!match) return undefined;
      const request = list[Number(match[2])] as Record<string, unknown> | undefined;
      if (!request || typeof request !== 'object') return undefined;
      const stored = (request as { rollRequestId?: unknown }).rollRequestId;
      return stored === undefined || stored === rollRequestId ? request : undefined;
    };

    // The DM row whose id the reservation carries.
    const match = rollRequestId.match(/^(.+):roll:\d+$/);
    if (match) {
      const [row] = await db
        .select({ context: dialogueHistory.context })
        .from(dialogueHistory)
        .where(
          and(
            eq(dialogueHistory.id, match[1]!),
            eq(dialogueHistory.sessionId, sessionId),
            eq(dialogueHistory.speakerType, 'dm'),
          ),
        )
        .limit(1);
      const request = requestFrom(row?.context);
      if (request) return request;
    }

    // A DM row that stored the request under an explicit id.
    const [row] = await db
      .select({ context: dialogueHistory.context })
      .from(dialogueHistory)
      .where(
        and(
          eq(dialogueHistory.sessionId, sessionId),
          eq(dialogueHistory.speakerType, 'dm'),
          sql`${dialogueHistory.context} @> ${JSON.stringify({ rollRequests: [{ rollRequestId }] })}::jsonb`,
        ),
      )
      .orderBy(desc(dialogueHistory.timestamp))
      .limit(1);
    return requestFrom(row?.context) ?? null;
  }

  /**
   * #1477 item 1: the saved narrative check rows this session holds for one roll request. Owner-
   * scoped: a session the user does not own returns []. The DM prompt matches one of these rows to
   * the request's roll (`services/dm/check-verdict-prompt.ts`).
   */
  static async serverCheckRowsForRequest(
    sessionId: string,
    userId: string,
    rollRequestId: string,
    limit = 5,
  ): Promise<Array<{ rollRequestId: string; message: string; verdict: 'SUCCESS' | 'FAIL' }>> {
    const session = await db.query.gameSessions.findFirst({
      where: (session, { and, eq }) =>
        and(eq(session.id, sessionId), getOwnershipCondition(userId, session)),
      columns: { id: true },
    });
    if (!session) return [];

    const rows = await db
      .select({ message: dialogueHistory.message, context: dialogueHistory.context })
      .from(dialogueHistory)
      .where(
        and(
          eq(dialogueHistory.sessionId, sessionId),
          eq(dialogueHistory.speakerType, 'player'),
          sql`${dialogueHistory.context} @> ${JSON.stringify({ rollRequestId })}::jsonb`,
          sql`${dialogueHistory.context} @> '{"engineCards":[{"kind":"check"}]}'::jsonb`,
        ),
      )
      .orderBy(desc(dialogueHistory.timestamp))
      .limit(limit);

    const verdicts: Array<{ rollRequestId: string; message: string; verdict: 'SUCCESS' | 'FAIL' }> =
      [];
    for (const row of rows) {
      const context = row.context as { rollRequestId?: unknown; engineCards?: unknown } | null;
      const cards = context?.engineCards;
      const card = Array.isArray(cards)
        ? cards.find(
            (entry): entry is { kind: string; badge: { word: string } } =>
              !!entry &&
              typeof entry === 'object' &&
              (entry as { kind?: unknown }).kind === 'check',
          )
        : undefined;
      const word = card?.badge?.word;
      if (typeof context?.rollRequestId !== 'string') continue;
      if (word === 'SUCCESS' || word === 'FAIL') {
        verdicts.push({
          rollRequestId: context.rollRequestId,
          message: row.message,
          verdict: word,
        });
      }
    }
    return verdicts;
  }

  /**
   * Add message to session
   */
  static async addMessage(
    data: {
      id?: string;
      sessionId: string;
      speakerType: string;
      speakerId?: string;
      message: string;
      context?: Record<string, unknown>;
      images?: unknown[];
      timestamp?: Date;
    },
    userId: string,
  ): Promise<DialogueHistory> {
    const [message] = await this.addMessages([data], userId);
    if (!message) {
      throw new InternalServerError('Failed to add message');
    }
    return message;
  }

  static async addMessages(
    messages: Array<{
      id?: string;
      sessionId: string;
      speakerType: string;
      speakerId?: string;
      message: string;
      context?: Record<string, unknown>;
      images?: unknown[];
      timestamp?: Date;
    }>,
    userId: string,
    options?: { includeStoredDuplicates?: boolean },
  ): Promise<DialogueHistory[]> {
    if (messages.length === 0) return [];
    const sessionId = messages[0]!.sessionId;
    if (messages.some((message) => message.sessionId !== sessionId)) {
      throw new InternalServerError('All messages in a batch must belong to one session');
    }

    return db.transaction(async (tx) => {
      const session = await tx.query.gameSessions.findFirst({
        where: (session, { and, eq }) =>
          and(eq(session.id, sessionId), getOwnershipCondition(userId, session)),
        columns: { id: true },
      });
      if (!session) throw new NotFoundError('Session', sessionId);

      // #2379: a session has one opening scene, and #2386: one "Previously On" recap. The game
      // view can mount twice before the first greeting lands (the client's init lock is released
      // on unmount), and each mount saves under its own id, so the primary key cannot catch the
      // second. Serialise on the session row, so an overlapping save waits for the first to
      // commit and then sees it, and keep the message already stored instead of writing another.
      // NO KEY UPDATE rather than UPDATE: two saves still queue behind each other, but the
      // foreign-key check of an unrelated insert into a child table of the session does not.
      let batch = await withTellsThroughSequence(tx, sessionId, messages);
      const existingOnce: DialogueHistory[] = [];
      if (messages.some((message) => oncePerSessionMark(message))) {
        await tx
          .select({ id: gameSessions.id })
          .from(gameSessions)
          .where(eq(gameSessions.id, sessionId))
          .for('no key update');
        const storedMarks = new Set<OncePerSessionMark>();
        for (const mark of new Set(messages.map(oncePerSessionMark))) {
          if (!mark) continue;
          const [stored] = await tx
            .select()
            .from(dialogueHistory)
            .where(
              and(
                eq(dialogueHistory.sessionId, sessionId),
                eq(dialogueHistory.speakerType, 'dm'),
                sql`${dialogueHistory.context}->>(${mark}::text) = 'true'`,
              ),
            )
            .orderBy(asc(dialogueHistory.timestamp))
            .limit(1);
          if (stored) {
            existingOnce.push(stored);
            storedMarks.add(mark);
          }
        }
        batch = batch.filter((message) => {
          const mark = oncePerSessionMark(message);
          return !mark || !storedMarks.has(mark);
        });
      }

      // Serialise answer saves by session, including retries under a new client message id.
      if (
        messages.some(
          (message) =>
            message.speakerType === 'player' &&
            message.context?.intent === 'dice_roll' &&
            typeof message.context.rollRequestId === 'string',
        )
      ) {
        await tx
          .select({ id: gameSessions.id })
          .from(gameSessions)
          .where(eq(gameSessions.id, sessionId))
          .for('no key update');
        const unique = [];
        for (const message of batch) {
          const rollId =
            message.speakerType === 'player' && message.context?.intent === 'dice_roll'
              ? message.context.rollRequestId
              : undefined;
          if (typeof rollId !== 'string') {
            unique.push(message);
            continue;
          }
          const [stored] = await tx
            .select()
            .from(dialogueHistory)
            .where(
              and(
                eq(dialogueHistory.sessionId, sessionId),
                eq(dialogueHistory.speakerType, 'player'),
                sql`${dialogueHistory.context}->>'rollRequestId' = ${rollId}`,
              ),
            )
            .limit(1);
          if (stored) existingOnce.push(stored);
          else if (!unique.some((candidate) => candidate.context?.rollRequestId === rollId))
            unique.push(message);
        }
        batch = unique;
      }

      // #2218: /v1/llm/generate writes the DM reply it produced as a provisional row under the
      // id the client reserved for the turn. The client's own save of that turn carries the same
      // id and its final text, and replaces the provisional row in place rather than being
      // dropped as a duplicate — so one turn is one row, whichever side wrote first. Only rows
      // still marked provisional are replaceable; every other duplicate id stays a no-op retry.
      // A blank save never replaces stored prose (#2280): the route's `minLength: 1` stops '' but
      // not whitespace, and #2250 tried to write a text-less row under the reply's own id. Such
      // a save falls through to the insert below, where the id conflict makes it a no-op.
      // #800: the replace runs twice. A fallback insert that lands between the first replace
      // and the insert below makes the insert hit ON CONFLICT DO NOTHING and drop the client's
      // final text, so the second pass re-runs the same replace for ids the insert did not
      // write: the fallback's row is provisional by then, and the client's save wins over it.
      // The second pass is an UPDATE, so it never counts a turn the insert did not count.
      const dmMessages = batch.filter(
        (data): data is typeof data & { id: string } =>
          Boolean(data.id) && data.speakerType === 'dm' && data.message.trim().length > 0,
      );
      const replaceProvisional = async (
        data: (typeof dmMessages)[number],
      ): Promise<DialogueHistory | undefined> => {
        const [row] = await tx
          .update(dialogueHistory)
          .set({
            message: data.message,
            // A row that the server wrote for the fight's start keeps its place in the story when
            // the client's own save does not name one (#2234).
            context: sql`(CASE WHEN jsonb_typeof(${dialogueHistory.context}->'tellsThroughSequence') = 'number'
              THEN jsonb_build_object(
                'tellsThroughRowId', ${dialogueHistory.context}->'tellsThroughRowId',
                'tellsThroughSequence', ${dialogueHistory.context}->'tellsThroughSequence')
              ELSE '{}'::jsonb END) || ${JSON.stringify(data.context ?? {})}::text::jsonb`,
            images: data.images || null,
            // The player's row carries the client's clock, so the client's timestamp replaces
            // the server's too. It is display data: the order comes from the key above (#2234).
            ...(data.timestamp ? { timestamp: data.timestamp } : {}),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(dialogueHistory.id, data.id),
              eq(dialogueHistory.sessionId, sessionId),
              sql`${dialogueHistory.context}->>'provisional' = 'true'`,
            ),
          )
          .returning();
        return row;
      };
      await placeLinesWithTheirReply(tx, sessionId, dmMessages);
      const reconciled: DialogueHistory[] = [];
      for (const data of dmMessages) {
        const row = await replaceProvisional(data);
        if (row) reconciled.push(row);
      }
      const reconciledIds = new Set(reconciled.map((row) => row.id));
      const toInsert = batch.filter((data) => !data.id || !reconciledIds.has(data.id));
      if (toInsert.length === 0) return [...existingOnce, ...reconciled];

      const inserted = await tx
        .insert(dialogueHistory)
        .values(
          toInsert.map((data) => ({
            id: data.id,
            sessionId,
            speakerType: data.speakerType,
            speakerId: data.speakerId || null,
            message: data.message,
            context: data.context || null,
            images: data.images || null,
            timestamp: data.timestamp || new Date(),
          })),
        )
        .onConflictDoNothing({ target: dialogueHistory.id })
        .returning();

      // #800 second pass: ids the first replace missed and the insert did not write either
      // lost to a concurrent provisional row or were never provisional. Re-running the same
      // replace wins the first case and stays a no-op for the second (the predicate still
      // requires a provisional row, and blank saves never reach dmMessages).
      const insertedIds = new Set(inserted.map((row) => row.id));
      for (const data of dmMessages) {
        if (reconciledIds.has(data.id) || insertedIds.has(data.id)) continue;
        const row = await replaceProvisional(data);
        if (row) reconciled.push(row);
      }

      // #51: a retry of an already-stored message id drops out of the insert
      // above (ON CONFLICT DO NOTHING). The HTTP route asks for the stored
      // rows back (`includeStoredDuplicates`) so the second call gets the
      // cached body instead of nothing. Every other caller keeps the old
      // contract — an empty return means "already stored" — because the
      // exactly-once claims depend on it: `claimEngineChatLine` (#777 story
      // damage / story endings), `postEngineChatLine`, and `storeEngineRow`
      // all read zero rows as "this id already landed". Returning dropped
      // rows to them would let a retried claim re-apply its effect. Ids the
      // second pass just reconciled are already in `reconciled`, so they are
      // excluded here; the session scope keeps a foreign id from ever
      // resolving to another session's row. Dropped rows come back in
      // request order, matching the inserted rows.
      const storedIds = new Set(reconciled.map((row) => row.id));
      // Dedupe preserving request order: a batch carrying the same id twice
      // must return its stored row once, not twice.
      const droppedIds = [
        ...new Set(
          toInsert
            .filter((data) => data.id && !insertedIds.has(data.id) && !storedIds.has(data.id))
            .map((data) => data.id as string),
        ),
      ];
      const dropped: DialogueHistory[] =
        options?.includeStoredDuplicates && droppedIds.length > 0
          ? await tx
              .select()
              .from(dialogueHistory)
              .where(
                and(
                  eq(dialogueHistory.sessionId, sessionId),
                  inArray(dialogueHistory.id, droppedIds),
                ),
              )
              .then((rows) => {
                const byId = new Map(rows.map((row) => [row.id, row]));
                return droppedIds.flatMap((id) => {
                  const row = byId.get(id);
                  return row ? [row] : [];
                });
              })
          : [];

      if (inserted.length > 0) {
        await tx
          .update(gameSessions)
          .set({
            turnCount: sql`coalesce(${gameSessions.turnCount}, 0) + ${inserted.length}`,
            updatedAt: new Date(),
          })
          .where(eq(gameSessions.id, sessionId));
      }
      return [...existingOnce, ...reconciled, ...inserted, ...dropped];
    });
  }

  // A row lock serializes overlapping generations for the same roll, and the lock is held for
  // the whole provider call. The wait is bounded on purpose: SET LOCAL lock_timeout fails a
  // second submit fast (55P03, mapped to 409 "in progress" below) instead of letting it queue
  // behind a generation that can run for a minute. The client shows its wait state and retries,
  // and the retry replays the first turn's committed result.
  //
  // Atomicity contract: reply persistence and the cached rollTurnResult share this transaction.
  // A provider error or any thrown AppError propagates out of db.transaction and rolls both
  // back, so a retry never finds a half-written DM row or a cached partial result. A client
  // that hits its 90 s turn bound while a turn is still generating either replays the committed
  // result from the cache or regenerates cleanly — the transaction admits no other outcome.
  static async withRollTurn<T extends Record<string, unknown>>(
    sessionId: string,
    userId: string,
    playerInput: string | undefined,
    suppliedRollId: string | undefined,
    requestedReplyId: string | undefined,
    generate: (replyId?: string) => Promise<T>,
  ): Promise<T> {
    const afterCommit: Array<() => void> = [];
    const result = await db.transaction(async (tx) => {
      // Bound the row-lock wait: a second submit that arrives while the first turn is still
      // generating waits at most 5 s for the lock, then fails with 55P03 (mapped to 409 below)
      // instead of queueing behind the in-flight provider call.
      await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
      const session = await tx.query.gameSessions.findFirst({
        where: (session, { and, eq }) =>
          and(eq(session.id, sessionId), getOwnershipCondition(userId, session)),
        columns: { id: true },
      });
      if (!session) throw new NotFoundError('Session', sessionId);
      let answer: typeof dialogueHistory.$inferSelect | undefined;
      try {
        [answer] = await tx
          .select()
          .from(dialogueHistory)
          .where(
            and(
              eq(dialogueHistory.sessionId, sessionId),
              eq(dialogueHistory.speakerType, 'player'),
            ),
          )
          .orderBy(desc(dialogueHistory.createdAt))
          .limit(1)
          .for('update');
      } catch (error) {
        // 55P03: the row lock is held by another turn that is still generating. Drizzle wraps
        // the postgres.js error, so the code lives on `cause`.
        const code =
          (error as { code?: string })?.code ??
          (error as { cause?: { code?: string } })?.cause?.code;
        if (code === '55P03')
          throw new ConflictError('Another turn is in progress. Retry to pick up its result.');
        throw error;
      }
      // The 5 s bound was only for acquiring the row lock. The turn's own generate + writes run
      // under the normal (no) lock timeout; a 55P03 here would be a different lock, not "another
      // turn in progress", so it must not be mapped to 409.
      await tx.execute(sql`SET LOCAL lock_timeout = DEFAULT`);
      const context = answer?.context as Record<string, unknown> | null;
      const rollId =
        context?.intent === 'dice_roll' && typeof context.rollRequestId === 'string'
          ? context.rollRequestId
          : undefined;
      if (suppliedRollId && suppliedRollId !== rollId)
        throw new ConflictError(
          'This roll is missing or has been superseded by another player turn.',
        );
      // #51: a retry of a completed DM turn replays the stored response instead of
      // generating twice. The key is the reply id the client reserved for the turn
      // (dmReply.messageId), which transport retries resend unchanged; the id is
      // the idempotency key, so the same id means the same turn. The lookup runs
      // after the roll-mismatch throw above, so a reused id with a different roll
      // still gets the 409 the roll guard exists to return. It runs inside this
      // transaction behind the player-row lock, so a sequential retry — the
      // lost-response case — always sees a committed cache entry. The lock does
      // NOT serialize plain-turn generation itself: generation runs after this
      // transaction commits, so two simultaneous same-id submits can both
      // generate, and the duplicate's own provisional persist can replace the
      // row's context after the winner's write (#2218 reconcile), so the
      // canonical-body property is best-effort under concurrency, guaranteed
      // for sequential retries.
      // The cache lives in the DM row's context: a client save replaces that
      // context wholesale, dropping an entry cached before the save, but a
      // duplicate arriving after the save re-caches on completion. Turns the
      // server never persists have no row to cache onto (see the store below)
      // and regenerate on retry.
      if (requestedReplyId) {
        const [dmRow] = await tx
          .select({ context: dialogueHistory.context })
          .from(dialogueHistory)
          .where(
            and(
              eq(dialogueHistory.id, requestedReplyId),
              eq(dialogueHistory.sessionId, sessionId),
              eq(dialogueHistory.speakerType, 'dm'),
            ),
          )
          .limit(1);
        const rowContext = dmRow?.context as Record<string, unknown> | null;
        const cached = asCachedTurnResponse(rowContext?.[CACHED_TURN_RESPONSE_KEY]);
        if (cached) {
          // #1270: the cache is bound to the input it was generated for. A
          // reused reply id with a different input is a different turn: 409,
          // never the old body. Rows cached before the binding key existed
          // carry no binding and still replay.
          if (
            rowContext &&
            CACHED_TURN_RESPONSE_INPUT_KEY in rowContext &&
            rowContext[CACHED_TURN_RESPONSE_INPUT_KEY] !== (playerInput ?? null)
          )
            throw new ConflictError('This reply id was already used for a different turn.');
          return { guarded: true as const, response: cached as T };
        }
      }
      if (!rollId || (!suppliedRollId && playerInput !== answer?.message))
        return { guarded: false as const };
      // #1270: a roll result replays only when it passes the same
      // exclusion as a cached turn response — a degraded (or error) roll
      // result frozen during a provider outage must regenerate, not replay.
      const cached = asCachedTurnResponse(context?.rollTurnResult);
      if (cached) return { guarded: true as const, response: cached as T };
      const replyId = requestedReplyId ?? crypto.randomUUID();
      return transactionContext.run({ database: tx, afterCommit }, async () => {
        const response = await generate(replyId);
        // Cache the turn result for replay on the guarded path. The guarded path only runs
        // for roll turns, and the cached response carries the canonical reply id — a retry
        // replays it instead of generating twice. Unconditional (not gated on the response
        // carrying dmReplyPersisted) so turns from pre-fix clients, which send no dmReply,
        // get the same dedupe as current clients. #1270: still never freeze a
        // degraded or error result — the lookup above would skip it anyway,
        // so a degraded roll turn is left uncached and its retry regenerates.
        if (asCachedTurnResponse(response)) {
          await tx
            .update(dialogueHistory)
            .set({ context: { ...context, rollTurnResult: response } })
            .where(eq(dialogueHistory.id, answer!.id));
        }
        return { guarded: true as const, response };
      });
    });
    for (const publish of afterCommit) publish();
    const response = result.guarded ? result.response : await generate();
    // #51: keep the completed response under the turn's reply id for a retry to
    // replay, and return whatever the row now holds: a concurrent duplicate
    // that also generated replays the first-completed body. Best-effort and
    // first-wins; error and degraded bodies are never cached, so a failed turn
    // stays retryable.
    if (requestedReplyId) {
      const cacheable = asCachedTurnResponse(response);
      if (cacheable) {
        const replay = await cacheTurnResponseAndReplay(
          sessionId,
          requestedReplyId,
          cacheable,
          playerInput ?? null,
        );
        if (replay) return replay as T;
      }
    }
    return response;
  }

  /**
   * Get recent messages for session (paginated)
   */
  static async getRecentMessages(
    sessionId: string,
    userId: string,
    limit: number = 50,
    offset: number = 0,
  ): Promise<MessagePage> {
    // ⚡ Bolt: Parallelize session verification and combined message/count query to reduce total latency.
    // Reducing database round-trips from 3 to 2 by using PostgreSQL window function count(*) OVER().
    const [session, messagesWithCount] = await Promise.all([
      db.query.gameSessions.findFirst({
        where: (session, { and, eq }) =>
          and(eq(session.id, sessionId), getOwnershipCondition(userId, session)),
        columns: { id: true }, // ⚡ Bolt: Only fetch ID for existence/ownership check
      }),
      db
        .select({
          message: dialogueHistory,
          totalCount: sql<number>`(count(*) OVER())::int`.as('total_count'),
        })
        .from(dialogueHistory)
        .where(
          and(
            eq(dialogueHistory.sessionId, sessionId),
            // 🛡️ Sentinel: Incorporate ownership check directly into the dialogue history query
            // for defense-in-depth, ensuring no messages are leaked even if session check is bypassed.
            exists(
              db
                .select()
                .from(gameSessions)
                .where(
                  and(
                    eq(gameSessions.id, dialogueHistory.sessionId),
                    getOwnershipCondition(userId),
                  ),
                ),
            ),
          ),
        )
        .orderBy(...NEWEST_FIRST)
        .limit(limit)
        .offset(offset),
    ]);

    if (!session) {
      throw new NotFoundError('Session', sessionId);
    }

    const total = messagesWithCount[0]?.totalCount || 0;
    const hasMore = offset + limit < total;

    return {
      messages: messagesWithCount.map((r) => r.message).reverse(),
      hasMore,
      total,
    };
  }
}
