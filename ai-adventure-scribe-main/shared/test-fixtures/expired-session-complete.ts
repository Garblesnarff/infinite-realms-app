/**
 * #2015: the body `POST /v1/sessions/:id/complete` receives when the game route expires a stale
 * active session (`cleanupSession` in `src/hooks/game-session/use-session-management.ts`, through
 * `userDataApi.completeSession`). It is the End session body: no summary. A stored summary marks
 * an engine finish (`isFinishedOneShotSession`), so the expiry must never send one.
 *
 * The client test asserts the expiry sends exactly this; the real-DB suite posts it through the
 * real route and asserts the one-shot stays resumable.
 */
export const EXPIRED_SESSION_COMPLETE_WIRE_BODY: Record<string, unknown> = {};
