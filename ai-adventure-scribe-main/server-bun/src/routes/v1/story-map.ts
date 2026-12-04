import { Elysia, t } from 'elysia';

import { NotFoundError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/auth.js';
import { loadStoryMapPayload } from '../../services/story-map/story-map-service.js';

/**
 * GET /v1/story-map/:campaignId (#1753): the region map for one of the caller's campaigns —
 * known and visited places, usable routes between them, and the current place. Another
 * user's campaign (or no such campaign) is a 404, never the map. A player-made campaign
 * returns `available: false` with empty lists. `?character=` picks the playthrough (#1906);
 * without it, the hero of the campaign's newest session.
 */
export const storyMapRoutes = new Elysia({ prefix: '/v1/story-map' }).use(requireAuth).get(
  '/:campaignId',
  async ({ params, query, user }) => {
    const payload = await loadStoryMapPayload(params.campaignId, user!.userId, query.character);
    if (!payload) throw new NotFoundError('Campaign', params.campaignId);
    return payload;
  },
  {
    params: t.Object({ campaignId: t.String({ format: 'uuid' }) }),
    query: t.Object({ character: t.Optional(t.String({ format: 'uuid' })) }),
  },
);
