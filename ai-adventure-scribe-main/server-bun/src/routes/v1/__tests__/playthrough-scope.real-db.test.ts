/* eslint-disable max-lines -- one campaign, two characters and their sessions are shared by every
   assertion; splitting it would rebuild the same fixture in each file. */
/**
 * #2484: what a playthrough owns. A playthrough is one character in one campaign.
 *
 * A second character in the same campaign must start a fresh story: its memories, history,
 * "Previously On" recap and journal are its own. One character resuming a session, or opening a
 * continuation session, must keep exactly its own.
 *
 * Every request goes through the real routes, mounted the way `app.ts` mounts them, against real
 * PostgreSQL: the leaks this guards against were WHERE clauses (campaign id where character id
 * belonged), which a mocked `db` cannot run. Only authentication is faked, because WorkOS cannot
 * be reached from a test. It refuses every target except the dedicated local/CI Postgres because
 * it writes fixtures.
 *
 * Wire bodies follow the client's own producers: the shared fixtures for the opening scene and
 * the opening memories (`initial-greeting-save.ts`, `continuation-session-init-save.ts`), the
 * session body `use-session-management.ts` / `use-session-initialization.ts` send, the handout
 * body `userDataApi.applyDmHandoutActions` sends, and the tRPC URL `use-initial-greeting.ts`
 * fetches. Chronicle rows carry every column `POST /v1/sessions/:id/complete` writes on success.
 */
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import { and, eq, inArray, like } from 'drizzle-orm';

import {
  campaigns,
  campaignChunks,
  campaignJournalEntries,
  characters,
  characterStats,
  characterSpellSlots,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  gameSessions,
  memories,
  npcs,
  tacticalMaps,
  sessionChronicles,
  spellSlotUsageLog,
  starterCampaigns,
} from '../../../../../db/schema/index';
import { handoutAssetPath } from '../../../../../shared/handout-asset-path';
import { IR_VOICES } from '../../../../../shared/npc-voices';
import { initialMemoryWireBodies } from '../../../../../shared/test-fixtures/continuation-session-init-save';
import { initialGreetingWireBody } from '../../../../../shared/test-fixtures/initial-greeting-save';
import { npcVoiceCastSegments } from '../../../../../shared/test-fixtures/npc-voice-cast';
import {
  PLANTED_NPC_CONTENT,
  plantedMemoryWireBodies,
} from '../../../../../shared/test-fixtures/planted-fact-memories';
import { setRngSeed } from '../../../lib/rng.js';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  realDbUrl,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

import type { CastSegment } from '../../../../../shared/npc-voices';
import type { TacticalMap } from '../../../tactical/types.js';

if (hasRealDb) {
  const target = new URL(realDbUrl);
  if (target.hostname !== '127.0.0.1' || target.port !== '55432') {
    throw new Error(
      `[playthrough-scope] refusing real-DB fixtures against ${target.hostname}:${target.port}; use the dedicated Postgres at 127.0.0.1:55432`,
    );
  }
}

// One default rate-limit bucket serves every routed call in this file; it spent the whole minute
// before #318 added a session-2 test, so later tests got 429. The app reads these at its dynamic
// import below, so they are set first (as combat-entry-pending.real-db.test.ts does for the LLM
// limits).
for (const plan of ['FREE', 'PRO', 'ENTERPRISE']) {
  process.env[`RATE_LIMIT_DEFAULT_IP_${plan}`] ??= '10000';
  process.env[`RATE_LIMIT_DEFAULT_USER_${plan}`] ??= '10000';
}
process.env.PORT ??= '8893';
process.env.CORS_ORIGIN ??= 'http://localhost:8891';
process.env.WORKOS_API_KEY ??= 'test-workos-key';
process.env.WORKOS_CLIENT_ID ??= 'test-workos-client';
process.env.NODE_ENV ??= 'test';

const USER_PREFIX = 'playthrough-scope-user-';
const userId = `${USER_PREFIX}${process.pid}`;

// Only authentication is replaced: a bearer of `Bearer <userId>` is that user.
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => {
    const token = request.headers.get('authorization')?.replace(/^Bearer /, '');
    return token?.startsWith(USER_PREFIX)
      ? { user: { userId: token, email: 'player@example.test', plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' };
  },
}));

// Production auth startup wraps this same SQL client in Drizzle, changing its JSON serializers.
await importWithRealDb(() => import('../../../lib/drizzle.js'));

const { createRequestPipelineApp } = await importWithRealDb(
  () => import('../../../http-pipeline.js'),
);
const { worldBuilderRoutes } = await importWithRealDb(() => import('../world-builder.js'));
const { issue1784DataRoutes } = await importWithRealDb(() => import('../issue-1784-data.js'));
const { sessionsRoutes } = await importWithRealDb(() => import('../sessions.js'));
const { sessionMessageRoutes } = await importWithRealDb(() => import('../session-messages.js'));
const { memoryRoutes } = await importWithRealDb(() => import('../memories.js'));
const { createHandoutRoutes } = await importWithRealDb(() => import('../handouts.js'));
const { tacticalMapRoutes } = await importWithRealDb(() => import('../tactical-maps.js'));
const { combatRoutes } = await importWithRealDb(() => import('../combat/index.js'));
const { appRouter } = await importWithRealDb(() => import('../../../trpc/root.js'));
const { db } = await importWithRealDb(() => import('../../../../../db/client.js'));

