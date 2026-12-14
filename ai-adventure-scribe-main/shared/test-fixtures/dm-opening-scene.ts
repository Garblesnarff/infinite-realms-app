/**
 * #2018: the body the client POSTs to `/v1/llm/generate` for a session's opening scene.
 *
 * Shared on purpose (AGENTS.md §4). The opening carries no `dmReply`, so before #2018 the server
 * never showed the DM the story map on it and never applied its `place`: a new game had no start
 * place on turn 1. The client test asserts `AIService.generateOpeningMessage` posts exactly this
 * body; the server real-db test posts the same body through the real route and reads the map.
 * `prompt` and `metrics` are assembled from session state, so callers pass the values they have.
 */
export function buildOpeningSceneGenerateBody(
  sessionId: string,
  assembled: { prompt: string; metrics: Record<string, number> },
): Record<string, unknown> {
  return {
    prompt: assembled.prompt,
    player_input: '',
    maxTokens: 8192,
    temperature: 0.9,
    provider: 'openrouter',
    requestType: 'user',
    metrics: assembled.metrics,
    sessionId,
    openingScene: true,
  };
}
