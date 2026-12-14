/**
 * #2015: what a premade start reads about a hero who finished a one-shot, as the real routes
 * send it.
 *
 * - `finishedOneShotListRow`: one row of `GET /v1/sessions?campaign_id=…` (SessionService.listSessions
 *   through mapSessionListApiRow) for the finished session.
 * - `finishedOneShotContext`: `GET /v1/sessions/:id/context` for that session, the payload
 *   `userDataApi.fetchSessionCompletionState` reads.
 *
 * The client test runs the real buildSavedPlaythroughs + withoutFinishedOneShots + userDataApi over
 * these bodies; the real-DB suite asserts the real routes answer with them (toMatchObject).
 */
export const FINISHED_ONE_SHOT_SUMMARY = 'The last seed is planted, and the garden wakes.';

export interface FinishedOneShotIds {
  sessionId: string;
  characterId: string;
  campaignId: string;
  starterCampaignId: string;
  templateId: string;
}

export function finishedOneShotListRow(ids: FinishedOneShotIds): Record<string, unknown> {
  return {
    id: ids.sessionId,
    campaign_id: ids.campaignId,
    character_id: ids.characterId,
    status: 'completed',
    session_number: 1,
    starter_campaign_id: ids.starterCampaignId,
    summary: FINISHED_ONE_SHOT_SUMMARY,
    character: { id: ids.characterId, starter_template_id: ids.templateId },
  };
}

export function finishedOneShotContext(ids: FinishedOneShotIds): Record<string, unknown> {
  return {
    status: 'completed',
    summary: FINISHED_ONE_SHOT_SUMMARY,
    campaign_id: ids.campaignId,
    character_id: ids.characterId,
    starter_campaign_id: ids.starterCampaignId,
    campaign: { id: ids.campaignId, campaignLength: 'one-shot' },
  };
}
