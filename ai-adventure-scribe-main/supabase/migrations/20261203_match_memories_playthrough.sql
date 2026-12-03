-- =============================================================================
-- #318: similarity recall spans a character's earlier sessions.
--
-- #1898 made the importance half of recall (MemoryService.list) read every session of the same
-- character in the same campaign. This does the same for the similarity half. A new session 2
-- has no rows of its own yet, so without this, similarity returns nothing for the first turns and
-- a fact planted in session 1 reaches the DM only if it ranks in the top importance rows.
--
-- Same signature and same result columns as 20260818_memories_embedding_vector768.sql: no caller
-- changes, no HTTP request changes. CREATE OR REPLACE keeps the grants that
-- 20260706_secure_memories.sql set. Owner checks stay in the API (MemoryService.matchWithin and
-- match call SessionService.getSessionById first); the function takes a session id the caller
-- already owns.
--
-- Rule (the same as playthroughMemoryScope in memory-service.ts):
--   * the current session's rows, all of them;
--   * the rows of every other session with the same campaign AND the same character, except
--     their opening-scene rows (metadata.is_initial_memory), which each session writes once;
--   * a session with no campaign or no character reads only itself (NULL never equals NULL).
--
-- Ops: apply once in prod and record it (#1703). Safe to apply before or after the code deploy:
-- the code needs no change. Rollback: re-run the function body from 20260818_*.sql.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.match_memories(
  query_embedding vector(768),
  session_id uuid,
  match_threshold float DEFAULT 0.7,
  match_count int DEFAULT 10
)
RETURNS TABLE (
  id uuid,
  session_id uuid,
  type text,
  content text,
  importance integer,
  metadata jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  narrative_weight integer,
  emotional_tone text,
  story_arc text,
  prose_quality boolean,
  chapter_marker boolean,
  similarity float
)
LANGUAGE sql STABLE
AS $$
  SELECT
    m.id,
    m.session_id,
    m.type,
    m.content,
    m.importance,
    m.metadata,
    m.created_at,
    m.updated_at,
    m.narrative_weight,
    m.emotional_tone,
    m.story_arc,
    m.prose_quality,
    m.chapter_marker,
    1 - (m.embedding <=> query_embedding) AS similarity
  FROM public.memories m
  WHERE (
      m.session_id = match_memories.session_id
      OR (
        m.session_id IN (
          SELECT other.id
          FROM public.game_sessions cur
          JOIN public.game_sessions other
            ON other.campaign_id = cur.campaign_id
           AND other.character_id = cur.character_id
          WHERE cur.id = match_memories.session_id
        )
        AND m.metadata ->> 'is_initial_memory' IS DISTINCT FROM 'true'
      )
    )
    AND m.embedding IS NOT NULL
    AND 1 - (m.embedding <=> query_embedding) > match_threshold
  ORDER BY m.embedding <=> query_embedding
  LIMIT match_count;
$$;
