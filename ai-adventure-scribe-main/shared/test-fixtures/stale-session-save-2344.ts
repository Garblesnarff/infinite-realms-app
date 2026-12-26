/**
 * #2344: the body that the game page sent on `PATCH /v1/sessions/:id` after each turn until this
 * issue: its whole old copy of the session, less the ids, the row times and (#1191) status and
 * end_time. Tabs that were open before the fix still send it.
 */
export function oldTabTurnSave(session: Record<string, unknown>): Record<string, unknown> {
  const {
    id: _id,
    campaign_id: _campaign,
    character_id: _character,
    created_at: _created,
    updated_at: _updated,
    status: _status,
    end_time: _end,
    ...copy
  } = session;
  return { ...copy, turn_count: Number(session.turn_count ?? 0) + 1 };
}

/** The body of the same save now: the summary stays out, because only the server writes it. */
export function turnSave(session: Record<string, unknown>): Record<string, unknown> {
  const { summary: _summary, ...body } = oldTabTurnSave(session);
  return body;
}