if (!hasRealDb) {
  console.warn(
    '[playthrough-scope] SKIPPED: set TEST_DATABASE_URL to the dedicated Postgres at 127.0.0.1:55432 to run these.',
  );
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

// What the stubbed storage listing answers per folder, and every folder it was asked about.
const handoutFolderListings = new Map<string, string[]>();
const handoutFolderListCalls: string[] = [];

describeWithDb('a playthrough is one character in one campaign (#2484)', () => {
  const database = hasRealDb ? realDb() : (null as unknown as ReturnType<typeof realDb>);
  const savedEnv = new Map<string, string | undefined>();
  // No embedding key or alert webhook: memory writes fire an embedding off the request's clock.
  const EMBEDDING_ENV = ['GOOGLE_GEMINI_API_KEY', 'GOOGLE_API_KEY', 'SLACK_ALERT_WEBHOOK_URL'];

  let app: { handle: (request: Request) => Response | Promise<Response> };
  let campaignId = '';
  let aliceId = '';
  let bobId = '';

  const call = async (method: string, path: string, body?: unknown, caller = userId) => {
    const response = await app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: { authorization: `Bearer ${caller}`, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    return { status: response.status, json: (await response.json()) as Json };
  };

  /** #2326: a running session is opened again, so a new one needs the old one to be over. */
  const endRunning = async (characterId: string) => {
    await database
      .update(gameSessions)
      .set({ status: 'completed', endTime: new Date() })
      .where(and(eq(gameSessions.characterId, characterId), eq(gameSessions.status, 'active')));
  };

  /** What `use-session-management.ts` sends for a character's first session. */
  const startFirstSession = async (characterId: string) => {
    await endRunning(characterId);
    const { status, json } = await call('POST', '/v1/sessions', {
      session_number: 1,
      status: 'active',
      campaign_id: campaignId,
      character_id: characterId,
      turn_count: 0,
      current_scene_description: 'The adventure begins...',
      session_notes: '',
      starter_campaign_id: null,
    });
    expect(status).toBe(201);
    return json.id as string;
  };

  /** What `use-session-initialization.ts` sends to continue from a completed session. */
  const continueSession = async (characterId: string, previousNumber: number) => {
    await endRunning(characterId);
    const { status, json } = await call('POST', '/v1/sessions', {
      session_number: previousNumber + 1,
      status: 'active',
      campaign_id: campaignId,
      character_id: characterId,
      turn_count: 0,
      current_scene_description: 'Continuing your adventure...',
      session_notes: `Continuing from Session ${previousNumber}`,
      starter_campaign_id: null,
    });
    expect(status).toBe(201);
    return json.id as string;
  };

  const complete = async (sessionId: string) =>
    expect((await call('POST', `/v1/sessions/${sessionId}/complete`, {})).status).toBe(200);

  /** The opening scene, in this hero's own words, in the shared client wire shape. */
  const saveGreeting = async (sessionId: string, id: string, text: string) => {
    const { status } = await call('POST', `/v1/sessions/${sessionId}/messages`, {
      ...initialGreetingWireBody(id),
      message: text,
    });
    expect(status).toBe(200);
  };

  /** The four opening memories, one request each as `useMemoryCreation` posts them. */
  const saveOpeningMemories = async (sessionId: string, hero: string) => {
    for (const wire of initialMemoryWireBodies(sessionId)) {
      const { status } = await call('POST', '/v1/memories', {
        ...wire,
        content: `${hero}: ${wire.content as string}`,
      });
      expect(status).toBe(200);
    }
  };

  const memoriesOf = async (sessionId: string) => {
    const { status, json } = await call('GET', `/v1/memories?session_id=${sessionId}`);
    expect(status).toBe(200);
    return (json as unknown as Json[]).map((memory) => memory.content as string);
  };

  const historyOf = async (sessionId: string) => {
    const { status, json } = await call('GET', `/v1/sessions/${sessionId}/messages`);
    expect(status).toBe(200);
    return (json.messages as Json[]).map((message) => message.message as string);
  };

  const handoutTitlesIn = async (sessionId: string) => {
    const { status, json } = await call('GET', `/v1/sessions/${sessionId}/journal`);
    expect(status).toBe(200);
    return (json.entries as Json[]).map((entry) => entry.title as string);
  };

  /** What `dm-actions-handler.ts` posts when the DM hands the player a document. */
  const deliverHandout = async (sessionId: string, title: string) => {
    const { status, json } = await call('POST', `/v1/sessions/${sessionId}/handout-actions`, {
      actions: [
        {
          mode: 'improvised',
          key: null,
          title,
          body: `${title}, in full.`,
          giver: 'The Innkeeper',
        },
      ],
    });
    expect(status).toBe(200);
    expect(json.degraded).toEqual([]);
  };

  /** A chronicle row with every column the complete-session job writes when it succeeds. */
  const saveReadyChronicle = async (sessionId: string, previouslyOn: string) => {
    await database.insert(sessionChronicles).values({
      sessionId,
      userId,
      status: 'ready',
      chronicleText: `Chapter text. ${previouslyOn}`,
      chapterTitle: 'A Chapter',
      previouslyOn,
      illustrationUrl: null,
      shareToken: testId('share').padEnd(32, 'x').slice(0, 32),
      generatedAt: new Date(),
    });
  };

  /** The request `use-initial-greeting.ts` sends, through the real tRPC mount. */
  const previouslyOn = async (sessionId: string): Promise<string | null> => {
    const input = encodeURIComponent(JSON.stringify({ newSessionId: sessionId, campaignId }));
    const response = await app.handle(
      new Request(`http://localhost/api/trpc/chronicles.getPreviouslyOn?input=${input}`, {
        headers: { authorization: `Bearer ${userId}` },
      }),
    );
    expect(response.status).toBe(200);
    const json = (await response.json()) as Json;
    return json.result.data?.previouslyOn ?? null;
  };

  const removeFixtures = async () => {
    const owned = await database
      .select({ id: campaigns.id })
      .from(campaigns)
      .where(like(campaigns.userId, `${USER_PREFIX}%`));
    // Sessions, memories, history, journal rows and chronicles go with the campaign.
    if (owned.length > 0) {
      await database.delete(campaigns).where(
        inArray(
          campaigns.id,
          owned.map((row) => row.id),
        ),
      );
    }
    await database.delete(characters).where(like(characters.userId, `${USER_PREFIX}%`));
  };

  test('two same-named NPCs do not fail the cast turn; the ambiguous line keeps its category voice (#729)', async () => {
    const hero = await database
      .insert(characters)
      .values({ userId, ownerId: userId, campaignId, name: 'Guard Hero' })
      .returning();
    const session = await startFirstSession(hero[0].id);
    const { sql } = await import('../../../lib/db.js');
    await sql`INSERT INTO npcs (campaign_id, name, description) VALUES
      (${campaignId}, 'Guard', 'Gate guard at the north wall'),
      (${campaignId}, 'Guard', 'Guard captain at the keep')`;
    const turn = await call('POST', `/v1/sessions/${session}/voice-cast`, {
      segments: [
        { type: 'dm', text: 'Torches gutter at the gate.' },
        { type: 'character', text: 'Halt!', character: 'Guard', voice_category: 'guard' },
      ],
    });
    expect(turn.status).toBe(200);
    const [narration, guard] = turn.json as unknown as CastSegment[];
    expect(narration.voice_id).toBe('narrator');
    expect(guard.npc_id).toBeNull();
    expect(guard.voice_id).toBeNull();
    expect(guard.voice_muted).toBe(false);
    expect(guard.character).toBe('Guard');
    const [reservation] = await sql`
      SELECT config_value, jsonb_typeof(config_value) AS value_type
      FROM session_config WHERE session_id = ${session} AND config_key LIKE 'npc-voice-scene:%'
    `;
    expect(reservation.value_type).toBe('object');
    expect(reservation.config_value).toEqual({ npc_ids: [] });
  });

  test('campaign NPC voices persist through the real route across two sessions (#729)', async () => {
    const hero = await database
      .insert(characters)
      .values({ userId, ownerId: userId, campaignId, name: 'Player Hero' })
      .returning();
    const firstSession = await startFirstSession(hero[0].id);
    const nextSession = await continueSession(hero[0].id, 1);
    const { sql } = await import('../../../lib/db.js');
    // SceneService creates maps with these fields and activates one per campaign.
    const activateScene = async (name: string) => {
      await sql`UPDATE scenes SET is_active = false WHERE campaign_id = ${campaignId}`;
      const [created] =
        await sql`INSERT INTO scenes (campaign_id, user_id, name, width, height, is_active)
        VALUES (${campaignId}, ${userId}, ${name}, 20, 20, true) RETURNING id`;
      return String(created.id);
    };
    const squareId = await activateScene('The square');

    const first = await call('POST', `/v1/sessions/${firstSession}/voice-cast`, {
      segments: npcVoiceCastSegments,
    });
    expect(first.status).toBe(200);
    const cast = first.json as unknown as CastSegment[];
    expect(cast[0].voice_id).toBe('narrator');
    expect(cast[4].voice_muted).toBe(true);
    expect(cast[4].npc_id).toBeNull();
    const speakers = cast.slice(1, 4);
    expect(new Set(speakers.map((s) => s.voice_id)).size).toBe(3);
    expect(speakers.every((s) => s.npc_id && s.voice_id !== 'narrator')).toBe(true);
    const second = await call('POST', `/v1/sessions/${nextSession}/voice-cast`, {
      segments: npcVoiceCastSegments.map((segment) => ({
        ...segment,
        voice_category: 'villain_female',
      })),
    });
    expect(second.status).toBe(200);
    expect((second.json as unknown as CastSegment[]).map((s) => [s.npc_id, s.voice_id])).toEqual(
      cast.map((s) => [s.npc_id, s.voice_id]),
    );
    const rows = await sql`SELECT id, voice_id FROM npcs WHERE campaign_id = ${campaignId}`;
    for (const speaker of speakers) {
      expect(rows.find((row) => row.id === speaker.npc_id)?.voice_id).toBe(speaker.voice_id);
      expect(Object.keys(IR_VOICES)).toContain(speaker.voice_id!);
    }
    const unauthorized = await call(
      'POST',
      `/v1/sessions/${firstSession}/voice-cast`,
      { segments: npcVoiceCastSegments },
      `${USER_PREFIX}foreign`,
    );
    expect(unauthorized.status).toBe(404);
    const legacyWrite = await call('POST', `/v1/sessions/${firstSession}/voice-mappings`, {
      character_name: 'Mara',
      voice_id: 'client-selected-voice',
    });
    expect(legacyWrite.status).toBe(403);
    const creation = await call('POST', '/v1/world-builder/npcs', {
      campaign_id: campaignId,
      name: 'Authored Elder',
      occupation: 'elder',
      personality: 'wise',
      voice_id: 'narrator',
    });
    expect(creation.status).toBe(201);
    expect(creation.json.voice_id).toBeNull();
    const stalePatch = await call('PATCH', `/v1/sessions/${firstSession}`, {
      current_scene_description: 'A new header after a reply',
      session_state: {},
    });
    expect(stalePatch.status).toBe(200);
    const authored = await call('POST', `/v1/sessions/${firstSession}/voice-cast`, {
      segments: [
        {
          type: 'character',
          text: 'Listen.',
          character: 'Authored Elder',
          npc_id: creation.json.id,
        },
      ],
    });
    expect(authored.status).toBe(200);
    expect((authored.json as unknown as CastSegment[])[0].voice_id).not.toBe('narrator');
    const foreignNpc = await call('POST', `/v1/sessions/${firstSession}/voice-cast`, {
      segments: [{ type: 'character', text: 'Hi', character: 'Mara', npc_id: crypto.randomUUID() }],
    });
    expect(foreignNpc.status).toBe(200);
    const foreignLine = (foreignNpc.json as unknown as CastSegment[])[0];
    expect(foreignLine.npc_id).toBe(speakers[0].npc_id);
    expect(foreignLine.voice_id).toBe(speakers[0].voice_id);
    const beforeOverflow =
      await sql`SELECT count(*)::int AS count FROM npcs WHERE campaign_id = ${campaignId}`;
    const overflow = await call('POST', `/v1/sessions/${firstSession}/voice-cast`, {
      segments: Array.from({ length: 11 }, (_, i) => ({
        type: 'character',
        text: 'Hi',
        character: `Overflow ${i}`,
      })),
    });
    expect(overflow.status).toBe(409);
    // The first scene still contains its earlier speakers after a stale client state PATCH.
    const config =
      await sql`SELECT config_value FROM session_config WHERE session_id = ${firstSession} AND config_key LIKE 'npc-voice-scene:%'`;
    expect((config[0].config_value as { npc_ids: string[] }).npc_ids).toContain(
      speakers[0].npc_id!,
    );

    const afterOverflow =
      await sql`SELECT count(*)::int AS count FROM npcs WHERE campaign_id = ${campaignId}`;
    expect(afterOverflow[0].count).toBe(beforeOverflow[0].count);
    // Other scenes can reuse the finite pool without recasting anyone in this scene.
    await activateScene('A different scene');
    const distant = await call('POST', `/v1/sessions/${nextSession}/voice-cast`, {
      segments: Array.from({ length: 10 }, (_, i) => ({
        type: 'character',
        text: 'Hi',
        character: `Distant ${i}`,
      })),
    });
    expect(distant.status).toBe(200);
    expect(
      new Set((distant.json as unknown as CastSegment[]).map((row) => row.voice_id)).size,
    ).toBe(10);
    // Concurrent sessions in one scene must resolve one provisional NPC and one cast.
    await activateScene('Concurrent scene');
    const concurrent = await Promise.all(
      [firstSession, nextSession].map((id) =>
        call('POST', `/v1/sessions/${id}/voice-cast`, {
          segments: [{ type: 'character', text: 'Hello', character: 'Concurrent Stranger' }],
        }),
      ),
    );
    expect(concurrent.map((r) => r.status)).toEqual([200, 200]);
    expect(concurrent[0].json).toEqual(concurrent[1].json);
    const strangers =
      await sql`SELECT id FROM npcs WHERE campaign_id = ${campaignId} AND name = 'Concurrent Stranger'`;
    expect(strangers).toHaveLength(1);
    await sql`UPDATE scenes SET is_active = (id = ${squareId}) WHERE campaign_id = ${campaignId}`;
    const revisit = await call('POST', `/v1/sessions/${firstSession}/voice-cast`, {
      segments: [
        {
          type: 'character',
          text: 'Another stall.',
          character: 'New Square Merchant',
          voice_category: 'merchant',
        },
      ],
    });
    expect(revisit.status).toBe(200);
    expect(speakers.map((s) => s.voice_id)).not.toContain(
      (revisit.json as unknown as CastSegment[])[0].voice_id,
    );

    await activateScene('Legacy fallback scene');
    const [legacy] =
      await sql`INSERT INTO character_voice_mappings (session_id, character_name, voice_id, voice_category)
      VALUES (${firstSession}, 'Legacy Merchant', ${IR_VOICES.nathan.premium}, 'merchant') RETURNING id`;
    const legacyCast = await call('POST', `/v1/sessions/${firstSession}/voice-cast`, {
      segments: [{ type: 'character', text: 'Welcome back.', character: 'Legacy Merchant' }],
    });
    expect(legacyCast.status).toBe(200);
    expect((legacyCast.json as unknown as CastSegment[])[0].voice_id).toBe('nathan');
    const [unchanged] =
      await sql`SELECT voice_id FROM character_voice_mappings WHERE id = ${legacy.id}`;
    expect(unchanged.voice_id).toBe(IR_VOICES.nathan.premium);
    const legacyRead = await call('GET', `/v1/sessions/${firstSession}/voice-mappings`);
    expect(legacyRead.status).toBe(200);
    expect(
      (legacyRead.json as unknown as Array<{ id: string }>).some((row) => row.id === legacy.id),
    ).toBe(true);
    // After the cast snapshot. A routed PATCH shares the process-wide default
    // rate-limit bucket. The same call last in this file still returned 429,
    // so the foreign refusal is this service call plus a second SELECT.
    const { setNpcVoice } = await import('../../../services/npc-voice-casting.js');
    const { NotFoundError, ValidationError } = await import('../../../lib/errors.js');
    const replacement = (Object.keys(IR_VOICES) as string[]).find(
      (id) => id !== 'narrator' && speakers.every((speaker) => speaker.voice_id !== id),
    );
    if (!replacement) throw new Error('no spare IR voice');
    const npcId = speakers[0].npc_id!;
    const changed = await setNpcVoice(npcId, userId, replacement);
    expect(changed.voice_id).toBe(replacement);
    await expect(setNpcVoice(npcId, userId, 'narrator')).rejects.toBeInstanceOf(ValidationError);
    const [savedVoice] = await sql`SELECT voice_id FROM npcs WHERE id = ${npcId}`;
    expect(savedVoice.voice_id).toBe(replacement);
    await expect(setNpcVoice(npcId, `${USER_PREFIX}foreign`, 'fena')).rejects.toBeInstanceOf(
      NotFoundError,
    );
    const [afterForeign] = await sql`SELECT voice_id FROM npcs WHERE id = ${npcId}`;
    expect(afterForeign.voice_id).toBe(replacement);
  });

  beforeAll(async () => {
    for (const key of EMBEDDING_ENV) {
      savedEnv.set(key, process.env[key]);
      delete process.env[key];
    }
    await removeFixtures();

    app = createRequestPipelineApp()
      .use(sessionsRoutes)
      .use(issue1784DataRoutes)
      .use(worldBuilderRoutes)
      .use(sessionMessageRoutes)
      .use(memoryRoutes)
      // #2069: the storage listing is a stub (no storage request from a test); everything else is real.
      .use(
        createHandoutRoutes({
          listHandoutFolder: async (folder) => {
            handoutFolderListCalls.push(folder);
            return handoutFolderListings.get(folder) ?? [];
          },
        }),
      )
      .use(tacticalMapRoutes)
      .use(combatRoutes)
      // The mount from app.ts, with the context WorkOS would have produced.
      .all('/api/trpc/*', ({ request }) =>
        fetchRequestHandler({
          endpoint: '/api/trpc',
          req: request,
          router: appRouter,
          createContext: async ({ req, resHeaders }) => ({
            req,
            resHeaders,
            db,
            user: { userId, email: 'player@example.test', plan: 'free' },
          }),
        }),
      ) as unknown as typeof app;
  });

  // A fresh campaign and pair of characters per test: chronicles and sessions of one test must
  // not be candidates for another's lookups.
  beforeEach(async () => {
    const [campaign] = await database
      .insert(campaigns)
      .values({ userId, name: 'The Gilded Lantern' })
      .returning({ id: campaigns.id });
    campaignId = campaign!.id;
    const [alice, bob] = await database
      .insert(characters)
      .values([
        // GP-061 (#313): the AoE propose path now checks the sheet. Alice knows Fireball,
        // so the authorization test's propose succeeds as before.
        { userId, campaignId, name: 'Alice', knownSpells: 'fireball' },
        { userId, campaignId, name: 'Bob' },
      ])
      .returning({ id: characters.id });
    aliceId = alice!.id;
    bobId = bob!.id;
  });

  afterAll(async () => {
    if (hasRealDb) await removeFixtures();
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await closeRealDb();
  });

  describe('map-route ownership characterization (#2685 step 2a)', () => {
    const otherUserId = `${USER_PREFIX}other-${process.pid}`;
    let sessionId: string;
    let encounterId: string;
    let heroId: string;
    let monsterId: string;
    let mapId: string;

    const mapRow = async (): Promise<typeof tacticalMaps.$inferSelect> => {
      const [row] = await database.select().from(tacticalMaps).where(eq(tacticalMaps.id, mapId));
      return row;
    };
    const persistedCombat = async (): Promise<{
      map: typeof tacticalMaps.$inferSelect;
      encounters: (typeof combatEncounters.$inferSelect)[];
      participants: (typeof combatParticipants.$inferSelect)[];
      hp: (typeof combatParticipantStatus.$inferSelect)[];
      stats: (typeof characterStats.$inferSelect)[];
      slots: (typeof characterSpellSlots.$inferSelect)[];
      slotUsage: (typeof spellSlotUsageLog.$inferSelect)[];
      session: (typeof gameSessions.$inferSelect)[];
    }> => ({
      map: await mapRow(),
      encounters: await database
        .select()
        .from(combatEncounters)
        .where(eq(combatEncounters.sessionId, sessionId)),
      participants: await database
        .select()
        .from(combatParticipants)
        .where(eq(combatParticipants.encounterId, encounterId))
        .orderBy(combatParticipants.id),
      hp: await database
        .select()
        .from(combatParticipantStatus)
        .where(inArray(combatParticipantStatus.participantId, [heroId, monsterId]))
        .orderBy(combatParticipantStatus.participantId),
      stats: await database
        .select()
        .from(characterStats)
        .where(eq(characterStats.characterId, aliceId)),
      slots: await database
        .select()
        .from(characterSpellSlots)
        .where(eq(characterSpellSlots.characterId, aliceId))
        .orderBy(characterSpellSlots.spellLevel),
      slotUsage: await database
        .select()
        .from(spellSlotUsageLog)
        .where(eq(spellSlotUsageLog.sessionId, sessionId))
        .orderBy(spellSlotUsageLog.id),
      session: await database.select().from(gameSessions).where(eq(gameSessions.id, sessionId)),
    });

    beforeEach(async () => {
      sessionId = await startFirstSession(aliceId);
      await database
        .update(characters)
        .set({ class: 'Wizard', level: 5 })
        .where(eq(characters.id, aliceId));
      await database.insert(characterStats).values({
        characterId: aliceId,
        armorClass: 12,
        speed: 30,
        maxHitPoints: 20,
        currentHitPoints: 20,
      });
      await database.insert(characterSpellSlots).values({
        characterId: aliceId,
        spellLevel: 3,
        totalSlots: 2,
        usedSlots: 0,
      });
      [{ id: encounterId }] = await database
        .insert(combatEncounters)
        .values({
          sessionId,
          status: 'active',
          currentRound: 1,
          currentTurnOrder: 0,
          version: 1,
        })
        .returning({ id: combatEncounters.id });
      const participants = await database
        .insert(combatParticipants)
        .values([
          {
            encounterId,
            name: 'Spent Sentinel',
            participantType: 'monster',
            turnOrder: 0,
            initiative: 20,
            armorClass: 12,
            maxHp: 20,
            speed: 30,
            actionUsed: true,
          },
          {
            encounterId,
            characterId: aliceId,
            name: 'Alice',
            participantType: 'player',
            turnOrder: 1,
            initiative: 10,
            armorClass: 12,
            maxHp: 20,
            speed: 30,
          },
        ])
        .returning({ id: combatParticipants.id, turnOrder: combatParticipants.turnOrder });
      const monster = participants.find((row) => row.turnOrder === 0);
      const hero = participants.find((row) => row.turnOrder === 1);
      if (!monster || !hero) throw new Error('characterization participants missing');
      monsterId = monster.id;
      heroId = hero.id;
      await database.insert(combatParticipantStatus).values([
        { participantId: heroId, currentHp: 20, maxHp: 20, isConscious: true },
        { participantId: monsterId, currentHp: 20, maxHp: 20, isConscious: true },
      ]);
      mapId = crypto.randomUUID();
      const state: TacticalMap = {
        id: mapId,
        sessionId,
        width: 12,
        height: 10,
        round: 1,
        sceneDescription: "User A's private map",
        cells: Array.from({ length: 10 }, () =>
          Array.from({ length: 12 }, () => ({
            terrain: 'floor',
            blocksMovement: false,
            blocksSight: false,
            cover: 0,
            elevation: 0,
          })),
        ),
        entities: [
          {
            id: heroId,
            slug: 'alice',
            x: 3,
            y: 3,
            size: 'medium',
            type: 'pc',
            speedFeet: 30,
            movementRemaining: 30,
          },
          {
            id: monsterId,
            slug: 'spent-sentinel',
            x: 9,
            y: 3,
            size: 'medium',
            type: 'monster',
            speedFeet: 30,
            movementRemaining: 30,
          },
        ],
        pendingDmCorrection: 'Private correction for user A',
        pendingDmFacts: ['Private engine fact for user A'],
        pendingDmFactActions: [
          { kind: 'move', actorSlug: 'alice', actorIsPlayer: true, timestamp: Date.now() },
        ],
        dmSilentTurns: 3,
      };
      await database.insert(tacticalMaps).values({ id: mapId, sessionId, state, active: true });
      // B is a distinct authenticated owner, not a missing/invalid bearer. The same existing
      // auth stub and request helper serve both identities; ownership remains real SQL.
      const [otherCampaign] = await database
        .insert(campaigns)
        .values({
          userId: otherUserId,
          name: 'User B campaign',
        })
        .returning({ id: campaigns.id });
      const [otherSession] = await database
        .insert(gameSessions)
        .values({
          campaignId: otherCampaign.id,
          sessionNumber: 1,
          status: 'active',
        })
        .returning({ id: gameSessions.id });
      expect(
        await call('GET', `/v1/sessions/${otherSession.id}/tactical-map`, undefined, otherUserId),
      ).toEqual({ status: 200, json: { map: null } });
      expect((await call('GET', `/v1/sessions/${sessionId}/tactical-map`)).json).toMatchObject({
        id: mapId,
        sessionId,
      });
    });

    test('concurrent map context calls share one delivery batch under its token (#2685 step 4, #849)', async () => {
      // #849: the one-shot batch is stamped out-for-delivery under a token, not
      // deleted on read — so both concurrent GETs carry the same delivery and a
      // response lost on the wire can be retried without losing the facts.
      const before = (await mapRow()).state as TacticalMap;
      const responses = await Promise.all([
        call('GET', `/v1/sessions/${sessionId}/tactical-map/context/${heroId}`),
        call('GET', `/v1/sessions/${sessionId}/tactical-map/context/${heroId}`),
      ]);
      expect(responses.map((response) => response.status)).toEqual([200, 200]);
      const tokens = responses.map((response) => response.json.deliveryToken as string);
      expect(tokens[0]).toEqual(expect.any(String));
      expect(tokens[1]).toBe(tokens[0]);
      const contexts = responses.map((response) => response.json.tacticalContext as string);
      for (const context of contexts) {
        expect(context.split('Private engine fact for user A')).toHaveLength(2);
        expect(context).toContain('Private correction for user A');
      }
      const contracts = contexts.map((context) =>
        JSON.parse(context.match(/<contract_json>(.*?)<\/contract_json>/s)![1]),
      );
      expect(contracts.flatMap((contract) => contract.actions)).toHaveLength(2);
      const state = (await mapRow()).state as TacticalMap;
      expect(state.pendingDmFacts).toBeUndefined();
      expect(state.pendingDmCorrection).toBeUndefined();
      expect(state.pendingDmFactActions).toBeUndefined();
      const delivery = state.pendingDmDelivery!;
      expect(delivery.token).toBe(tokens[0]);
      expect(delivery.facts).toEqual(before.pendingDmFacts!);
      expect(delivery.actions).toEqual(before.pendingDmFactActions!);
      expect(delivery.correction).toBe(before.pendingDmCorrection!);
      expect(delivery.expiresAt).toBeGreaterThan(delivery.issuedAt);
      expect(state.dmSilentTurns).toBe(0);
    });

    test('map context stamps facts, correction and structured actions out for delivery, and a retry returns the same batch (#2685 step 4, #849)', async () => {
      const initial = (await mapRow()).state as TacticalMap;
      initial.pendingDmFacts!.push('Second engine fact for user A');
      initial.pendingDmFactActions!.push({
        kind: 'attack',
        actorSlug: 'spent-sentinel',
        actorIsPlayer: false,
        hit: true,
        timestamp: Date.now(),
      });
      await database.update(tacticalMaps).set({ state: initial }).where(eq(tacticalMaps.id, mapId));
      const first = await call('GET', `/v1/sessions/${sessionId}/tactical-map/context/${heroId}`);
      expect(first.status).toBe(200);
      // #849: the delivery token travels with the batch; the client echoes it
      // on its next generate to confirm delivery, and only then is the batch
      // deleted (or when its TTL lapses).
      expect(Object.keys(first.json)).toEqual(['deliveryToken', 'tacticalContext']);
      const token = first.json.deliveryToken as string;
      expect(token).toEqual(expect.any(String));
      expect(token.length).toBeGreaterThan(0);
      const context = first.json.tacticalContext as string;
      for (const fact of initial.pendingDmFacts!) expect(context.split(fact)).toHaveLength(2);
      expect(context).toContain(
        '<previous_tactical_failure>Private correction for user A</previous_tactical_failure>',
      );
      const contract = JSON.parse(context.match(/<contract_json>(.*?)<\/contract_json>/s)![1]);
      expect(contract.actions).toMatchObject([
        { kind: 'move', count: 1, actors: ['alice'] },
        { kind: 'attack', count: 1, actors: ['spent-sentinel'], hit: true },
      ]);
      const consumed = (await mapRow()).state as TacticalMap;
      const delivery = consumed.pendingDmDelivery!;
      expect(delivery.token).toBe(token);
      expect(delivery.facts).toEqual(initial.pendingDmFacts!);
      expect(delivery.actions).toEqual(initial.pendingDmFactActions!);
      expect(delivery.correction).toBe(initial.pendingDmCorrection!);
      expect(delivery.expiresAt).toBeGreaterThan(delivery.issuedAt);
      expect(consumed).toEqual({
        ...initial,
        pendingDmFacts: undefined,
        pendingDmCorrection: undefined,
        pendingDmFactActions: undefined,
        dmSilentTurns: 0,
        pendingDmDelivery: delivery,
      });
      // #849: a retry inside the TTL returns the same batch under the same
      // token — never an empty set after a lost response.
      const second = await call('GET', `/v1/sessions/${sessionId}/tactical-map/context/${heroId}`);
      expect(second.status).toBe(200);
      expect(second.json.deliveryToken).toBe(token);
      expect(second.json.tacticalContext).toContain('<engine_resolved_outcomes>');
      expect(second.json.tacticalContext).toContain('<previous_tactical_failure>');
      expect(
        JSON.parse(second.json.tacticalContext.match(/<contract_json>(.*?)<\/contract_json>/s)![1])
          .actions,
      ).toMatchObject([
        { kind: 'move', count: 1, actors: ['alice'] },
        { kind: 'attack', count: 1, actors: ['spent-sentinel'], hit: true },
      ]);
      expect(((await mapRow()).state as TacticalMap).dmSilentTurns).toBe(0);
    });

    test('map context consumes the latest inactive row once without reviving it (#2685 step 4)', async () => {
      const initial = (await mapRow()).state as TacticalMap;
      await database.insert(tacticalMaps).values({
        id: crypto.randomUUID(),
        sessionId,
        active: false,
        updatedAt: new Date('2020-01-01T00:00:00Z'),
        state: { ...initial, pendingDmFacts: ['Older inactive fact must stay queued'] },
      });
      await database.update(tacticalMaps).set({ active: false }).where(eq(tacticalMaps.id, mapId));
      const first = await call('GET', `/v1/sessions/${sessionId}/tactical-map/context/${heroId}`);
      expect(first.status).toBe(200);
      // #849: the delivery token travels with the batch (see the consumes test).
      expect(Object.keys(first.json)).toEqual(['deliveryToken', 'tacticalContext']);
      expect(first.json.tacticalContext).toContain('Private engine fact for user A');
      expect(first.json.tacticalContext).toContain('Private correction for user A');
      expect(first.json.tacticalContext).not.toContain('Older inactive fact must stay queued');
      expect(
        JSON.parse(first.json.tacticalContext.match(/<contract_json>(.*?)<\/contract_json>/s)[1])
          .actions,
      ).toMatchObject([{ kind: 'move', count: 1, actors: ['alice'] }]);
      const consumed = await mapRow();
      expect(consumed.active).toBe(false);
      expect(consumed.state).toEqual({
        ...initial,
        pendingDmFacts: undefined,
        pendingDmCorrection: undefined,
        pendingDmFactActions: undefined,
        pendingDmDelivery: {
          token: first.json.deliveryToken as string,
          facts: initial.pendingDmFacts,
          actions: initial.pendingDmFactActions,
          correction: initial.pendingDmCorrection,
          issuedAt: expect.any(Number),
          expiresAt: expect.any(Number),
        },
      });
      // #849: the minted batch is re-served under its token until a generate
      // confirms it — a repeat GET is a retry of the same delivery, not a 404.
      const retry = await call('GET', `/v1/sessions/${sessionId}/tactical-map/context/${heroId}`);
      expect(retry.status).toBe(200);
      expect(retry.json.deliveryToken).toBe(first.json.deliveryToken);
      expect(retry.json.tacticalContext).toContain('Private engine fact for user A');
      const maps = await database
        .select()
        .from(tacticalMaps)
        .where(eq(tacticalMaps.sessionId, sessionId));
      expect(maps).toHaveLength(2);
      expect(maps.every((row) => !row.active)).toBe(true);
      expect((maps.find((row) => row.id !== mapId)!.state as TacticalMap).pendingDmFacts).toEqual([
        'Older inactive fact must stay queued',
      ]);
    });

    test('map context keeps an older active board while consuming the latest inactive facts (#2685 step 4)', async () => {
      const initial = (await mapRow()).state as TacticalMap;
      const activeId = crypto.randomUUID();
      await database.update(tacticalMaps).set({ active: false }).where(eq(tacticalMaps.id, mapId));
      await database.insert(tacticalMaps).values({
        id: activeId,
        sessionId,
        active: true,
        updatedAt: new Date('2020-01-01T00:00:00Z'),
        state: { ...initial, id: activeId, pendingDmFacts: ['Older active fact stays queued'] },
      });
      const response = await call(
        'GET',
        `/v1/sessions/${sessionId}/tactical-map/context/${heroId}`,
      );
      expect(response.status).toBe(200);
      expect(response.json.tacticalContext).toContain('Private engine fact for user A');
      expect(response.json.tacticalContext).not.toContain('Older active fact stays queued');
      expect(response.json.tacticalContext).toContain('TACTICAL AUTHORITY:');
      expect(((await mapRow()).state as TacticalMap).pendingDmFacts).toBeUndefined();
      const [active] = await database
        .select()
        .from(tacticalMaps)
        .where(eq(tacticalMaps.id, activeId));
      expect(active.active).toBe(true);
      expect((active.state as TacticalMap).dmSilentTurns).toBe(0);
      expect((active.state as TacticalMap).pendingDmFacts).toEqual([
        'Older active fact stays queued',
      ]);
    });

    test('combat status carries the stored tactical cells for the area-cast client (#1022)', async () => {
      const before = await persistedCombat();
      const response = await call('GET', `/v1/combat/${encounterId}/status`);
      expect(response.status).toBe(200);
      expect(response.json.participants).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: heroId, position: { x: 3, y: 3, sceneId: mapId } }),
          expect.objectContaining({ id: monsterId, position: { x: 9, y: 3, sceneId: mapId } }),
        ]),
      );
      expect(await persistedCombat()).toEqual(before);
    });

    test('the board valid-moves URL returns engine destinations through the real pipeline (#199 step 3)', async () => {
      const before = await persistedCombat();
      const response = await call(
        'GET',
        `/v1/sessions/${sessionId}/tactical-map/valid-moves/${encodeURIComponent(heroId)}`,
      );
      expect(response.status).toBe(200);
      expect(response.json.entityId).toBe(heroId);
      expect(response.json.moves).toContainEqual({ x: 4, y: 3 });
      expect(response.json.moves).not.toContainEqual({ x: 9, y: 3 });
      expect(await persistedCombat()).toEqual(before);
    });

    test('removed /tactical-map/action returns 404 through the real pipeline without DB changes (#2685 step 1)', async () => {
      const before = await persistedCombat();
      const response = await app.handle(
        new Request(`http://localhost/v1/sessions/${sessionId}/tactical-map/action`, {
          method: 'POST',
          headers: { authorization: `Bearer ${userId}`, 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'move', entityId: heroId, x: 4, y: 3 }),
        }),
      );
      expect(response.status).toBe(404);
      expect(await persistedCombat()).toEqual(before);
    });

    test('removed /tactical-map/move returns 404 through the real pipeline without DB changes (#2685 step 6)', async () => {
      const before = await persistedCombat();
      const response = await app.handle(
        new Request(`http://localhost/v1/sessions/${sessionId}/tactical-map/move`, {
          method: 'POST',
          headers: { authorization: `Bearer ${userId}`, 'content-type': 'application/json' },
          body: JSON.stringify({ entityId: heroId, x: 4, y: 3 }),
        }),
      );
      expect(response.status).toBe(404);
      expect(await persistedCombat()).toEqual(before);
    });

    test('the board move body through the real intent route refuses an off-turn player without writes and persists a legal move (#2685 step 6)', async () => {
      const [offTurn] = await database
        .insert(combatParticipants)
        .values({
          encounterId,
          characterId: bobId,
          name: 'Bob',
          participantType: 'player',
          turnOrder: 2,
          initiative: 5,
          armorClass: 12,
          maxHp: 20,
          speed: 30,
        })
        .returning({ id: combatParticipants.id });
      await database
        .update(combatEncounters)
        .set({ currentTurnOrder: 1 })
        .where(eq(combatEncounters.id, encounterId));
      const before = await persistedCombat();
      // TacticalMapBoard's exact body: a player-sourced move intent with the action_bar origin.
      const boardBody = (actorId: string) => ({
        intent: { type: 'move', actorId, x: 4, y: 3 },
        source: 'player',
        dmStartedAt: Date.now(),
        origin: 'action_bar',
      });
      const refused = await call('POST', `/v1/combat/${encounterId}/intent`, boardBody(offTurn.id));
      expect(refused.status).toBe(422);
      expect(refused.json.error).toBe('Actor is not the current-turn participant');
      expect(await persistedCombat()).toEqual(before);

      const accepted = await call('POST', `/v1/combat/${encounterId}/intent`, boardBody(heroId));
      expect(accepted.status).toBe(200);
      expect(accepted.json.accepted).toBe(true);
      const after = await persistedCombat();
      expect(
        (after.map.state as TacticalMap).entities.find(
          (entity: { id: string }) => entity.id === heroId,
        ),
      ).toMatchObject({ x: 4, y: 3, movementRemaining: 25 });
      expect(
        (after.map.state as TacticalMap).entities.find(
          (entity: { id: string }) => entity.id === monsterId,
        ),
      ).toEqual(
        (before.map.state as TacticalMap).entities.find(
          (entity: { id: string }) => entity.id === monsterId,
        ),
      );
      expect(after.hp).toEqual(before.hp);
      expect(after.slots).toEqual(before.slots);
      expect(after.slotUsage).toEqual(before.slotUsage);
    });

    test('documents #2685: another user CANNOT remove A’s entity via /dm-actions today', async () => {
      const before = await persistedCombat();
      const body = {
        actions: [{ action: 'remove', entityId: monsterId, x: null, y: null, changes: null }],
      };
      expect(
        await call('POST', `/v1/sessions/${sessionId}/tactical-map/dm-actions`, body, otherUserId),
      ).toEqual({ status: 404, json: { error: 'Session not found' } });
      expect(await persistedCombat()).toEqual(before);
      // Positive control: this exact body is a valid mutation for A, not a schema refusal.
      const owned = await call('POST', `/v1/sessions/${sessionId}/tactical-map/dm-actions`, body);
      expect(owned.status).toBe(200);
      expect(owned.json.results).toContainEqual(expect.objectContaining({ applied: true }));
      expect((await mapRow()).state).toMatchObject({
        entities: [expect.objectContaining({ id: heroId })],
      });
    });

    test('documents #2685: another user CANNOT read or consume A’s /context today', async () => {
      const before = await persistedCombat();
      expect(
        await call(
          'GET',
          `/v1/sessions/${sessionId}/tactical-map/context/${heroId}`,
          undefined,
          otherUserId,
        ),
      ).toEqual({ status: 404, json: { error: 'Session not found' } });
      expect(await persistedCombat()).toEqual(before);
      const owned = await call('GET', `/v1/sessions/${sessionId}/tactical-map/context/${heroId}`);
      expect(owned.status).toBe(200);
      expect(owned.json.tacticalContext).toContain('Private engine fact for user A');
      // A's real context path writes the row; the three concurrent clear-and-save cycles
      // are characterized separately in step 4, so this control does not assert their winner.
      expect((await mapRow()).updatedAt.getTime()).toBeGreaterThan(before.map.updatedAt.getTime());
    });

    test('documents #2685: another user CANNOT end A’s encounter or deactivate its map via /end today', async () => {
      const before = await persistedCombat();
      const body = { combat_exits: [{ participant_id: monsterId, exit: 'surrendered' }] };
      expect(
        await call('POST', `/v1/sessions/${sessionId}/tactical-map/end`, body, otherUserId),
      ).toEqual({ status: 404, json: { error: 'Session not found' } });
      expect(await persistedCombat()).toEqual(before);
      expect(await call('POST', `/v1/sessions/${sessionId}/tactical-map/end`, body)).toEqual({
        status: 200,
        json: { ok: true, encounterEnded: true },
      });
      const after = await persistedCombat();
      expect(after.map.active).toBe(false);
      expect(after.encounters[0].status).toBe('completed');
      expect(after.hp).toEqual(before.hp);
    });

    for (const phase of ['propose', 'resolve'] as const) {
      test(`documents #2685: another user CANNOT ${phase} an /aoe-cast on A’s session today`, async () => {
        const before = await persistedCombat();
        const body = {
          phase,
          actorId: heroId,
          spellId: 'fireball',
          origin: { x: 9, y: 3 },
          direction: null,
          slotLevel: 3,
          actionOrigin: 'typed',
        };
        expect(
          await call('POST', `/v1/sessions/${sessionId}/tactical-map/aoe-cast`, body, otherUserId),
        ).toEqual({ status: 404, json: { error: 'Session not found' } });
        expect(await persistedCombat()).toEqual(before);
        if (phase === 'propose') {
          const owned = await call('POST', `/v1/sessions/${sessionId}/tactical-map/aoe-cast`, body);
          expect(owned.status).toBe(200);
          expect(owned.json).toMatchObject({
            autoConfirm: false,
            hostile: false,
            preview: { actorId: heroId, spellId: 'fireball', state: 'player-pending' },
          });
          expect(await persistedCombat()).toEqual(before);
        }
      });
    }

    // Migrated (#2658 step 3): was "documents #2685: a player CAN label a move source dm and
    // absorb the preceding spent NPC turn today". The intent route now runs a creature still
    // holding the turn before a player's intent (its pre-drain), whatever the source label, so the
    // spent turn is run, not absorbed, and the player-labelled move is no longer refused.
    test('documents #2685: a move runs the preceding spent NPC turn first, under either source label', async () => {
      const before = await persistedCombat();
      // DynamicOptionsSection's move body: typed origin, player actor and x/y.
      const body = {
        intent: { type: 'move', actorId: heroId, x: 4, y: 3 },
        source: 'player',
        dmStartedAt: Date.now(),
        origin: 'typed',
      };
      const player = await call('POST', `/v1/combat/${encounterId}/intent`, body);
      expect(player.status).toBe(200);
      expect(player.json.accepted).toBe(true);
      expect(
        player.json.result.npcTurns.results.map(
          (result: { action: { actor_id: string } }) => result.action.actor_id,
        ),
      ).toEqual([monsterId]);
      const afterPlayer = await persistedCombat();
      expect(afterPlayer.map.state).toMatchObject({
        entities: expect.arrayContaining([
          expect.objectContaining({ id: heroId, x: 4, y: 3, movementRemaining: 25 }),
        ]),
      });
      expect(afterPlayer.encounters[0]).toMatchObject({ currentTurnOrder: 1, currentRound: 1 });
      expect(afterPlayer.hp).toEqual(before.hp);

      // The spent sentinel up again, as the order brings it round in round 2: the dm label gets
      // the same run, not an absorb.
      await database
        .update(combatEncounters)
        .set({ currentTurnOrder: 0, currentRound: 2 })
        .where(eq(combatEncounters.id, encounterId));
      const dm = await call('POST', `/v1/combat/${encounterId}/intent`, {
        ...body,
        intent: { type: 'move', actorId: heroId, x: 5, y: 3 },
        source: 'dm',
      });
      expect(dm.status).toBe(200);
      expect(dm.json.accepted).toBe(true);
      expect(
        dm.json.result.npcTurns.results.map(
          (result: { action: { actor_id: string } }) => result.action.actor_id,
        ),
      ).toEqual([monsterId]);
      const after = await persistedCombat();
      expect(after.encounters[0]).toMatchObject({ currentTurnOrder: 1, currentRound: 2 });
      expect(after.hp).toEqual(before.hp);
    });

    test('documents #2685: a player CAN label a dodge source dm and omit the required player version today', async () => {
      await database
        .update(combatEncounters)
        .set({ currentTurnOrder: 1 })
        .where(eq(combatEncounters.id, encounterId));
      const before = await persistedCombat();
      const body = {
        intent: { type: 'dodge', actorId: heroId },
        source: 'player',
        origin: 'action_bar',
      };
      const player = await call('POST', `/v1/combat/${encounterId}/intent`, body);
      expect(player.status).toBe(422);
      expect(player.json).toMatchObject({
        error: 'Invalid combat intent',
        stage: 'intent_schema',
        dialect: 'player',
        variant: 'dodge',
        missing: ['expectedVersion'],
      });
      expect(await persistedCombat()).toEqual(before);
      const dm = await call('POST', `/v1/combat/${encounterId}/intent`, { ...body, source: 'dm' });
      expect(dm.status).toBe(200);
      expect(dm.json.accepted).toBe(true);
      const after = await persistedCombat();
      expect(after.participants.find((row) => row.id === heroId)).toMatchObject({
        isDodging: true,
        actionUsed: true,
      });
      expect(after.encounters[0].version).toBe(before.encounters[0].version + 1);
      expect(after.hp).toEqual(before.hp);
    });
  });

  describe('area spell save outcomes on the area path (#1058)', () => {
    // Hark's N23-012 repro, through the real route and the real rows: a sheet-cast Burning
    // Hands (the wire body the client's converted sheet cast sends, #1029/#1058) against one
    // creature in the cone. The creature's DEX save bonus is authored on its NPC row — the
    // producer `getParticipantAbilityProfile` reads — at +30 (always passes) or -30 (always
    // fails), and the dice are seeded, so the two casts roll the same damage: the failed
    // save takes it in full, the passed save takes floor(half).
    let sessionId: string;
    let heroId: string;
    let monsterId: string;

    const seedAreaCombat = async (dexSaveBonus: number): Promise<void> => {
      // The session row is inserted directly, as the #2685 block inserts user B's: this
      // file already spends the default rate-limit bucket's whole minute on routed
      // session creations, and two more POST /v1/sessions would 429 later tests.
      const [session] = await database
        .insert(gameSessions)
        .values({ campaignId, characterId: aliceId, sessionNumber: 1, status: 'active' })
        .returning({ id: gameSessions.id });
      if (!session) throw new Error('area-cast session missing');
      sessionId = session.id;
      await database
        .update(characters)
        .set({ class: 'Wizard', level: 5, knownSpells: 'fireball,burning-hands' })
        .where(eq(characters.id, aliceId));
      await database.insert(characterStats).values({
        characterId: aliceId,
        armorClass: 12,
        speed: 30,
        maxHitPoints: 20,
        currentHitPoints: 20,
        intelligence: 16,
      });
      await database.insert(characterSpellSlots).values([
        { characterId: aliceId, spellLevel: 1, totalSlots: 4, usedSlots: 0 },
        { characterId: aliceId, spellLevel: 3, totalSlots: 2, usedSlots: 0 },
      ]);
      const [npc] = await database
        .insert(npcs)
        .values({
          campaignId,
          name: 'Glass-Hide Ape',
          stats: { dexterity: 10, savingThrows: { dex: dexSaveBonus } },
        })
        .returning({ id: npcs.id });
      if (!npc) throw new Error('area-cast npc missing');
      const [{ id: encounterId }] = await database
        .insert(combatEncounters)
        .values({
          sessionId,
          status: 'active',
          currentRound: 1,
          // Alice holds the turn: a sheet cast is the player's own action, taken on
          // their turn, as in the playtest.
          currentTurnOrder: 1,
          version: 1,
        })
        .returning({ id: combatEncounters.id });
      const participants = await database
        .insert(combatParticipants)
        .values([
          {
            encounterId,
            npcId: npc.id,
            name: 'Glass-Hide Ape',
            participantType: 'monster',
            turnOrder: 0,
            initiative: 20,
            armorClass: 12,
            maxHp: 40,
            speed: 30,
          },
          {
            encounterId,
            characterId: aliceId,
            name: 'Alice',
            participantType: 'player',
            turnOrder: 1,
            initiative: 10,
            armorClass: 12,
            maxHp: 20,
            speed: 30,
          },
        ])
        .returning({ id: combatParticipants.id, turnOrder: combatParticipants.turnOrder });
      const monster = participants.find((row) => row.turnOrder === 0);
      const hero = participants.find((row) => row.turnOrder === 1);
      if (!monster || !hero) throw new Error('area-cast participants missing');
      monsterId = monster.id;
      heroId = hero.id;
      await database.insert(combatParticipantStatus).values([
        { participantId: heroId, currentHp: 20, maxHp: 20, isConscious: true },
        { participantId: monsterId, currentHp: 40, maxHp: 40, isConscious: true },
      ]);
      const mapId = crypto.randomUUID();
      const state: TacticalMap = {
        id: mapId,
        sessionId,
        width: 12,
        height: 10,
        round: 1,
        sceneDescription: 'A training yard',
        cells: Array.from({ length: 10 }, () =>
          Array.from({ length: 12 }, () => ({
            terrain: 'floor',
            blocksMovement: false,
            blocksSight: false,
            cover: 0,
            elevation: 0,
          })),
        ),
        entities: [
          {
            id: heroId,
            slug: 'alice',
            x: 3,
            y: 3,
            size: 'medium',
            type: 'pc',
            speedFeet: 30,
            movementRemaining: 30,
          },
          {
            id: monsterId,
            slug: 'glass-hide-ape',
            x: 5,
            y: 3,
            size: 'medium',
            type: 'monster',
            speedFeet: 30,
            movementRemaining: 30,
          },
        ],
        pendingDmCorrection: '',
        pendingDmFacts: [],
        pendingDmFactActions: [],
        dmSilentTurns: 0,
      };
      await database.insert(tacticalMaps).values({ id: mapId, sessionId, state, active: true });
    };

    /**
     * The body `executeAoECombatAction` posts for the sheet cast aimed at the ape's cell:
     * phase 'propose' (the route auto-confirms a Self-range player cast into the resolve),
     * and slotLevel 1 — the slot the sheet's tag declared (`spell_level=level 1`), which
     * the sheet-cast synthesis carries into the converted area action (#1058). A null slot
     * is refused for a leveled spell (missing_spell_slot_level) — verified against this route.
     */
    const castBurningHands = async (): Promise<{ status: number; json: Json }> =>
      call('POST', `/v1/sessions/${sessionId}/tactical-map/aoe-cast`, {
        phase: 'propose',
        actorId: heroId,
        spellId: 'burning-hands',
        origin: { x: 5, y: 3 },
        direction: null,
        slotLevel: 1,
        actionOrigin: 'sheet_cast',
      });

    const monsterHp = async (): Promise<number> => {
      const [row] = await database
        .select()
        .from(combatParticipantStatus)
        .where(eq(combatParticipantStatus.participantId, monsterId));
      if (!row) throw new Error('monster status missing');
      return row.currentHp;
    };

    test('a target that fails its save takes the full rolled damage', async () => {
      await seedAreaCombat(-30);
      setRngSeed(1058);
      try {
        const { status, json } = await castBurningHands();
        expect(status).toBe(200);
        const outcome = (json.result.results as Json[])[0] as Json;
        expect(outcome.spellName).toBe('Burning Hands');
        expect(outcome.saved).toBe(false);
        // Seed 1058 rolls 3d6 = 11 on this fixture (asserted exactly, so the seeded
        // premise is visible rather than inferred). A failed save takes it in full:
        // the full rolled damage is the final damage, and the persisted HP falls by it.
        expect(outcome.damage).toBe(11);
        expect(outcome.finalDamage).toBe(11);
        expect(await monsterHp()).toBe(29);
        const target = (json.delta.targets as Json[]).find((row) => row.entityId === monsterId);
        expect(target).toMatchObject({ saved: false, finalDamage: outcome.finalDamage });
      } finally {
        setRngSeed(undefined);
      }
    });

    test('a target that passes its save takes half the rolled damage, rounded down (#1058)', async () => {
      await seedAreaCombat(30);
      setRngSeed(1058);
      try {
        const { status, json } = await castBurningHands();
        expect(status).toBe(200);
        const outcome = (json.result.results as Json[])[0] as Json;
        expect(outcome.spellName).toBe('Burning Hands');
        expect(outcome.saved).toBe(true);
        // The same seed on the same fixture rolls the same 3d6 = 11 the failed save
        // above took in full — asserted on this cast's own outcome, so the test stands
        // alone. A successful save against Burning Hands halves it, rounded down:
        // 11 is odd, so floor (5) is distinguishable from round/ceil (6).
        expect(outcome.damage).toBe(11);
        expect(outcome.finalDamage).toBe(Math.floor((outcome.damage as number) / 2));
        expect(outcome.finalDamage).toBe(5);
        expect(await monsterHp()).toBe(35);
        const target = (json.delta.targets as Json[]).find((row) => row.entityId === monsterId);
        expect(target).toMatchObject({ saved: true, finalDamage: outcome.finalDamage });
      } finally {
        setRngSeed(undefined);
      }
    });
  });

  test('two characters in one campaign get two sessions, each listed under its own character', async () => {
    const aliceSession = await startFirstSession(aliceId);
    const bobSession = await startFirstSession(bobId);

    expect(aliceSession).not.toBe(bobSession);
    for (const [characterId, sessionId] of [
      [aliceId, aliceSession],
      [bobId, bobSession],
    ] as const) {
      const { status, json } = await call(
        'GET',
        `/v1/sessions?campaign_id=${campaignId}&character_id=${characterId}`,
      );
      expect(status).toBe(200);
      expect((json as unknown as Json[]).map((session) => session.id)).toEqual([sessionId]);
    }
  });

  test('a second character sees none of the first character memory or history', async () => {
    const aliceSession = await startFirstSession(aliceId);
    const bobSession = await startFirstSession(bobId);
    await saveGreeting(
      aliceSession,
      '9acfbdd8-9d02-4abe-b96a-932a7034d150',
      'Alice wakes to the smell of old pipe smoke.',
    );
    await saveOpeningMemories(aliceSession, 'Alice');

    // Bob has played nothing yet: nothing of Alice story is his.
    expect(await historyOf(bobSession)).toEqual([]);
    expect(await memoriesOf(bobSession)).toEqual([]);
    const recall = await call('POST', '/v1/memories/recall', {
      session_id: bobSession,
      query: 'the hooded stranger and the map',
      limit: 10,
    });
    expect(recall.status).toBe(200);
    expect(recall.json).toEqual([]);

    await saveGreeting(
      bobSession,
      '7d819e08-4813-4448-9712-165cea5488be',
      'Bob wakes to a cold hearth.',
    );
    await saveOpeningMemories(bobSession, 'Bob');

    expect(await historyOf(bobSession)).toEqual(['Bob wakes to a cold hearth.']);
    expect((await memoriesOf(bobSession)).every((content) => content.startsWith('Bob: '))).toBe(
      true,
    );
    expect(await memoriesOf(bobSession)).toHaveLength(4);
    // And Alice is untouched by Bob.
    expect(await historyOf(aliceSession)).toEqual(['Alice wakes to the smell of old pipe smoke.']);
    expect((await memoriesOf(aliceSession)).every((content) => content.startsWith('Alice: '))).toBe(
      true,
    );
  });

  test('session 2 recalls what session 1 planted, never another character, and not a second opening set (#318)', async () => {
    const aliceFirst = await startFirstSession(aliceId);
    await saveOpeningMemories(aliceFirst, 'Alice');
    for (const wire of plantedMemoryWireBodies(aliceFirst)) {
      expect((await call('POST', '/v1/memories', wire)).status).toBe(200);
    }
    // Bob plants the same facts in his own story; they must not reach Alice.
    const bobFirst = await startFirstSession(bobId);
    for (const wire of plantedMemoryWireBodies(bobFirst)) {
      expect((await call('POST', '/v1/memories', wire)).status).toBe(200);
    }
    await complete(aliceFirst);

    const aliceSecond = await continueSession(aliceId, 1);
    await saveOpeningMemories(aliceSecond, 'Alice again');

    const listed = await memoriesOf(aliceSecond);
    expect(listed).toContain(PLANTED_NPC_CONTENT);
    // 2 planted facts from session 1, plus session 2's own 4 opening memories. Session 1's
    // opening set is not repeated.
    expect(listed).toHaveLength(6);
    expect(listed.filter((content) => content.startsWith('Alice: '))).toEqual([]);

    const recall = await call('POST', '/v1/memories/recall', {
      session_id: aliceSecond,
      query: 'who gave me the thimble',
      limit: 10,
    });
    expect(recall.status).toBe(200);
    expect((recall.json as unknown as Json[]).map((row) => row.content)).toContain(
      PLANTED_NPC_CONTENT,
    );

    // Bob's own session 2 sees his facts once, and Alice's session 1 is unchanged.
    const bobSecond = await continueSession(bobId, 1);
    expect((await memoriesOf(bobSecond)).filter((c) => c === PLANTED_NPC_CONTENT)).toHaveLength(1);
    expect(await memoriesOf(aliceFirst)).toHaveLength(6);
  });

  test('another user session and memory never join the playthrough read (#1909)', async () => {
    const aliceFirst = await startFirstSession(aliceId);
    await saveOpeningMemories(aliceFirst, 'Alice');
    const aliceSecond = await continueSession(aliceId, 1);

    // User B owns a campaign and a session of their own, with a memory that reads like a fact.
    const strangerId = `${USER_PREFIX}stranger-${process.pid}`;
    const [strangerCampaign] = await database
      .insert(campaigns)
      .values({ userId: strangerId, name: 'Stranger campaign' })
      .returning({ id: campaigns.id });
    const [strangerSession] = await database
      .insert(gameSessions)
      .values({ campaignId: strangerCampaign.id, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    await database.insert(memories).values({
      sessionId: strangerSession.id,
      campaignId: strangerCampaign.id,
      type: 'npc',
      content: 'The stranger planted this: Quillon Varr-Hesk is a spy.',
      importance: 10,
    });

    expect(await memoriesOf(aliceSecond)).not.toContain(
      'The stranger planted this: Quillon Varr-Hesk is a spy.',
    );
    const recall = await call('POST', '/v1/memories/recall', {
      session_id: aliceSecond,
      query: 'Quillon Varr-Hesk',
      limit: 10,
    });
    expect((recall.json as unknown as Json[]).map((row) => row.content)).not.toContain(
      'The stranger planted this: Quillon Varr-Hesk is a spy.',
    );
    // And the stranger cannot read Alice's session at all.
    const denied = await call(
      'GET',
      `/v1/memories?session_id=${aliceSecond}`,
      undefined,
      strangerId,
    );
    expect(denied.status).toBe(404);
  });

  test('one character resuming its session keeps its own memory and history', async () => {
    const aliceSession = await startFirstSession(aliceId);
    await saveGreeting(
      aliceSession,
      '3f1f6c0e-5c2b-4d44-a3f4-0b6f1f0d8a11',
      'Alice reads the map by the fire.',
    );
    await saveOpeningMemories(aliceSession, 'Alice');
    // A second character is created and played in the same campaign in between.
    const bobSession = await startFirstSession(bobId);
    await saveGreeting(bobSession, '8d0a2b77-91c4-4d7e-8a5e-7f3b2c6e9d22', 'Bob counts coins.');

    // Resume: the list for Alice names the same session, and it still holds her own story.
    const { json } = await call(
      'GET',
      `/v1/sessions?campaign_id=${campaignId}&character_id=${aliceId}&status=active`,
    );
    expect((json as unknown as Json[]).map((session) => session.id)).toEqual([aliceSession]);
    expect(await historyOf(aliceSession)).toEqual(['Alice reads the map by the fire.']);
    expect(await memoriesOf(aliceSession)).toHaveLength(4);
  });

  test('a new character starts with an empty journal; each character keeps its own handouts across sessions', async () => {
    const aliceFirst = await startFirstSession(aliceId);
    await deliverHandout(aliceFirst, "Alice's Letter");
    await complete(aliceFirst);

    // Bob starts a fresh story in the same campaign.
    const bobFirst = await startFirstSession(bobId);
    expect(await handoutTitlesIn(bobFirst)).toEqual([]);
    await deliverHandout(bobFirst, "Bob's Contract");
    expect(await handoutTitlesIn(bobFirst)).toEqual(["Bob's Contract"]);

    // Alice continues: her second session keeps her first session's handout, and not Bob's.
    const aliceSecond = await continueSession(aliceId, 1);
    expect(await handoutTitlesIn(aliceSecond)).toEqual(["Alice's Letter"]);
    await deliverHandout(aliceSecond, "Alice's Key");
    expect((await handoutTitlesIn(aliceSecond)).sort()).toEqual(["Alice's Key", "Alice's Letter"]);
    expect(await handoutTitlesIn(bobFirst)).toEqual(["Bob's Contract"]);
  });

  test('a repeated authored handout creates one row per character (#1973)', async () => {
    const alice = await startFirstSession(aliceId);
    const bob = await startFirstSession(bobId);
    const canon = testId('handout-canon');
    const handout = {
      key: 'pinning-order',
      title: 'The Pinning Order',
      giver: 'The Innkeeper',
      body: 'A signed order.',
    };
    await database.insert(starterCampaigns).values({
      id: canon,
      slug: canon,
      title: 'Handout fixture',
      genre: [],
      tone: [],
      difficulty: 'easy',
      premise: 'A letter arrives.',
    });
    try {
      await database
        .update(gameSessions)
        .set({ starterCampaignId: canon })
        .where(inArray(gameSessions.id, [alice, bob]));
      await database.insert(campaignChunks).values({
        campaignId: canon,
        chunkType: 'handout',
        content: handout.body,
        metadata: handout,
      });
      const receive = (sessionId: string) =>
        call('POST', `/v1/sessions/${sessionId}/handout-actions`, {
          actions: [{ ...handout, mode: 'authored', body: null }],
        });
      const firstTwo = await Promise.all([receive(alice), receive(alice)]);
      expect(firstTwo.map((res) => res.status)).toEqual([200, 200]);
      expect(firstTwo.flatMap((res) => res.json.entries as Json[])).toHaveLength(1);
      expect((await receive(alice)).json.entries).toEqual([]);
      expect((await receive(bob)).status).toBe(200);
      const rows = await database
        .select({ sessionId: campaignJournalEntries.sessionId })
        .from(campaignJournalEntries)
        .where(eq(campaignJournalEntries.campaignId, campaignId));
      expect(rows.map((row) => row.sessionId).sort()).toEqual([alice, bob].sort());
    } finally {
      await database
        .update(gameSessions)
        .set({ starterCampaignId: null })
        .where(inArray(gameSessions.id, [alice, bob]));
      await database.delete(starterCampaigns).where(eq(starterCampaigns.id, canon));
    }
  });

  test('a delivered authored handout says whether its image object exists, on delivery and in the Journal (#2069)', async () => {
    const sessionId = await startFirstSession(aliceId);
    const canon = testId('handout-image');
    const withArt = {
      key: 'chalk-bout-mark',
      title: 'The Chalk Bout Mark',
      giver: 'The Steward',
      body: 'Three strokes of chalk.',
    };
    const withoutArt = {
      key: 'entry-slip',
      title: 'Entry Slip',
      giver: 'The Steward',
      body: 'Bout 7, before the second toll.',
    };
    const folder = handoutAssetPath(canon, 'x').replace(/\/x\.png$/, '');
    handoutFolderListings.set(folder, ['chalk-bout-mark.png']);
    await database.insert(starterCampaigns).values({
      id: canon,
      slug: canon,
      title: 'Handout image fixture',
      genre: [],
      tone: [],
      difficulty: 'easy',
      premise: 'A bout is called.',
    });
    try {
      await database
        .update(gameSessions)
        .set({ starterCampaignId: canon })
        .where(eq(gameSessions.id, sessionId));
      await database.insert(campaignChunks).values(
        [withArt, withoutArt].map((handout) => ({
          campaignId: canon,
          chunkType: 'handout' as const,
          content: handout.body,
          metadata: handout,
        })),
      );
      const delivered = await call('POST', `/v1/sessions/${sessionId}/handout-actions`, {
        actions: [withArt, withoutArt].map((handout) => ({
          ...handout,
          mode: 'authored',
          body: null,
        })),
      });
      expect(delivered.status).toBe(200);
      const answers = (entries: Json[]) =>
        Object.fromEntries(
          entries.map((entry) => [entry.key, [entry.assetPath, entry.imageAvailable]]),
        );
      const expected = {
        'chalk-bout-mark': [`${folder}/chalk-bout-mark.png`, true],
        'entry-slip': [`${folder}/entry-slip.png`, false],
      };
      expect(answers(delivered.json.entries)).toEqual(expected);

      const journal = await call('GET', `/v1/sessions/${sessionId}/journal`);
      expect(journal.status).toBe(200);
      expect(answers(journal.json.entries)).toEqual(expected);
      // One listing of the campaign's folder served the delivery of both and the Journal read.
      expect(handoutFolderListCalls.filter((asked) => asked === folder)).toHaveLength(1);
    } finally {
      await database
        .update(gameSessions)
        .set({ starterCampaignId: null })
        .where(eq(gameSessions.id, sessionId));
      await database.delete(starterCampaigns).where(eq(starterCampaigns.id, canon));
    }
  });

  test('Previously On comes from the same character previous session, never another character', async () => {
    // Both characters finished session 1 and have a ready chronicle. Bob first, so a lookup that
    // ignores the character finds his row before Alice's.
    const bobFirst = await startFirstSession(bobId);
    const aliceFirst = await startFirstSession(aliceId);
    await complete(bobFirst);
    await complete(aliceFirst);
    await saveReadyChronicle(bobFirst, 'Previously, Bob signed a contract with the guild.');
    await saveReadyChronicle(aliceFirst, 'Previously, Alice followed the hooded stranger.');

    const aliceSecond = await continueSession(aliceId, 1);
    const bobSecond = await continueSession(bobId, 1);

    expect(await previouslyOn(aliceSecond)).toBe('Previously, Alice followed the hooded stranger.');
    expect(await previouslyOn(bobSecond)).toBe('Previously, Bob signed a contract with the guild.');
  });

  test('a character with no chronicle of its own gets no Previously On, even if another character has one', async () => {
    const aliceFirst = await startFirstSession(aliceId);
    await complete(aliceFirst);
    await saveReadyChronicle(aliceFirst, 'Previously, Alice followed the hooded stranger.');

    // Bob's first session finished without a chronicle, and he continues.
    const bobFirst = await startFirstSession(bobId);
    await complete(bobFirst);
    const bobSecond = await continueSession(bobId, 1);

    expect(await previouslyOn(bobSecond)).toBeNull();
    // A brand-new character's first session never asks for one.
    expect(await previouslyOn(await startFirstSession(bobId))).toBeNull();
  });

  test('roster Play starts the session with the actual roster character: no hidden copies (#311)', async () => {
    // The roster Play button (CampaignSelectionModal.handleStartSession) sends only the
    // campaign and the roster character's id; the server must link that exact character
    // and must not create a character copy.
    const before = await database
      .select({ id: characters.id })
      .from(characters)
      .where(eq(characters.userId, userId));

    const { status, json } = await call('POST', '/v1/sessions', {
      campaign_id: campaignId,
      character_id: aliceId,
      status: 'active',
    });

    expect(status).toBe(201);
    expect(json.character_id).toBe(aliceId);

    const after = await database
      .select({ id: characters.id })
      .from(characters)
      .where(eq(characters.userId, userId));
    expect(after.map((c) => c.id).sort()).toEqual(before.map((c) => c.id).sort());
  });
});
