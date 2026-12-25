/**
 * #1703 Part B: a one-shot session ended by hand (POST /v1/sessions/:id/complete with no
 * summary) must be offered through the two choices when the game URL is opened — never
 * silently replaced with session 2. Resume restores the same messages and clock value;
 * Start new session creates session 2; an engine-finished one-shot (non-empty summary)
 * remains non-resumable (409 one_shot).
 */
import { afterAll, beforeAll, expect, it, mock } from 'bun:test';
import { and, eq, sql } from 'drizzle-orm';

import {
  campaigns,
  characterStats,
  characters,
  dialogueHistory,
  gameSessions,
  sessionTrackers,
} from '../../../../../db/schema/index';
import { isFinishedOneShotSession } from '../../../../../shared/one-shot-completion.js';
import { EXPIRED_SESSION_COMPLETE_WIRE_BODY } from '../../../../../shared/test-fixtures/expired-session-complete';
import {
  type FallenHeroIds,
  fallenHeroListRow,
  heroSessionContext,
} from '../../../../../shared/test-fixtures/fallen-hero-playthrough';
import {
  FINISHED_ONE_SHOT_SUMMARY,
  finishedOneShotContext,
  finishedOneShotListRow,
} from '../../../../../shared/test-fixtures/finished-one-shot-playthrough';
import {
  PREMADE_TEMPLATE_ROW,
  premadeCreateBody,
} from '../../../../../shared/test-fixtures/premade-create-body';
import { XP_TO_REACH_LEVEL } from '../../../../../shared/xp-tables';
import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

if (hasRealDb && !process.env.DATABASE_URL && process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}
if (hasRealDb) {
  process.env.CORS_ORIGIN ??= 'http://localhost:5173';
  process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';
  process.env.PORT ??= '8888';
}

const ownerId = testId('1703-owner');
const otherUserId = testId('2080-other');
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) => {
    const header = request.headers.get('authorization');
    if (header === 'Bearer 1703-owner-token') {
      return { user: { userId: ownerId, email: 'owner@example.test', plan: 'free' }, error: null };
    }
    if (header === 'Bearer 2080-other-token') {
      return {
        user: { userId: otherUserId, email: 'other@example.test', plan: 'free' },
        error: null,
      };
    }
    return { user: null, error: 'Unauthorized' };
  },
}));

const { pipeline, SessionService } = await importWithRealDb(async () => {
  const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
  const { sessionsRoutes } = await import('../sessions.js');
  const { charactersRoutes } = await import('../characters.js');
  const { SessionService } = await import('../../../services/session-service.js');
  return {
    pipeline: createRequestPipelineApp().use(sessionsRoutes).use(charactersRoutes),
    SessionService,
  };
});

// #2015: a starter template of this run's own, so no other suite or concurrent run touches it.
const TEMPLATE_2015_ID = crypto.randomUUID();
const STARTER_2015_ID = `starter-2015-${process.pid}`;

