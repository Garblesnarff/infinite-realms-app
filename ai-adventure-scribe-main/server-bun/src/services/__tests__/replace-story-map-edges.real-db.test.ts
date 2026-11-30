/**
 * #1752 follow-up: replace_story_map_edges (db/migrations/20261126_replace_story_map_edges.sql)
 * replaces one starter campaign's routes in one transaction. The ingest tool calls it through
 * the Supabase client; this suite calls the same function on the replayed schema.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import postgres from 'postgres';

import { describeWithDb, hasRealDb, realDbUrl, testId } from './fixtures/real-db.ts';

describeWithDb('#1752 replace_story_map_edges', () => {
  let sql: ReturnType<typeof postgres>;
  const starterId = testId('starter-edges');
  const edges = (rows: Array<[string, string, boolean?, string?]>) =>
    sql.json(
      rows.map(([from_key, to_key, hidden, label]) => ({
        from_key,
        to_key,
        hidden: hidden ?? false,
        label: label ?? null,
      })),
    );
  const stored = async () =>
    (
      await sql<Array<{ route: string }>>`
        SELECT from_key || '>' || to_key || CASE WHEN hidden THEN ' hidden' ELSE '' END AS route
        FROM story_map_edges WHERE campaign_id = ${starterId} ORDER BY 1`
    ).map((row) => row.route);

  beforeAll(async () => {
    sql = postgres(realDbUrl, { max: 1, connect_timeout: 10, onnotice: () => {} });
    await sql`INSERT INTO starter_campaigns (id, slug, title, genre, tone, difficulty, premise)
              VALUES (${starterId}, ${starterId}, 'Edges fixture', ${['horror']}, ${['grim']},
                      'medium', 'A fixture.')`;
  });

  afterAll(async () => {
    await sql`DELETE FROM starter_campaigns WHERE id = ${starterId}`;
    await sql.end({ timeout: 5 });
  });

  it('replaces the whole set and returns the number of rows written', async () => {
    const [first] = await sql`SELECT public.replace_story_map_edges(${starterId}, ${edges([
      ['a', 'b'],
      ['b', 'a'],
      ['b', 'c', true, 'secret stair'],
    ])}) AS n`;
    expect(first.n).toBe(3);
    expect(await stored()).toEqual(['a>b', 'b>a', 'b>c hidden']);

    const [second] = await sql`SELECT public.replace_story_map_edges(${starterId}, ${edges([
      ['a', 'c'],
    ])}) AS n`;
    expect(second.n).toBe(1);
    expect(await stored()).toEqual(['a>c']);
  });

  it('a failed insert rolls the delete back, so the old routes stay', async () => {
    const bad = sql.json([
      { from_key: 'a', to_key: 'b' },
      { from_key: null, to_key: 'c' },
    ]);
    await expect(sql`SELECT public.replace_story_map_edges(${starterId}, ${bad})`).rejects.toThrow(
      /null value/,
    );
    expect(await stored()).toEqual(['a>c']);
  });

  it('the public API role may not call it', async () => {
    await expect(
      sql.begin(async (tx) => {
        await tx`SET LOCAL ROLE anon`;
        await tx`SELECT public.replace_story_map_edges(${starterId}, '[]'::jsonb)`;
      }),
    ).rejects.toThrow(/permission denied/);
    expect(await stored()).toEqual(['a>c']);
  });
});

class RollbackAfterAssertions extends Error {}

/**
 * #1821: migration 0042 grants service_role on the four story map tables
 * (db/migrations/0042_story_map_service_role_grant.sql). The ingest writes
 * through the Supabase client with the service-role key
 * (tools/lore-keeper-ingest/src/reingest-database.ts); before 0042 the first
 * read failed with "Could not find the table 'public.story_map_places' in the
 * schema cache" because the tables carried the owner's ACL only.
 *
 * This suite asserts against the replayed schema: CI provisions the test DB
 * with scripts/test-migrations.sh, which applies 0042, so the test does NOT
 * re-apply the migration file (a second CREATE POLICY would error). As
 * service_role it inserts and reads a place and calls
 * replace_story_map_edges; as authenticated the select is refused (42501).
 * Everything runs in one transaction that is always rolled back.
 */
