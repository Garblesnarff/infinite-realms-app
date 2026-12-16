import { afterAll, beforeAll, expect, it, mock } from 'bun:test';
import { eq } from 'drizzle-orm';

import { campaigns, dialogueHistory, gameSessions } from '../../../../../db/schema/index';
import {
  isPlayerMessageNewest,
  NEWEST_CHECK_PAGE_SIZE,
} from '../../../../../shared/newest-session-message';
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
  },
);