describeWithDb('One-shot ended by hand offers the two choices (#1703)', () => {
  let db: ReturnType<typeof realDb>;
  const owner = { authorization: 'Bearer 1703-owner-token', 'content-type': 'application/json' };

  const post = (path: string, body: Record<string, unknown> = {}): Promise<Response> =>
    pipeline.handle(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: owner,
        body: JSON.stringify(body),
      }),
    );

  const get = (path: string): Promise<Response> =>
    pipeline.handle(new Request(`http://localhost${path}`, { headers: owner }));

  const seedActiveOneShot = async () => {
    const [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({
        userId: ownerId,
        name: testId('1703-oneshot'),
        campaignLength: 'one-shot',
      })
      .returning({ id: campaigns.id });
    const [{ id: characterId }] = await db
      .insert(characters)
      .values({
        userId: ownerId,
        campaignId,
        name: testId('1703-hero'),
        class: 'Fighter',
        level: 1,
      })
      .returning({ id: characters.id });
    await db.insert(characterStats).values({
      characterId,
      charisma: 10,
      maxHitPoints: 12,
      currentHitPoints: 12,
      temporaryHitPoints: 0,
      isConscious: true,
      vitalState: 'standing',
    });
    const [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({
        campaignId,
        characterId,
        status: 'active',
        sessionNumber: 1,
        currentSceneDescription: 'Rain lashes the bell tower of Oakhaven.',
        turnCount: 6,
      })
      .returning({ id: gameSessions.id });
    await db.insert(dialogueHistory).values([
      {
        sessionId,
        speakerType: 'player',
        message: 'I inspect the cracked bell.',
        sequenceNumber: 1,
      },
      {
        sessionId,
        speakerType: 'dm',
        message: 'A faint chime answers from below.',
        sequenceNumber: 2,
      },
      {
        sessionId,
        speakerType: 'player',
        message: 'I descend the spiral stair.',
        sequenceNumber: 3,
      },
    ]);
    await db.insert(sessionTrackers).values({
      sessionId,
      name: 'Midnight Toll',
      value: 4,
      limit: 6,
    });
    return { campaignId, characterId, sessionId };
  };

  /**
   * Replays the exact HTTP sequence `use-session-initialization.ts` runs when a player opens
   * `/app/game/:campaignId?character=:characterId` (no session id, no continue flag).
   */
  const openGameUrl = async (campaignId: string, characterId: string) => {
    const listRes = await get(
      `/v1/sessions?campaign_id=${campaignId}&character_id=${characterId}&limit=5`,
    );
    expect(listRes.status).toBe(200);
    const sessions = (await listRes.json()) as Array<{
      id: string;
      status: string;
      session_number: number | null;
      current_scene_description: string | null;
    }>;

    const active = sessions.find((s) => s.status === 'active');
    if (active) return { state: 'active' as const, sessionId: active.id };

    const lastCompleted = sessions.find((s) => s.status === 'completed');
    if (!lastCompleted) throw new Error('Expected a completed session');

    const ctxRes = await get(`/v1/sessions/${lastCompleted.id}/context`);
    expect(ctxRes.status).toBe(200);
    const ctx = (await ctxRes.json()) as {
      status?: string | null;
      summary?: string | null;
      campaign?: { campaignLength?: string | null } | null;
      character?: { stats?: { vital_state?: string | null } | null } | null;
    };
    const isFallen = ctx.character?.stats?.vital_state === 'dead';
    if (isFallen) return { state: 'fallen' as const, sessionId: lastCompleted.id };

    const isCompletedOneShot = isFinishedOneShotSession({
      status: ctx.status,
      campaignLength: ctx.campaign?.campaignLength,
      summary: ctx.summary,
    });
    if (isCompletedOneShot)
      return { state: 'completed_one_shot' as const, sessionId: lastCompleted.id };

    const resumableRes = await get(
      `/v1/sessions/resumable?campaign_id=${campaignId}&character_id=${characterId}`,
    );
    expect(resumableRes.status).toBe(200);
    const resumable = (await resumableRes.json()) as Array<{ id: string }>;
    if (resumable.length > 0) {
      return { state: 'choosing' as const, resumableIds: resumable.map((r) => r.id) };
    }

    // All three checks empty -> silent continuation (the bug path in use-session-initialization.ts:380).
    const nextNumber = Math.max(...sessions.map((s) => s.session_number ?? 1)) + 1;
    const createRes = await post('/v1/sessions', {
      session_number: nextNumber,
      status: 'active',
      campaign_id: campaignId,
      character_id: characterId,
      turn_count: 0,
      current_scene_description: lastCompleted.current_scene_description ?? 'Continuing...',
      session_notes: `Continuing from Session ${lastCompleted.session_number ?? 1}`,
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: string };
    return { state: 'created_continuation' as const, sessionId: created.id };
  };

  const sessionCount = async (campaignId: string, characterId: string): Promise<number> =>
    (
      await db
        .select({ id: gameSessions.id })
        .from(gameSessions)
        .where(
          and(eq(gameSessions.campaignId, campaignId), eq(gameSessions.characterId, characterId)),
        )
    ).length;

  beforeAll(async () => {
    if (!hasRealDb) return;
    db = realDb();
    await db.execute(sql`DELETE FROM starter_character_templates WHERE id = ${TEMPLATE_2015_ID}`);
    await db.execute(sql`DELETE FROM starter_campaigns WHERE id = ${STARTER_2015_ID}`);
    await db.execute(sql`INSERT INTO starter_campaigns (id, slug, title, genre, tone, difficulty, premise, is_complete, is_published)
      VALUES (${STARTER_2015_ID}, ${STARTER_2015_ID}, 'Gardener 2015', ARRAY['fantasy']::text[], ARRAY['heroic']::text[],
              CAST(${'medium'} AS campaign_difficulty), 'Fixture for #2015.', false, false)`);
    await db.execute(sql`INSERT INTO starter_character_templates
        (id, starter_campaign_id, template_key, name, race, class, background, level,
         ability_scores, skills, languages, equipment)
      VALUES (${TEMPLATE_2015_ID}, ${STARTER_2015_ID}, 'gardener-2015-hero', ${PREMADE_TEMPLATE_ROW.name},
              ${PREMADE_TEMPLATE_ROW.race}, ${PREMADE_TEMPLATE_ROW.class}, ${PREMADE_TEMPLATE_ROW.background}, ${PREMADE_TEMPLATE_ROW.level},
              CAST(${JSON.stringify(PREMADE_TEMPLATE_ROW.abilityScores)} AS jsonb),
              CAST(${JSON.stringify(PREMADE_TEMPLATE_ROW.skills)} AS jsonb),
              CAST(${JSON.stringify(PREMADE_TEMPLATE_ROW.languages)} AS jsonb),
              CAST(${'[]'} AS jsonb))`);
  });

  afterAll(async () => {
    if (hasRealDb) {
      await db
        .execute(sql`DELETE FROM starter_character_templates WHERE id = ${TEMPLATE_2015_ID}`)
        .catch(() => {});
      await db
        .execute(sql`DELETE FROM starter_campaigns WHERE id = ${STARTER_2015_ID}`)
        .catch(() => {});
    }
    await closeRealDb();
  });

  it('End session in a one-shot -> open game URL: no session 2 until chosen; Resume restores messages and clock; Start new session creates session 2', async () => {
    const seeded = await seedActiveOneShot();

    // 1. Player clicks End session (POST /v1/sessions/:id/complete with no summary).
    const endRes = await post(`/v1/sessions/${seeded.sessionId}/complete`, {});
    expect(endRes.status).toBe(200);
    const ended = (await endRes.json()) as { status: string; summary: string | null };
    expect(ended.status).toBe('completed');
    expect(ended.summary).toBeNull();

    // 2. Player opens the game URL with no session id and no continue flag.
    const opened = await openGameUrl(seeded.campaignId, seeded.characterId);
    expect(opened.state).toBe('choosing');
    if (opened.state === 'choosing') {
      expect(opened.resumableIds).toEqual([seeded.sessionId]);
    }
    // No second session row was created before the player chose.
    expect(await sessionCount(seeded.campaignId, seeded.characterId)).toBe(1);

    // 3. Player chooses "Resume session": reopens session 1 with its messages and clock value intact.
    const resumeRes = await post(`/v1/sessions/${seeded.sessionId}/resume`, {});
    expect(resumeRes.status).toBe(200);
    const resumed = (await resumeRes.json()) as { id: string; status: string; end_time: unknown };
    expect(resumed.id).toBe(seeded.sessionId);
    expect(resumed.status).toBe('active');
    expect(resumed.end_time).toBeNull();
    expect(await sessionCount(seeded.campaignId, seeded.characterId)).toBe(1);

    const restoredMessages = await db
      .select({ speakerType: dialogueHistory.speakerType, message: dialogueHistory.message })
      .from(dialogueHistory)
      .where(eq(dialogueHistory.sessionId, seeded.sessionId));
    expect(restoredMessages.map((m) => m.message).sort()).toEqual([
      'A faint chime answers from below.',
      'I descend the spiral stair.',
      'I inspect the cracked bell.',
    ]);

    const trackersRes = await get(`/v1/sessions/${seeded.sessionId}/trackers`);
    expect(trackersRes.status).toBe(200);
    const trackersBody = (await trackersRes.json()) as {
      trackers: Array<{ name: string; value: number; limit: number }>;
    };
    expect(trackersBody.trackers).toEqual([{ name: 'Midnight Toll', value: 4, limit: 6 }]);

    // 4. End session again, then choose "Start new session" (continue=1 -> POST /v1/sessions).
    const endAgainRes = await post(`/v1/sessions/${seeded.sessionId}/complete`, {});
    expect(endAgainRes.status).toBe(200);

    const createSession2Res = await post('/v1/sessions', {
      session_number: 2,
      status: 'active',
      campaign_id: seeded.campaignId,
      character_id: seeded.characterId,
      turn_count: 0,
      current_scene_description: 'Rain lashes the bell tower of Oakhaven.',
      session_notes: 'Continuing from Session 1',
    });
    expect(createSession2Res.status).toBe(201);
    const session2 = (await createSession2Res.json()) as {
      id: string;
      session_number: number;
      status: string;
    };
    expect(session2.id).not.toBe(seeded.sessionId);
    expect(session2.session_number).toBe(2);
    expect(session2.status).toBe('active');
    expect(await sessionCount(seeded.campaignId, seeded.characterId)).toBe(2);
  });

  it('End session on the last page of a finished one-shot keeps its ending (#2320)', async () => {
    const seeded = await seedActiveOneShot();
    const summary = 'The Midnight Toll struck six — the adventure ends.';
    await post(`/v1/sessions/${seeded.sessionId}/complete`, { summary });

    const pressed = await post(`/v1/sessions/${seeded.sessionId}/complete`, {});

    expect(((await pressed.json()) as { summary: string | null }).summary).toBe(summary);
    expect((await openGameUrl(seeded.campaignId, seeded.characterId)).state).toBe(
      'completed_one_shot',
    );
  });

  it('a one-shot finished with a completion summary stays non-resumable (409 one_shot) and excluded from /resumable', async () => {
    const seeded = await seedActiveOneShot();

    // Engine finishes the one-shot with a completion summary.
    const finishRes = await post(`/v1/sessions/${seeded.sessionId}/complete`, {
      summary: 'The Midnight Toll struck six — the adventure ends.',
    });
    expect(finishRes.status).toBe(200);

    const resumableRes = await get(
      `/v1/sessions/resumable?campaign_id=${seeded.campaignId}&character_id=${seeded.characterId}`,
    );
    expect(resumableRes.status).toBe(200);
    expect(((await resumableRes.json()) as unknown[]).length).toBe(0);

    const resumeRes = await post(`/v1/sessions/${seeded.sessionId}/resume`, {});
    expect(resumeRes.status).toBe(409);
    expect(((await resumeRes.json()) as { reason: string }).reason).toBe('one_shot');

    // Opening the game URL restores the finished one-shot end state and creates no session 2.
    const opened = await openGameUrl(seeded.campaignId, seeded.characterId);
    expect(opened.state).toBe('completed_one_shot');
    expect(await sessionCount(seeded.campaignId, seeded.characterId)).toBe(1);
  });
  it('#2015: an expired one-shot session completed with the expiry body stays resumable, never a finished one-shot', async () => {
    const seeded = await seedActiveOneShot();

    // The game route's expiry cleanup (use-session-management.cleanupSession) posts this body.
    const endRes = await post(
      `/v1/sessions/${seeded.sessionId}/complete`,
      EXPIRED_SESSION_COMPLETE_WIRE_BODY,
    );
    expect(endRes.status).toBe(200);
    const ended = (await endRes.json()) as { status: string; summary: string | null };
    expect(ended.status).toBe('completed');
    expect(ended.summary).toBeNull();

    // Opening the game URL offers the choice; it does not show "Adventure complete".
    const opened = await openGameUrl(seeded.campaignId, seeded.characterId);
    expect(opened.state).toBe('choosing');
    const resumeRes = await post(`/v1/sessions/${seeded.sessionId}/resume`, {});
    expect(resumeRes.status).toBe(200);
  });

  it('#2028: resume moves updated_at and keeps start_time, and both reach the list and get rows', async () => {
    const seeded = await seedActiveOneShot();
    const longAgo = new Date(Date.now() - 47 * 24 * 60 * 60 * 1000);
    await db
      .update(gameSessions)
      .set({ startTime: longAgo, updatedAt: longAgo })
      .where(eq(gameSessions.id, seeded.sessionId));

    const endRes = await post(
      `/v1/sessions/${seeded.sessionId}/complete`,
      EXPIRED_SESSION_COMPLETE_WIRE_BODY,
    );
    expect(endRes.status).toBe(200);
    const beforeResume = Date.now();
    const resumeRes = await post(`/v1/sessions/${seeded.sessionId}/resume`, {});
    expect(resumeRes.status).toBe(200);

    // The client's expiry (isSessionExpired, #2028) reads these two fields from the list row
    // on open and from the get row in the periodic check.
    const listRes = await get(
      `/v1/sessions?campaign_id=${seeded.campaignId}&character_id=${seeded.characterId}&limit=5`,
    );
    expect(listRes.status).toBe(200);
    const listed = ((await listRes.json()) as Array<Record<string, unknown>>).find(
      (row) => row.id === seeded.sessionId,
    );
    const getRes = await get(`/v1/sessions/${seeded.sessionId}`);
    expect(getRes.status).toBe(200);
    const fetched = (await getRes.json()) as Record<string, unknown>;

    for (const row of [listed, fetched]) {
      expect(row?.status).toBe('active');
      expect(new Date(String(row?.start_time)).getTime()).toBe(longAgo.getTime());
      expect(new Date(String(row?.updated_at)).getTime()).toBeGreaterThanOrEqual(
        beforeResume - 1000,
      );
    }
  });

  it('#2015: a premade start after a finished one-shot makes a new playthrough at the template level and XP', async () => {
    const [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId: ownerId, name: testId('2015-oneshot'), campaignLength: 'one-shot' })
      .returning({ id: campaigns.id });

    // The premade copy as seedStarterCharacter posts it (shared fixture), in the player's campaign.
    const createHero = async (): Promise<{ id: string }> => {
      const res = await post('/v1/characters', {
        ...premadeCreateBody(TEMPLATE_2015_ID),
        campaign_id: campaignId,
      });
      expect(res.status).toBe(201);
      return (await res.json()) as { id: string };
    };
    // The session body createGameSession (use-session-management.ts) posts on the new=true path.
    const startSession = async (characterId: string): Promise<Response> =>
      post('/v1/sessions', {
        session_number: 1,
        status: 'active',
        campaign_id: campaignId,
        character_id: characterId,
        turn_count: 0,
        current_scene_description: 'The adventure begins...',
        session_notes: '',
        starter_campaign_id: STARTER_2015_ID,
      });

    // 1. First playthrough: start, play, and the engine finishes the one-shot (story-ending.ts
    //    calls SessionService.completeSession with the ending summary). The hero earned XP.
    const firstHero = await createHero();
    const firstRes = await startSession(firstHero.id);
    expect(firstRes.status).toBe(201);
    const first = (await firstRes.json()) as { id: string };
    await db.update(gameSessions).set({ turnCount: 9 }).where(eq(gameSessions.id, first.id));
    await db
      .update(characters)
      .set({ experiencePoints: 2700, level: 4 })
      .where(eq(characters.id, firstHero.id));
    await SessionService.completeSession(first.id, ownerId, FINISHED_ONE_SHOT_SUMMARY);
    const [finishedBefore] = await db
      .select()
      .from(gameSessions)
      .where(eq(gameSessions.id, first.id));

    // 2. Play as the same premade again. The campaign page lists the campaign's sessions, finds
    //    the hero's saved playthrough, and asks the session context whether its latest session
    //    finished the one-shot (withoutFinishedOneShots -> fetchSessionCompletionState).
    const listRes = await get(`/v1/sessions?campaign_id=${campaignId}&limit=100&offset=0`);
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as Array<{
      id: string;
      status: string;
      character_id: string;
      starter_campaign_id: string | null;
      character: { starter_template_id: string | null } | null;
    }>;
    const saved = listed.filter(
      (row) =>
        row.starter_campaign_id === STARTER_2015_ID &&
        row.character?.starter_template_id === TEMPLATE_2015_ID,
    );
    expect(saved.map((row) => row.id)).toEqual([first.id]);
    // The client test (src/pages/__tests__/finished-one-shot-start-2015.test.ts) runs the real
    // start decision over these same bodies.
    const fixtureIds = {
      sessionId: first.id,
      characterId: firstHero.id,
      campaignId,
      starterCampaignId: STARTER_2015_ID,
      templateId: TEMPLATE_2015_ID,
    };
    expect(saved[0]).toMatchObject(finishedOneShotListRow(fixtureIds));
    const ctxRes = await get(`/v1/sessions/${first.id}/context`);
    expect(ctxRes.status).toBe(200);
    const ctx = (await ctxRes.json()) as {
      status?: string | null;
      summary?: string | null;
      campaign?: { campaignLength?: string | null } | null;
    };
    expect(ctx).toMatchObject(finishedOneShotContext(fixtureIds));
    expect(
      isFinishedOneShotSession({
        status: ctx.status,
        campaignLength: ctx.campaign?.campaignLength,
        summary: ctx.summary,
      }),
    ).toBe(true);

    // 3. No playthrough is left to continue, so the start seeds a new copy and opens it with
    //    new=true: a new session at turn 0 on the opening scene.
    const secondHero = await createHero();
    expect(secondHero.id).not.toBe(firstHero.id);
    const secondRes = await startSession(secondHero.id);
    expect(secondRes.status).toBe(201);
    const second = (await secondRes.json()) as {
      id: string;
      status: string;
      turn_count: number;
      current_scene_description: string;
    };
    expect(second.id).not.toBe(first.id);
    expect(second.status).toBe('active');
    expect(second.turn_count).toBe(0);
    expect(second.current_scene_description).toBe('The adventure begins...');

    const [secondRow] = await db
      .select({ level: characters.level, xp: characters.experiencePoints })
      .from(characters)
      .where(eq(characters.id, secondHero.id));
    expect(secondRow.level).toBe(PREMADE_TEMPLATE_ROW.level);
    expect(secondRow.xp).toBe(XP_TO_REACH_LEVEL[PREMADE_TEMPLATE_ROW.level]);

    // The new session opens live: not the completion end state.
    const newCtxRes = await get(`/v1/sessions/${second.id}/context`);
    const newCtx = (await newCtxRes.json()) as {
      status?: string | null;
      summary?: string | null;
      campaign?: { campaignLength?: string | null } | null;
    };
    expect(
      isFinishedOneShotSession({
        status: newCtx.status,
        campaignLength: newCtx.campaign?.campaignLength,
        summary: newCtx.summary,
      }),
    ).toBe(false);

    // 4. The finished session stays in Saved games exactly as it was.
    const [finishedAfter] = await db
      .select()
      .from(gameSessions)
      .where(eq(gameSessions.id, first.id));
    expect(finishedAfter).toEqual(finishedBefore);
    expect(finishedAfter.status).toBe('completed');
    expect(finishedAfter.summary).toBe(FINISHED_ONE_SHOT_SUMMARY);
  });

  /**
   * #2080: this case pins the SHAPE of what the real routes answer (the list row, the session
   * context, the `fallen` refusal, owner scoping) to the shared fixture the client tests run over.
   * It does not prove the start skips a fallen game: that decision is client code, and the
   * regression proof is the client tests (fallen-hero-start-2080, CampaignDetailPage,
   * use-character-selection), which fail without the fix. If the routes change shape, this case
   * fails first and says the client's fixture is stale.
   */
  it('#2080: the bodies a premade start reads for a hero who died, as the real routes send them', async () => {
    const [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId: ownerId, name: testId('2080-campaign') })
      .returning({ id: campaigns.id });
    const createHero = async (): Promise<{ id: string }> => {
      const res = await post('/v1/characters', {
        ...premadeCreateBody(TEMPLATE_2015_ID),
        campaign_id: campaignId,
      });
      expect(res.status).toBe(201);
      return (await res.json()) as { id: string };
    };
    const startSession = async (characterId: string): Promise<{ id: string }> => {
      const res = await post('/v1/sessions', {
        session_number: 1,
        status: 'active',
        campaign_id: campaignId,
        character_id: characterId,
        turn_count: 0,
        current_scene_description: 'The adventure begins...',
        session_notes: '',
        starter_campaign_id: STARTER_2015_ID,
      });
      expect(res.status).toBe(201);
      return (await res.json()) as { id: string };
    };

    // One hero who lives and one who dies in play. Death sets character_stats.vital_state. A death
    // outside combat leaves the session `active` (the case below starts there); a party defeat in
    // combat completes it in the same transaction (combat-ending.ts), which step 3 reproduces.
    const living = await createHero();
    const livingSession = await startSession(living.id);
    const fallen = await createHero();
    const fallenSession = await startSession(fallen.id);
    const killed = await db
      .update(characterStats)
      .set({ vitalState: 'dead', currentHitPoints: 0, isConscious: false, diedAt: new Date() })
      .where(eq(characterStats.characterId, fallen.id))
      .returning({ id: characterStats.id });
    expect(killed).toHaveLength(1);

    const idsOf = (sessionId: string, characterId: string): FallenHeroIds => ({
      sessionId,
      characterId,
      campaignId,
      starterCampaignId: STARTER_2015_ID,
      templateId: TEMPLATE_2015_ID,
    });
    const fallenIds = idsOf(fallenSession.id, fallen.id);
    const livingIds = idsOf(livingSession.id, living.id);

    // 1. The campaign page lists the campaign's sessions: both heroes' games are rows, and the
    //    list says nothing about who died.
    const readList = async (headers = owner): Promise<Array<Record<string, unknown>>> => {
      const res = await pipeline.handle(
        new Request(`http://localhost/v1/sessions?campaign_id=${campaignId}&limit=100&offset=0`, {
          headers,
        }),
      );
      expect(res.status).toBe(200);
      return (await res.json()) as Array<Record<string, unknown>>;
    };
    const listed = await readList();
    const fallenRow = listed.find((row) => row.id === fallenSession.id);
    expect(fallenRow).toMatchObject(fallenHeroListRow(fallenIds, 'active'));
    expect(listed.find((row) => row.id === livingSession.id)).toMatchObject(
      fallenHeroListRow(livingIds, 'active'),
    );
    expect(JSON.stringify(fallenRow)).not.toContain('vital_state');

    // 2. The session context is where the start reads death (fetchSessionFallenState). The client
    //    test (src/pages/__tests__/fallen-hero-start-2080.test.ts) runs the real start decision
    //    over these same bodies: the fallen hero is dropped, the living one stays.
    const readContext = async (sessionId: string): Promise<Record<string, unknown>> => {
      const res = await get(`/v1/sessions/${sessionId}/context`);
      expect(res.status).toBe(200);
      return (await res.json()) as Record<string, unknown>;
    };
    expect(await readContext(fallenSession.id)).toMatchObject(
      heroSessionContext(fallenIds, 'active', 'dead'),
    );
    expect(await readContext(livingSession.id)).toMatchObject(
      heroSessionContext(livingIds, 'active', 'standing'),
    );

    // 3. The fallen game ends (a combat death, End session, or the 7-day expiry body: all leave no
    //    summary) and the hero is still not resumable: still dead in the context, and the server refuses to resume it.
    const endRes = await post(
      `/v1/sessions/${fallenSession.id}/complete`,
      EXPIRED_SESSION_COMPLETE_WIRE_BODY,
    );
    expect(endRes.status).toBe(200);
    const relisted = await readList();
    expect(relisted.find((row) => row.id === fallenSession.id)).toMatchObject(
      fallenHeroListRow(fallenIds, 'completed'),
    );
    expect(await readContext(fallenSession.id)).toMatchObject(
      heroSessionContext(fallenIds, 'completed', 'dead'),
    );
    const resumeRes = await post(`/v1/sessions/${fallenSession.id}/resume`, {});
    expect(resumeRes.status).toBe(409);
    expect(await resumeRes.json()).toMatchObject({ reason: 'fallen' });

    // 4. Owner scope: another user sees none of it. Not the rows, and not who died.
    const other = { authorization: 'Bearer 2080-other-token', 'content-type': 'application/json' };
    expect(await readList(other)).toEqual([]);
    const otherCtx = await pipeline.handle(
      new Request(`http://localhost/v1/sessions/${fallenSession.id}/context`, { headers: other }),
    );
    expect(otherCtx.status).toBe(404);

    // The dead hero's game is left exactly as it was: the start only declines to resume it.
    const [stillThere] = await db
      .select({ status: gameSessions.status, characterId: gameSessions.characterId })
      .from(gameSessions)
      .where(eq(gameSessions.id, fallenSession.id));
    expect(stillThere).toEqual({ status: 'completed', characterId: fallen.id });
  });
});