describeWithDb('#1821 story-map service_role grant', () => {
  const grantSql = postgres(realDbUrl, { max: 1, connect_timeout: 10, onnotice: () => {} });
  const grantStarterId = testId('story-map-0042');

  afterAll(async () => {
    await grantSql.end({ timeout: 5 });
  });

  it('service_role can write and read the story map tables; authenticated cannot read', async () => {
    try {
      await grantSql.begin(async (tx) => {
        await tx`INSERT INTO starter_campaigns (id, slug, title, genre, tone, difficulty, premise)
                 VALUES (${grantStarterId}, ${grantStarterId}, 'Grant fixture', ${['horror']}, ${['grim']},
                         'medium', 'A fixture.')`;

        await tx`SET LOCAL ROLE service_role`;
        // INSERT proves the INSERT grant plus the service_role RLS policy (a
        // write with RLS on and no policy errors 42501); the SELECT proves
        // the SELECT grant plus the policy read path.
        await tx`INSERT INTO public.story_map_places (campaign_id, place_key, name, zone_key, x, y, fight_env, fight_size, fight_seed)
                 VALUES (${grantStarterId}, 'grant-place', 'Grant Place', NULL, 1, 2, 'forest', 'small', 1)`;
        const [place] =
          await tx`SELECT place_key, name FROM public.story_map_places WHERE campaign_id = ${grantStarterId}`;
        expect(place?.place_key).toBe('grant-place');
        // The RPC proves the EXECUTE grant (db/migrations/20261126_replace_story_map_edges.sql)
        // plus the write path through the function, which runs SECURITY INVOKER as service_role.
        const [called] =
          await tx`SELECT public.replace_story_map_edges(${grantStarterId}, '[{"from_key":"a","to_key":"b","label":null,"hidden":false}]'::jsonb) AS n`;
        expect(called.n).toBe(1);
        const edges =
          await tx`SELECT from_key, to_key FROM public.story_map_edges WHERE campaign_id = ${grantStarterId}`;
        expect(edges.map((e) => `${e.from_key}>${e.to_key}`)).toEqual(['a>b']);
        // The SELECT grant lands on all four tables, not just the two above:
        // places and edges hold the rows just written, and a read of the other
        // two (whose campaign_id is uuid, not this text starter id) must resolve
        // instead of erroring 42501.
        const counts = await tx<Array<{ table_name: string; count: number }>>`
          SELECT 'story_map_places' AS table_name, count(*)::int AS count FROM public.story_map_places WHERE campaign_id = ${grantStarterId}
          UNION ALL SELECT 'story_map_edges', count(*)::int FROM public.story_map_edges WHERE campaign_id = ${grantStarterId}
        `;
        expect(Object.fromEntries(counts.map((r) => [r.table_name, r.count]))).toEqual({
          story_map_places: 1,
          story_map_edges: 1,
        });
        await tx`SELECT place_key FROM public.story_map_progress LIMIT 1`;
        await tx`SELECT from_key FROM public.story_map_revealed_edges LIMIT 1`;
        // The ingest's steady-state ops (tools/lore-keeper-ingest/src/reingest-database.ts
        // replaceStoryMap): upsert on the (campaign_id, place_key) unique index and
        // delete of removed places — both must work as service_role, not just the
        // first INSERT above.
        await tx`INSERT INTO public.story_map_places (campaign_id, place_key, name, zone_key, x, y, fight_env, fight_size, fight_seed)
                 VALUES (${grantStarterId}, 'grant-place', 'Grant Place Renamed', NULL, 1, 2, 'forest', 'small', 1)
                 ON CONFLICT (campaign_id, place_key) DO UPDATE SET name = EXCLUDED.name`;
        const [renamed] =
          await tx`SELECT name FROM public.story_map_places WHERE campaign_id = ${grantStarterId}`;
        expect(renamed?.name).toBe('Grant Place Renamed');
        const [deleted] =
          await tx`DELETE FROM public.story_map_places WHERE campaign_id = ${grantStarterId} AND place_key = 'grant-place' RETURNING place_key`;
        expect(deleted?.place_key).toBe('grant-place');

        await tx`RESET ROLE`;
        // authenticated has no table privilege at all (0038/0039 REVOKE ALL):
        // the select is refused, 42501, before RLS is even reached.
        await tx`SET LOCAL ROLE authenticated`;
        await tx`SAVEPOINT issue_1821_authenticated`;
        let deniedError: unknown;
        try {
          await tx`SELECT place_key FROM public.story_map_places WHERE campaign_id = ${grantStarterId}`;
        } catch (error) {
          deniedError = error;
        }
        await tx`ROLLBACK TO SAVEPOINT issue_1821_authenticated`;
        expect(deniedError).toBeDefined();
        expect((deniedError as { code?: string }).code).toBe('42501');

        throw new RollbackAfterAssertions();
      });
    } catch (error) {
      if (!(error instanceof RollbackAfterAssertions)) throw error;
    }
  });
});

describe('#1752 replace_story_map_edges real-DB suite', () => {
  it('says out loud when it skipped', () => {
    if (!hasRealDb)
      console.warn('replace-story-map-edges.real-db.test.ts skipped: no TEST_DATABASE_URL');
    expect(true).toBe(true);
  });
});
