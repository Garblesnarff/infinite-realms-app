/**
 * #2080: what a premade start reads about a hero who died, as the real routes send it.
 *
 * - `fallenHeroListRow`: one row of `GET /v1/sessions?campaign_id=…` (SessionService.listSessions
 *   through mapSessionListApiRow) for the hero's latest session. A death in combat completes the
 *   session with no summary (combat-ending.ts, #2517); a death outside combat leaves it `active`,
 *   and End session or the 7-day expiry can complete it later. So both statuses occur. The row
 *   carries no vitals.
 * - `heroSessionContext`: `GET /v1/sessions/:id/context` for that session, the payload
 *   `userDataApi.fetchSessionFallenState` reads. `vitalState` is `character_stats.vital_state`.
 *
 * The client test runs the real buildSavedPlaythroughs + startablePlaythroughs + userDataApi over
 * these bodies; the real-DB suite asserts the real routes answer with them (toMatchObject).
 */
export interface FallenHeroIds {
  sessionId: string;
  characterId: string;
  campaignId: string;
  starterCampaignId: string;
  templateId: string;
}

export type HeroSessionStatus = 'active' | 'completed';

/** The five `character_stats.vital_state` values (server-bun `vital-state.ts`). Only `dead` is a fallen hero. */
export type HeroVitalState = 'standing' | 'dying' | 'stabilized' | 'unconscious' | 'dead';

export function fallenHeroListRow(
  ids: FallenHeroIds,
  status: HeroSessionStatus,
): Record<string, unknown> {
  return {
    id: ids.sessionId,
    campaign_id: ids.campaignId,
    character_id: ids.characterId,
    status,
    session_number: 1,
    starter_campaign_id: ids.starterCampaignId,
    character: { id: ids.characterId, starter_template_id: ids.templateId },
  };
}

export function heroSessionContext(
  ids: FallenHeroIds,
  status: HeroSessionStatus,
  vitalState: HeroVitalState,
): Record<string, unknown> {
  return {
    status,
    campaign_id: ids.campaignId,
    character_id: ids.characterId,
    starter_campaign_id: ids.starterCampaignId,
    character: {
      id: ids.characterId,
      character_stats: [{ vital_state: vitalState }],
    },
  };
}
