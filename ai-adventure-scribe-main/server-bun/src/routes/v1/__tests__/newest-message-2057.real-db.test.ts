import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';

import {
  campaigns,
  dialogueHistory,
  dmReplyRecords,
  gameSessions,
} from '../../../../../db/schema/index';
import {
  isPlayerMessageNewest,
  NEWEST_CHECK_PAGE_SIZE,
} from '../../../../../shared/newest-session-message';
import {
  LATE_STORY_IDS,
  lateStoryWireBody,
} from '../../../../../shared/test-fixtures/late-story-2234';
import {
  LONG_SESSION_ROW_COUNT,
  ORPHANED_PLAYER_ROW_ID,
  longSessionRows,
  routePage,
} from '../../../../../shared/test-fixtures/newest-message-2057';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db';

let userId = '';
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId, email: 'user@example.test', plan: 'free' },
    error: null,
  }),
}));
if (hasRealDb) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  process.env.CORS_ORIGIN ??= 'http://localhost:5173';
  process.env.WORKOS_API_KEY ??= 'test-workos-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';
  process.env.PORT ??= '8888';
}

describeWithDb(
  '#2057 the newest-message check on a session over 50 rows, through the real route',
  () => {
    let campaignId = '';
    let sessionId = '';
    let app: { handle: (request: Request) => Promise<Response> };
    const rows = longSessionRows();

    /** One real `GET /v1/sessions/:id/messages?offset=&limit=` read. */
    const readPage = async (
      offset: number,
      limit: number,
    ): Promise<{ messages: Array<{ id: string; speaker_type: string }>; total: number }> => {
      const response = await app.handle(
        new Request(
          `http://localhost/v1/sessions/${sessionId}/messages?offset=${offset}&limit=${limit}`,
        ),
      );
      expect(response.status).toBe(200);
      return response.json();
    };

    beforeAll(async () => {
      userId = testId('newest-2057-owner');
      [{ id: campaignId }] = await realDb()
        .insert(campaigns)
        .values({ userId, name: testId('newest-2057-campaign') })
        .returning({ id: campaigns.id });
      [{ id: sessionId }] = await realDb()
        .insert(gameSessions)
        .values({ campaignId, sessionNumber: 1, status: 'active' })
        .returning({ id: gameSessions.id });
      await realDb()
        .insert(dialogueHistory)
        .values(
          rows.map((row) => ({
            id: row.id,
            sessionId,
            speakerType: row.speaker_type,
            message: row.message,
            timestamp: new Date(row.timestamp),
            context: row.context,
          })),
        );
      const { createRequestPipelineApp, sessionMessageRoutes } = await importWithRealDb(
        async () => ({
          ...(await import('../../../http-pipeline')),
          ...(await import('../session-messages')),
        }),
      );
      app = createRequestPipelineApp().use(sessionMessageRoutes);
    });

    afterAll(async () => {
      await realDb().delete(dialogueHistory).where(eq(dialogueHistory.sessionId, sessionId));
      await realDb().delete(gameSessions).where(eq(gameSessions.id, sessionId));
      await realDb().delete(campaigns).where(eq(campaigns.id, campaignId));
      await closeRealDb();
    });

    it('the route pages the session exactly as the fixture model the client tests use', async () => {
      expect(LONG_SESSION_ROW_COUNT).toBeGreaterThan(NEWEST_CHECK_PAGE_SIZE);
      for (const offset of [0, NEWEST_CHECK_PAGE_SIZE, NEWEST_CHECK_PAGE_SIZE * 2]) {
        const page = await readPage(offset, NEWEST_CHECK_PAGE_SIZE);
        const model = routePage(rows, offset, NEWEST_CHECK_PAGE_SIZE);
        expect(page.total).toBe(model.total);
        expect(page.messages.map((message) => message.id)).toEqual(
          model.messages.map((row) => row.id),
        );
      }
    });

    it('answers true when the player message is the newest turn', async () => {
      const reads: Array<[number, number]> = [];
      const newest = await isPlayerMessageNewest(async (offset, limit) => {
        reads.push([offset, limit]);
        return readPage(offset, limit);
      }, ORPHANED_PLAYER_ROW_ID);

      expect(newest).toBe(true);
      // One read of the newest page answers it.
      expect(reads).toEqual([[0, NEWEST_CHECK_PAGE_SIZE]]);
    });

    it('answers false for an older player message that has a reply', async () => {
      const olderPlayerRow = rows.find((row) => row.speaker_type === 'player');
      if (!olderPlayerRow) throw new Error('fixture has no player row');

      expect(await isPlayerMessageNewest(readPage, olderPlayerRow.id)).toBe(false);
    });

    describe('#2234 the order of the rows, through the real route', () => {
      const { player1, engine1, npc1, engine2, story1 } = LATE_STORY_IDS;
      const sessions: string[] = [];
      let session = '';

      beforeEach(async () => {
        const [row] = await realDb()
          .insert(gameSessions)
          .values({ campaignId, sessionNumber: sessions.length + 2, status: 'active' })
          .returning({ id: gameSessions.id });
        session = row.id;
        sessions.push(session);
      });
      afterEach(async () => {
        await realDb().delete(dmReplyRecords).where(inArray(dmReplyRecords.sessionId, sessions));
        await realDb().delete(dialogueHistory).where(inArray(dialogueHistory.sessionId, sessions));
      });
      afterAll(async () => {
        await realDb().delete(gameSessions).where(inArray(gameSessions.id, sessions));
      });

      type Row = { id: string; message: string; context: Record<string, unknown> | null };
      const save = async (body: Record<string, unknown>): Promise<Row> => {
        const response = await app.handle(
          new Request(`http://localhost/v1/sessions/${session}/messages`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
        );
        expect(response.status).toBe(200);
        return ((await response.json()) as { messages: Row[] }).messages[0];
      };
      const read = async (limit = 50, offset = 0): Promise<Row[]> => {
        const response = await app.handle(
          new Request(
            `http://localhost/v1/sessions/${session}/messages?limit=${limit}&offset=${offset}`,
          ),
        );
        expect(response.status).toBe(200);
        return ((await response.json()) as { messages: Row[] }).messages;
      };
      const idsOf = (rows: Row[]) => rows.map((row) => row.id);
      /** A system row here is a row of the fight, with the two ids that `storeEngineRow` puts on it. */
      const line = (id: string, speaker: string, timestamp = '2026-12-24T19:00:00.000Z') =>
        save({
          id,
          speaker_type: speaker,
          message: `row ${id}`,
          timestamp,
          ...(speaker === 'system'
            ? { context: { combatEncounterId: session, actionId: `action-${id}` } }
            : {}),
        });
      const saveTwoTurns = async (): Promise<Row> => {
        await line(player1, 'player');
        await line(engine1, 'system', '2026-12-24T19:00:01.000Z');
        await line(npc1, 'system', '2026-12-24T19:00:02.000Z');
        await line(engine2, 'system', '2026-12-24T19:00:20.000Z');
        return save(lateStoryWireBody);
      };

      it('a story that is saved late stands above the next turn', async () => {
        const saved = await saveTwoTurns();
        expect(idsOf(await read())).toEqual([player1, engine1, npc1, story1, engine2]);
        expect(saved.context).toMatchObject({ tellsThroughRowId: npc1, tellsThroughSequence: 3 });
      });

      it('no row is lost or shown twice when a story moves up over a page border', async () => {
        await saveTwoTurns();
        const all = idsOf(await read());
        for (let limit = 1; limit <= all.length; limit += 1) {
          const pages: string[] = [];
          for (let offset = 0; offset < all.length; offset += limit) {
            pages.unshift(...idsOf(await read(limit, offset)));
          }
          expect(pages).toEqual(all);
        }
      });

      it('a client clock that is 10 minutes slow does not move a row', async () => {
        await line(engine1, 'system', '2026-12-24T19:10:00.000Z');
        await line(player1, 'player', '2026-12-24T19:00:00.000Z');
        await line(npc1, 'system', '2026-12-24T19:10:01.000Z');
        expect(idsOf(await read())).toEqual([engine1, player1, npc1]);
      });

      it('the number comes from the row in this session, never from the caller', async () => {
        await line(player1, 'player');
        await line(engine1, 'system');
        const inOtherSession = rows[0].id;
        for (const [index, tellsThroughRowId] of [
          inOtherSession,
          'not a uuid',
          '',
          7,
          { id: player1 },
        ].entries()) {
          const saved = await save({
            ...lateStoryWireBody,
            id: `22340000-0000-4000-8000-0000000001${index}0`,
            context: { intent: 'response', tellsThroughRowId, tellsThroughSequence: 0 },
          });
          expect(saved.context).toEqual({ intent: 'response' });
        }
        expect(idsOf(await read())[0]).toBe(player1);
        const right = await save({
          ...lateStoryWireBody,
          context: { tellsThroughRowId: player1, tellsThroughSequence: -5 },
        });
        expect(right.context).toEqual({ tellsThroughRowId: player1, tellsThroughSequence: 1 });
      });

      it('stories of the same row stand in the order of their save', async () => {
        await saveTwoTurns();
        const second = '22340000-0000-4000-8000-000000000006';
        await save({ ...lateStoryWireBody, id: second });
        expect(idsOf(await read())).toEqual([player1, engine1, npc1, story1, second, engine2]);
      });

      /** The purse lines of a reply, written by the server while it makes that reply. */
      const goldLine = async (storyReplyId: string, purse = 4) => {
        const { characters, storyItemEvents } = await import('../../../../../db/schema/index');
        const { ensureGoldNotices, GOLD_REFUSED } = await importWithRealDb(
          () => import('../../../services/dm/story-gold'),
        );
        const [{ id: characterId }] = await realDb()
          .insert(characters)
          .values({ userId, name: testId('newest-2057-hero') })
          .returning({ id: characters.id });
        const playerMessageAt = new Date();
        await realDb().insert(storyItemEvents).values({
          characterId,
          sessionId: session,
          playerMessageAt,
          itemName: GOLD_REFUSED,
          change: 'lose',
          quantity: 10,
        });
        await ensureGoldNotices({
          sessionId: session,
          userId,
          characterId,
          playerMessageAt,
          storyReplyId,
          purse,
        });
        await realDb().delete(characters).where(eq(characters.id, characterId));
        const written = (await read()).find((row) => row.context?.storyReplyId === storyReplyId);
        expect(written?.message).toContain('Not enough gold: 10 gp needed, you have 4 gp');
        return written!.id;
      };

      it('a refused price moves up with its late reply', async () => {
        await line(player1, 'player');
        await line(npc1, 'system');
        const [player2, story2] = [6, 7].map((n) => `22340000-0000-4000-8000-00000000000${n}`);
        await line(player2, 'player');
        const refusal = await goldLine(story1);
        await line(story2, 'dm');
        expect(idsOf(await read())).toEqual([player1, npc1, player2, refusal, story2]);
        await save(lateStoryWireBody);
        const right = [player1, npc1, refusal, story1, player2, story2];
        expect(idsOf(await read())).toEqual(right);
        // The tab reads the same rows in the same order.
        const { inDialogueOrder } = await import('../../../../../shared/dialogue-order');
        const rowsOfTab = (await read()).map((row) => ({
          ...row,
          sequenceNumber: (row as unknown as { sequence_number: number }).sequence_number,
        }));
        expect(inDialogueOrder([...rowsOfTab].reverse()).map((row) => row.id)).toEqual(right);
      });

      it('a refused price that is written after its late reply stands with it', async () => {
        await saveTwoTurns();
        const refusal = await goldLine(story1);
        expect(idsOf(await read())).toEqual([player1, engine1, npc1, story1, refusal, engine2]);
      });

      it('a client cannot tie a row to a reply', async () => {
        await saveTwoTurns();
        const saved = await save({
          id: '22340000-0000-4000-8000-000000000008',
          speaker_type: 'system',
          message: 'mine',
          context: { intent: 'x', storyReplyId: story1 },
        });
        expect(saved.context).toEqual({ intent: 'x' });
      });

      it('a held reply that the watchdog publishes stands above the seating line', async () => {
        await line(player1, 'player');
        const { postgresDmReplyRecordStore, scheduleDmReplyWatchdog } = await importWithRealDb(
          () => import('../../../services/dm/dm-reply-persistence'),
        );
        await postgresDmReplyRecordStore.insertHeld({
          id: story1,
          sessionId: session,
          userId,
          text: lateStoryWireBody.message,
          envelope: null,
        });
        await new Promise((resolve) => setTimeout(resolve, 20));
        await line(engine1, 'system');
        await line(npc1, 'system');
        await scheduleDmReplyWatchdog({
          sessionId: session,
          userId,
          messageId: story1,
          delayMs: 1,
          reason: 'generate_completed',
          generatedAt: new Date(),
          replyRecords: postgresDmReplyRecordStore,
          heldReplyDeps: {
            confirmedSince: async () => true,
            pendingEntryExpired: async () => false,
            declinedActorKeys: async () => [],
          },
        });
        expect(idsOf(await read())).toEqual([player1, story1, engine1, npc1]);
      });

      it('the reply that waited for the start of the fight stands above the seating line', async () => {
        await line(player1, 'player');
        await realDb()
          .insert(dmReplyRecords)
          .values({
            id: story1,
            sessionId: session,
            userId,
            state: 'ready',
            text: lateStoryWireBody.message,
            createdAt: new Date(Date.now() + 5),
            // Old enough for the retry of a write that failed.
            updatedAt: new Date(Date.now() - 60 * 60_000),
          });
        await new Promise((resolve) => setTimeout(resolve, 20));
        await line(engine1, 'system');
        const { expireStaleHeldReplies } = await importWithRealDb(
          () => import('../../../services/dm/dm-reply-persistence'),
        );
        await expireStaleHeldReplies({ sessionId: session, userId });
        expect(idsOf(await read())).toEqual([player1, story1, engine1]);

        // The client's own save of the same reply names no row: the place stays.
        const { tellsThroughRowId: _none, ...context } = lateStoryWireBody.context;
        const final = await save({ ...lateStoryWireBody, message: 'The final text.', context });
        expect(final).toMatchObject({ id: story1, message: 'The final text.' });
        expect(idsOf(await read())).toEqual([player1, story1, engine1]);
      });
    });
  },
);
