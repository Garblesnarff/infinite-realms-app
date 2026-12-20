/**
 * #2069: `GET /v1/sessions/:id/journal` says whether each authored handout has an image object, so
 * the client asks only for images that exist.
 *
 * The route, its mapper (`entryFromRow`) and the image index are the real ones. Only what cannot run
 * in a unit test is replaced: authentication, the `db` select chain (it returns the shared
 * fixture's rows), session ownership, and the storage listing. The listing is a stub that counts
 * calls, so no storage request is made.
 */
import { beforeEach, describe, expect, it, mock } from 'bun:test';
import { Elysia } from 'elysia';

import {
  HANDOUT_FIXTURE_FOLDER,
  HANDOUT_FIXTURE_FOLDER_LISTING,
  HANDOUT_JOURNAL_ROWS,
  HANDOUT_JOURNAL_WIRE,
} from '../../../../../shared/test-fixtures/handout-journal-entries';

const noopLogger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

mock.module('../../../lib/env.js', () => ({
  env: {
    DATABASE_URL: 'postgres://localhost/test',
    PORT: '3000',
    CORS_ORIGIN: 'http://localhost:3000',
    WORKOS_CLIENT_ID: 'client_test',
  },
}));
mock.module('../../../lib/logger.js', () => ({ logger: noopLogger }));
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId: 'user-1', email: 'user@example.test', plan: 'free' },
    error: null,
  }),
}));
mock.module('../../../lib/db.js', () => ({ sql: async () => [] }));

let journalRows: Array<{
  entry: Record<string, unknown>;
  sessionNumber: number;
  recipient: string;
}> = [];
const select: Record<string, unknown> = {
  from: () => select,
  innerJoin: () => select,
  leftJoin: () => select,
  where: () => select,
  orderBy: async () => journalRows,
};
mock.module('../../../../../db/client.js', () => ({ db: { select: () => select } }));
mock.module('../combat/helpers.js', () => ({ verifySessionOwnership: async () => ({}) }));
mock.module('../../../services/collaboration/room-manager.js', () => ({ broadcastToRoom() {} }));
mock.module('../../../services/dm/handout-ledger-service.js', () => ({
  recordHandoutPossessionFact: async () => {},
}));
mock.module('../../../services/llm-provider-service.js', () => ({
  LLMProviderService: { generate: async () => ({ error: 'unused' }) },
}));

const { createHandoutRoutes } = await import('../handouts.js');

const rowsFromFixture = () =>
  HANDOUT_JOURNAL_ROWS.map((entry) => ({ entry, sessionNumber: 1, recipient: 'Mara Vell' }));

const listCalls: string[] = [];
let listing: (folder: string) => Promise<string[]> = async () => HANDOUT_FIXTURE_FOLDER_LISTING;

const readJournal = async (app: { handle: (request: Request) => Response | Promise<Response> }) => {
  const response = await app.handle(
    new Request('http://localhost/v1/sessions/session-1/journal', {
      headers: { authorization: 'Bearer valid-user-token' },
    }),
  );
  return { status: response.status, body: (await response.json()) as { entries: unknown[] } };
};

const mountRoutes = () =>
  new Elysia().use(
    createHandoutRoutes({
      sessionOwnership: async () =>
        ({
          success: true,
          session: { id: 'session-1', campaignId: 'campaign-1', characterId: null },
        }) as never,
      listHandoutFolder: async (folder) => {
        listCalls.push(folder);
        return listing(folder);
      },
    }),
  );

beforeEach(() => {
  journalRows = rowsFromFixture();
  listCalls.length = 0;
  listing = async () => HANDOUT_FIXTURE_FOLDER_LISTING;
});

describe('GET /v1/sessions/:id/journal handout images (#2069)', () => {
  it('marks the handout with an object and the one without, from one listing of the folder', async () => {
    const { status, body } = await readJournal(mountRoutes());

    expect(status).toBe(200);
    expect(body.entries).toEqual(HANDOUT_JOURNAL_WIRE as unknown as unknown[]);
    expect(listCalls).toEqual([HANDOUT_FIXTURE_FOLDER]);
  });

  it('does not list storage again when the Journal is read again', async () => {
    const app = mountRoutes();
    await readJournal(app);
    const second = await readJournal(app);

    expect(second.body.entries).toEqual(HANDOUT_JOURNAL_WIRE as unknown as unknown[]);
    expect(listCalls).toHaveLength(1);
  });

  it('answers 200 with no image for every handout when storage cannot be listed', async () => {
    listing = async () => {
      throw new Error('storage unavailable');
    };
    const { status, body } = await readJournal(mountRoutes());

    expect(status).toBe(200);
    expect(
      (body.entries as Array<{ imageAvailable: boolean; title: string }>).map(
        (e) => e.imageAvailable,
      ),
    ).toEqual([false, false]);
  });

  it('answers inside the bound, with the handouts as text, when the storage listing never answers', async () => {
    listing = () => new Promise<string[]>(() => {});
    const started = Date.now();
    const { status, body } = await readJournal(mountRoutes());

    expect(Date.now() - started).toBeLessThan(3000);
    expect(status).toBe(200);
    expect(
      (body.entries as Array<{ imageAvailable: boolean }>).map((entry) => entry.imageAvailable),
    ).toEqual([false, false]);
  });

  it('does not touch storage for improvised handouts, which have no image path', async () => {
    journalRows = [
      {
        entry: {
          ...HANDOUT_JOURNAL_ROWS[0],
          handoutMode: 'improvised',
          handoutKey: null,
          assetPath: null,
        },
        sessionNumber: 1,
        recipient: 'Mara Vell',
      },
    ];
    const { status, body } = await readJournal(mountRoutes());

    expect(status).toBe(200);
    expect(body.entries).toMatchObject([
      { mode: 'improvised', assetPath: null, imageAvailable: false },
    ]);
    expect(listCalls).toEqual([]);
  });
});
