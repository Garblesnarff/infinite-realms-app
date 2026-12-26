import { Elysia, t } from 'elysia';

import { AppError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/auth.js';
import { planRateLimit } from '../../middleware/rate-limit.js';
import {
  JOURNAL_FACT_TYPES,
  MAX_JOURNAL_FACTS,
  toJournalFacts,
} from '../../services/journal-facts.js';
import { loadJournalNames } from '../../services/journal-people.js';
import { MemoryService } from '../../services/memory-service.js';
import { loadVisitedPlaces } from '../../services/story-map/story-map-service.js';

import type { Memory } from '../../../../db/schema/index';

type MemoryRouteRow = Omit<Memory, 'embedding'> & {
  // List/detail queries deliberately omit this heavy column. Insert results may
  // still contain it, so the mapper accepts both query shapes.
  embedding?: Memory['embedding'];
};

const ALLOWED_MEMORY_TYPES = [
  'general',
  'npc',
  'location',
  'quest',
  'item',
  'event',
  'story_beat',
  'character_moment',
  'world_detail',
  'dialogue_gem',
  'atmosphere',
  'plot_point',
  'foreshadowing',
] as const;

const isAllowedMemoryType = (value: string) =>
  ALLOWED_MEMORY_TYPES.includes(value as (typeof ALLOWED_MEMORY_TYPES)[number]);

/** The game sends one memory for each request; a DM reply that lists memories sends a few. */
const MAX_MEMORIES_PER_REQUEST = 10;
/**
 * Above the longest text a memory is cut from: a player message (20,000 characters) or a whole
 * DM reply (8,192 tokens, about 33,000 characters).
 */
const MAX_MEMORY_CHARS = 40_000;

// No `embedding` field: the server owns embeddings now (#1822). A client-supplied vector was
// how the browser was expected to fill this column, and in nine months of production it never
// once did. Accepting one again would also let a caller write a vector of any width or model
// into a column whose whole value is that every row in it is comparable.
const memorySchema = t.Object({
  id: t.Optional(t.String()),
  campaign_id: t.Optional(t.String()),
  session_id: t.Optional(t.String()),
  type: t.Optional(t.String({ maxLength: 64 })),
  memory_type: t.Optional(t.String({ maxLength: 64 })),
  subcategory: t.Optional(t.String({ maxLength: 64 })),
  content: t.String({ minLength: 1, maxLength: MAX_MEMORY_CHARS }),
  importance: t.Optional(t.Number({ minimum: 1, maximum: 10 })),
  narrative_weight: t.Optional(t.Number({ minimum: 1, maximum: 10 })),
  context: t.Optional(t.Unknown()),
  metadata: t.Optional(t.Unknown()),
  emotional_tone: t.Optional(t.Nullable(t.String())),
  story_arc: t.Optional(t.Nullable(t.String())),
  prose_quality: t.Optional(t.Boolean()),
  chapter_marker: t.Optional(t.Boolean()),
});

const mapMemory = (memory: MemoryRouteRow) => ({
  id: memory.id,
  campaign_id: memory.campaignId,
  session_id: memory.sessionId,
  type: memory.type,
  memory_type: memory.memoryType,
  subcategory: memory.subcategory,
  content: memory.content,
  importance: memory.importance,
  narrative_weight: memory.narrativeWeight,
  context: memory.context,
  metadata: memory.metadata,
  embedding: memory.embedding,
  emotional_tone: memory.emotionalTone,
  story_arc: memory.storyArc,
  prose_quality: memory.proseQuality,
  chapter_marker: memory.chapterMarker,
  created_at: memory.createdAt,
  updated_at: memory.updatedAt,
});

export const memoryRoutes = new Elysia({ prefix: '/v1/memories' })
  .use(requireAuth)
  .get(
    '/',
    async ({ query, user }) => {
      const recentSince = query.recent_minutes
        ? new Date(Date.now() - query.recent_minutes * 60_000)
        : undefined;
      const memories = await MemoryService.list(query.session_id, user!.userId, {
        limit: query.limit,
        category: query.category,
        recentSince,
        minNarrativeWeight: query.min_narrative_weight,
        top: query.top,
      });
      return memories.map(mapMemory);
    },
    {
      query: t.Object({
        session_id: t.String(),
        limit: t.Optional(t.Number({ minimum: 1, maximum: 200 })),
        category: t.Optional(t.String()),
        recent_minutes: t.Optional(t.Number({ minimum: 1, maximum: 10_080 })),
        min_narrative_weight: t.Optional(t.Number({ minimum: 1, maximum: 10 })),
        top: t.Optional(t.Boolean()),
      }),
    },
  )
  .get('/:id', async ({ params, user }) =>
    mapMemory(await MemoryService.getById(params.id, user!.userId)),
  )
  .patch(
    '/:id',
    async ({ params, body, user }) => {
      await MemoryService.updateContent(params.id, user!.userId, body.content);
      return { ok: true };
    },
    { body: t.Object({ content: t.String({ minLength: 1, maxLength: MAX_MEMORY_CHARS }) }) },
  )
  .patch(
    '/:id/scores',
    async ({ params, body, user }) => {
      await MemoryService.updateScores(params.id, user!.userId, {
        importance: body.importance,
        narrativeWeight: body.narrative_weight,
      });
      return { ok: true };
    },
    {
      body: t.Object({
        importance: t.Optional(t.Number({ minimum: 1, maximum: 10 })),
        narrative_weight: t.Optional(t.Number({ minimum: 1, maximum: 10 })),
      }),
    },
  )
  .get(
    '/journal',
    async ({ query, user }) => {
      // The newest journal-type rows of this playthrough. The type filter is in the query, so
      // newer rows of other types cannot push older facts out. The extra rows leave room for the
      // opening-scene rows that toJournalFacts drops.
      const rows = await MemoryService.list(query.session_id, user!.userId, {
        limit: MAX_JOURNAL_FACTS + 20,
        types: JOURNAL_FACT_TYPES,
      });
      // After the memory read, which answers 404 for a session that is not the caller's.
      const places = await loadVisitedPlaces(query.session_id, user!.userId);
      const { entries, people } = await loadJournalNames(query.session_id, user!.userId, rows);
      return { facts: toJournalFacts(rows, entries), places, people };
    },
    { query: t.Object({ session_id: t.String() }) },
  )
  .post(
    '/recall',
    async ({ body, user, set }) => {
      try {
        const rows = await MemoryService.recall(
          body.session_id,
          user!.userId,
          body.query,
          body.limit ?? 10,
          user!.plan,
        );
        return rows.map((row) => mapMemory(row as MemoryRouteRow));
      } catch (error) {
        if (error instanceof AppError) {
          set.status = error.statusCode;
          return error.toJSON();
        }
        throw error;
      }
    },
    {
      body: t.Object({
        session_id: t.String(),
        query: t.String({ maxLength: 8_000 }),
        limit: t.Optional(t.Number({ minimum: 1, maximum: 50 })),
      }),
    },
  )
  .post(
    '/match',
    async ({ body, user }) =>
      MemoryService.match(
        body.session_id,
        user!.userId,
        body.embedding,
        body.limit,
        body.threshold,
      ),
    {
      body: t.Object({
        session_id: t.String(),
        embedding: t.String({ minLength: 2, maxLength: 50_000 }),
        limit: t.Number({ minimum: 1, maximum: 100 }),
        threshold: t.Number({ minimum: 0, maximum: 1 }),
      }),
    },
  )
  // Registered last: a limiter in the middle of the chain would also hold back the reads above.
  .use(planRateLimit('memories'))
  .post(
    '/',
    async ({ body, user, set }) => {
      const payload = Array.isArray(body) ? body : [body];
      const invalidType = payload
        .map((memory) => memory.type)
        .find((value) => value !== undefined && !isAllowedMemoryType(value));

      if (invalidType) {
        set.status = 422;
        return {
          error: 'Invalid memory type',
          reason: `type must be one of ${ALLOWED_MEMORY_TYPES.join(', ')}; received "${invalidType}"`,
        };
      }

      // Rows come back with a null embedding: MemoryService.insert() fires the embedding
      // write after the INSERT commits rather than making this response wait on it.
      const inserted = await MemoryService.insert(
        payload.map((memory) => ({
          id: memory.id,
          campaignId: memory.campaign_id,
          sessionId: memory.session_id,
          type: memory.type,
          memoryType: memory.memory_type,
          subcategory: memory.subcategory,
          content: memory.content,
          importance: memory.importance,
          narrativeWeight: memory.narrative_weight,
          context: memory.context,
          metadata: memory.metadata,
          emotionalTone: memory.emotional_tone,
          storyArc: memory.story_arc,
          proseQuality: memory.prose_quality,
          chapterMarker: memory.chapter_marker,
        })),
        user!.userId,
        { countEmbeddings: { plan: user!.plan } },
      );
      return inserted.map(mapMemory);
    },
    {
      body: t.Union([
        memorySchema,
        t.Array(memorySchema, { minItems: 1, maxItems: MAX_MEMORIES_PER_REQUEST }),
      ]),
    },
  );
