-- #2018 follow-up (strategist PASS on #2022): a re-ingest writes one campaign's chunks and its
-- story map in one transaction, and a place key the new map drops leaves player progress in a
-- defined state. The ingest writes through the Supabase client, which has no transactions; one
-- function call is one statement, so everything below commits together or not at all.
--
-- story_map_progress has no foreign key to story_map_places (progress is keyed by the player's
-- campaign and character, places by the starter campaign), so before this a removed key stayed
-- in progress. A playthrough whose current place (its newest visited_at) was removed kept that
-- key as its current place, on a map that no longer has it.
--
-- Both functions are SECURITY INVOKER: they run with the caller's rights (the ingest's service
-- role, granted on the story map tables by 0042). The public API roles get nothing. They read
-- game_sessions to find a starter campaign's playthroughs, which the ingest never read before,
-- so service_role is granted SELECT on it below (a no-op where it already has it).

-- Playthroughs of one starter campaign that have progress on any of p_keys, and how many of them
-- have their current place among p_keys. A playthrough is one character in one player campaign
-- (#1906); it belongs to the starter campaign through game_sessions.starter_campaign_id. Read-only:
-- the dry run prints these counts.
CREATE OR REPLACE FUNCTION public.story_map_progress_on_keys(p_campaign_id text, p_keys text[])
RETURNS TABLE (playthroughs integer, unplaced integer)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
  WITH plays AS (
    SELECT DISTINCT s.campaign_id, s.character_id
    FROM public.game_sessions AS s
    WHERE s.starter_campaign_id = p_campaign_id AND s.character_id IS NOT NULL
  ),
  current_place AS (
    SELECT DISTINCT ON (p.campaign_id, p.character_id) p.campaign_id, p.character_id, p.place_key
    FROM public.story_map_progress AS p
    JOIN plays USING (campaign_id, character_id)
    WHERE p.state = 'visited' AND p.visited_at IS NOT NULL
    ORDER BY p.campaign_id, p.character_id, p.visited_at DESC
  )
  SELECT
    (SELECT count(*)::integer FROM (
       SELECT DISTINCT p.campaign_id, p.character_id
       FROM public.story_map_progress AS p
       JOIN plays USING (campaign_id, character_id)
       WHERE p.place_key = ANY (p_keys)
     ) AS touched),
    (SELECT count(*)::integer FROM current_place WHERE place_key = ANY (p_keys));
$$;

-- p_chunks: null (map only) or {"updates": [{"id", "row"}], "inserts": [row], "delete_ids": [id]},
-- where a row has the campaign_chunks columns the ingest writes. A row without "embedding"
-- keeps the stored vector (--skip-embeddings).
-- p_map: null (chunks only) or {"places": [{place_key, name, zone_key, x, y, fight_env,
-- fight_size, fight_seed}], "edges": [{from_key, to_key, label, hidden}]}.
--
-- For each removed place key, in playthroughs of this starter campaign: the progress rows and
-- revealed routes naming it are deleted, and a playthrough whose current place it was is left
-- with no current place (visited_at cleared on its visited rows; the visited list keeps every
-- other place). The next accepted place becomes the current place again.
CREATE OR REPLACE FUNCTION public.reingest_campaign_write(
  p_campaign_id text,
  p_chunks jsonb,
  p_map jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  item jsonb;
  chunk public.campaign_chunks;
  changed integer;
  removed text[] := '{}';
  touched_count integer := 0;
  unplaced_count integer := 0;
BEGIN
  -- A map with no places would delete every place of the campaign and the progress on them
  -- (strategist review of #2042). It is refused before any write, chunks included.
  IF p_map IS NOT NULL AND jsonb_array_length(COALESCE(p_map -> 'places', '[]'::jsonb)) = 0 THEN
    RAISE EXCEPTION 'story map of % has no places; nothing was written', p_campaign_id;
  END IF;

  IF p_chunks IS NOT NULL THEN
    FOR item IN SELECT value FROM jsonb_array_elements(COALESCE(p_chunks -> 'updates', '[]'::jsonb))
    LOOP
      chunk := jsonb_populate_record(NULL::public.campaign_chunks, item -> 'row');
      UPDATE public.campaign_chunks AS c SET
        chunk_type = chunk.chunk_type,
        entity_name = chunk.entity_name,
        parent_entity = chunk.parent_entity,
        content = chunk.content,
        summary = chunk.summary,
        metadata = chunk.metadata,
        source_file = chunk.source_file,
        source_section = chunk.source_section,
        sequence_order = chunk.sequence_order,
        embedding = CASE WHEN (item -> 'row') ? 'embedding' THEN chunk.embedding ELSE c.embedding END
      WHERE c.id = (item ->> 'id')::uuid AND c.campaign_id = p_campaign_id;
      GET DIAGNOSTICS changed = ROW_COUNT;
      IF changed <> 1 THEN
        RAISE EXCEPTION 'campaign chunk % of % is gone; nothing was written', item ->> 'id', p_campaign_id;
      END IF;
    END LOOP;

    INSERT INTO public.campaign_chunks (
      campaign_id, chunk_type, entity_name, parent_entity, content, summary, metadata,
      source_file, source_section, sequence_order, embedding
    )
    SELECT
      p_campaign_id, r.chunk_type, r.entity_name, r.parent_entity, r.content, r.summary,
      r.metadata, r.source_file, r.source_section, r.sequence_order, r.embedding
    FROM jsonb_array_elements(COALESCE(p_chunks -> 'inserts', '[]'::jsonb)) AS e,
      jsonb_populate_record(NULL::public.campaign_chunks, e.value) AS r;

    DELETE FROM public.campaign_chunks
    WHERE campaign_id = p_campaign_id
      AND id IN (
        SELECT value::uuid
        FROM jsonb_array_elements_text(COALESCE(p_chunks -> 'delete_ids', '[]'::jsonb))
      );
  END IF;

  IF p_map IS NOT NULL THEN
    SELECT COALESCE(array_agg(pl.place_key ORDER BY pl.place_key), '{}') INTO removed
    FROM public.story_map_places AS pl
    WHERE pl.campaign_id = p_campaign_id
      AND pl.place_key NOT IN (
        SELECT e.value ->> 'place_key'
        FROM jsonb_array_elements(COALESCE(p_map -> 'places', '[]'::jsonb)) AS e
      );

    SELECT i.playthroughs, i.unplaced INTO touched_count, unplaced_count
    FROM public.story_map_progress_on_keys(p_campaign_id, removed) AS i;

    IF cardinality(removed) > 0 THEN
      WITH plays AS (
        SELECT DISTINCT s.campaign_id, s.character_id
        FROM public.game_sessions AS s
        WHERE s.starter_campaign_id = p_campaign_id AND s.character_id IS NOT NULL
      ),
      current_place AS (
        SELECT DISTINCT ON (p.campaign_id, p.character_id) p.campaign_id, p.character_id, p.place_key
        FROM public.story_map_progress AS p
        JOIN plays USING (campaign_id, character_id)
        WHERE p.state = 'visited' AND p.visited_at IS NOT NULL
        ORDER BY p.campaign_id, p.character_id, p.visited_at DESC
      )
      UPDATE public.story_map_progress AS p SET visited_at = NULL
      FROM current_place AS c
      WHERE c.place_key = ANY (removed)
        AND p.campaign_id = c.campaign_id
        AND p.character_id = c.character_id
        AND p.state = 'visited';

      DELETE FROM public.story_map_progress AS p
      USING (
        SELECT DISTINCT s.campaign_id, s.character_id
        FROM public.game_sessions AS s
        WHERE s.starter_campaign_id = p_campaign_id AND s.character_id IS NOT NULL
      ) AS plays
      WHERE p.campaign_id = plays.campaign_id
        AND p.character_id = plays.character_id
        AND p.place_key = ANY (removed);

      DELETE FROM public.story_map_revealed_edges AS r
      USING (
        SELECT DISTINCT s.campaign_id, s.character_id
        FROM public.game_sessions AS s
        WHERE s.starter_campaign_id = p_campaign_id AND s.character_id IS NOT NULL
      ) AS plays
      WHERE r.campaign_id = plays.campaign_id
        AND r.character_id = plays.character_id
        AND (r.from_key = ANY (removed) OR r.to_key = ANY (removed));
    END IF;

    INSERT INTO public.story_map_places (
      campaign_id, place_key, name, zone_key, x, y, fight_env, fight_size, fight_seed, updated_at
    )
    SELECT
      p_campaign_id,
      e.value ->> 'place_key',
      e.value ->> 'name',
      e.value ->> 'zone_key',
      (e.value ->> 'x')::real,
      (e.value ->> 'y')::real,
      e.value ->> 'fight_env',
      e.value ->> 'fight_size',
      (e.value ->> 'fight_seed')::integer,
      now()
    FROM jsonb_array_elements(COALESCE(p_map -> 'places', '[]'::jsonb)) AS e
    ON CONFLICT (campaign_id, place_key) DO UPDATE SET
      name = excluded.name,
      zone_key = excluded.zone_key,
      x = excluded.x,
      y = excluded.y,
      fight_env = excluded.fight_env,
      fight_size = excluded.fight_size,
      fight_seed = excluded.fight_seed,
      updated_at = excluded.updated_at;

    DELETE FROM public.story_map_places
    WHERE campaign_id = p_campaign_id AND place_key = ANY (removed);

    PERFORM public.replace_story_map_edges(p_campaign_id, COALESCE(p_map -> 'edges', '[]'::jsonb));
  END IF;

  RETURN jsonb_build_object(
    'removed_keys', to_jsonb(removed),
    'playthroughs_touched', touched_count,
    'playthroughs_unplaced', unplaced_count
  );
END;
$$;

GRANT SELECT ON TABLE public.game_sessions TO service_role;

REVOKE ALL ON FUNCTION public.story_map_progress_on_keys(text, text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.story_map_progress_on_keys(text, text[]) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.story_map_progress_on_keys(text, text[]) TO service_role;

REVOKE ALL ON FUNCTION public.reingest_campaign_write(text, jsonb, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reingest_campaign_write(text, jsonb, jsonb) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reingest_campaign_write(text, jsonb, jsonb) TO service_role;
