/* eslint-disable @typescript-eslint/no-explicit-any */
// #2018, AGENTS.md §4: the body the client POSTs for a session's opening scene must equal the
// shared fixture's body. This file does NOT mock '@/infrastructure/api': ai-service runs the real
// llmApiClient and only the network edge (fetch) is stubbed, so the captured JSON is the literal
// wire body. The server half posts the same fixture body through the real route
// (server-bun story-map-e2e.real-db.test.ts).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { buildOpeningSceneGenerateBody } from '../../../shared/test-fixtures/dm-opening-scene';
import { ContextBuilder } from '../ai/context-builder';
import { processDMResponse } from '../ai/dm-response-processor';
import { enforceNarrationContract } from '../ai/narration-contract-check';
import { AIService } from '../ai-service';
import { MemoryManager } from '../memory-manager';
import { fetchSceneState } from '../narrative/scene-state-client';
import { SessionStateService } from '../session-state-service';

vi.mock('@/lib/auth-gate', () => ({
  waitForAuth: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../memory-manager', () => ({
  MemoryManager: {
    getRelevantMemories: vi.fn(),
    saveMemories: vi.fn(),
    extractMemories: vi.fn(),
  },
}));

vi.mock('../ai/context-builder', () => ({
  ContextBuilder: { build: vi.fn() },
}));

vi.mock('../ai/dm-response-processor', () => ({
  processDMResponse: vi.fn(),
  processDMResponseSideEffects: vi.fn(),
  runDeferredDMResponseWork: vi.fn(),
}));

vi.mock('../ai/campaign-generator', () => ({
  generateCampaignDescription: vi.fn(),
  generateCampaignName: vi.fn(),
}));

vi.mock('../ai/narration-contract-check', () => ({
  enforceNarrationContract: vi.fn(),
}));

vi.mock('../narrative/scene-state-client', () => ({
  fetchSceneState: vi.fn(),
}));

vi.mock('../session-state-service', () => ({
  SessionStateService: { getLatestRollOutcome: vi.fn() },
}));

vi.mock('@/agents/services/lore-keeper/LoreKeeperService', () => ({
  getLoreKeeperService: vi.fn(),
}));

vi.mock('@/services/ai/asset-processor', () => ({
  fetchCampaignAssetsForPrompt: vi.fn(),
}));

vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const fetchMock = vi.fn();

describe('AIService opening scene wire body (#2018, §4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock.mockReset();
    (globalThis as any).fetch = fetchMock;
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({ text: 'AI RAW Response' }),
      text: async () => '{"text":"AI RAW Response"}',
    });
    vi.mocked(MemoryManager.getRelevantMemories).mockResolvedValue([]);
    vi.mocked(fetchSceneState).mockResolvedValue(null);
    vi.mocked(SessionStateService.getLatestRollOutcome).mockResolvedValue(null);
    vi.mocked(ContextBuilder.build).mockResolvedValue('BASE_PROMPT');
    vi.mocked(processDMResponse).mockResolvedValue({ text: 'Processed Text' } as any);
    vi.mocked(enforceNarrationContract).mockImplementation(async (raw: string) => raw);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('POSTs exactly the fixture body, with openingScene, for the opening scene', async () => {
    await AIService.generateOpeningMessage({
      context: {
        sessionId: 'session-opening',
        campaignId: 'campaign-1',
        characterId: 'hero-1',
      } as any,
    });

    const generateCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes('/v1/llm/generate'),
    );
    expect(generateCalls).toHaveLength(1);
    const body = JSON.parse(generateCalls[0][1].body as string);
    expect(body).toEqual(
      buildOpeningSceneGenerateBody('session-opening', {
        prompt: body.prompt,
        metrics: body.metrics,
      }),
    );
    expect(body.openingScene).toBe(true);
    expect(body).not.toHaveProperty('dmReply');
  });

  it('an ordinary turn does not send openingScene', async () => {
    await AIService.chatWithDM({
      message: 'I look around.',
      context: {
        sessionId: 'session-turn',
        campaignId: 'campaign-1',
        characterId: 'hero-1',
      } as any,
      conversationHistory: [
        { id: 'm1', role: 'assistant', content: 'You stand at the inn.', timestamp: new Date() },
      ] as any,
    });

    const [call] = fetchMock.mock.calls.filter(([url]) => String(url).includes('/v1/llm/generate'));
    expect(JSON.parse(call[1].body as string)).not.toHaveProperty('openingScene');
  });
});
