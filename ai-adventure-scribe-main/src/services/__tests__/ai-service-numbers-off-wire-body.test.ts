/* eslint-disable @typescript-eslint/no-explicit-any */
// #157, AGENTS.md §4: with target numbers off the fight-narration body changes (shorter strings,
// fields removed). The real resolution step and the real AIService build it, only the engine
// calls and fetch are stubbed, and it must equal the shared fixture. The server half posts the
// fixture body through the real route (llm-generate-resolution-narration.test.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildNumbersOffGenerateBody,
  NUMBERS_OFF_ACTION,
  NUMBERS_OFF_ENGINE_RESULT,
  NUMBERS_OFF_HISTORY,
  NUMBERS_OFF_PARTICIPANTS,
  NUMBERS_OFF_PAYLOAD,
  NUMBERS_OFF_SESSION_ID,
  NUMBERS_OFF_TRANSCRIPT,
} from '../../../shared/test-fixtures/numbers-off-narration-157';
import { ContextBuilder } from '../ai/context-builder';
import { processDMResponse } from '../ai/dm-response-processor';
import { enforceNarrationContract } from '../ai/narration-contract-check';
import { setSessionShowTargetNumbers } from '../combat/session-target-numbers-store';
import { MemoryManager } from '../memory-manager';
import { fetchSceneState } from '../narrative/scene-state-client';
import { SessionStateService } from '../session-state-service';

import { conversationHistoryFrom } from '@/hooks/ai/conversation-history';
import { setActiveClientFailureSessionId } from '@/services/client-failure-reporting';

const executeStructuredCombatActionWithBoundary = vi.fn();
const executeAuthoritativeCombatIntent = vi.fn();

vi.mock('@/services/combat/combat-repair', () => ({
  repairRefusedCombatAction: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/services/combat/combat-action-executor', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  executeStructuredCombatActionWithBoundary: (...args: any[]) =>
    executeStructuredCombatActionWithBoundary(...args),
  executeAuthoritativeCombatIntent: (...args: any[]) => executeAuthoritativeCombatIntent(...args),
}));
vi.mock('@/services/combat/player-attack-roll', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  askPlayerForAttackDie: vi.fn().mockResolvedValue({ d20: 15, autoRolled: false }),
}));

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

const { resolveDeclaredCombatActions } = await import('@/hooks/ai/combat-resolution-step');

describe('fight narration wire body with target numbers off (#157, §4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as any).fetch = fetchMock;
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({ text: 'The blade lands.' }),
      text: async () => '{"text":"The blade lands."}',
    });
    vi.mocked(MemoryManager.getRelevantMemories).mockResolvedValue([]);
    vi.mocked(fetchSceneState).mockResolvedValue(null);
    vi.mocked(SessionStateService.getLatestRollOutcome).mockResolvedValue(null);
    vi.mocked(ContextBuilder.build).mockResolvedValue('BASE_PROMPT');
    vi.mocked(processDMResponse).mockResolvedValue({ text: 'The blade lands.' } as any);
    vi.mocked(enforceNarrationContract).mockImplementation(async (raw: string) => raw);
    executeStructuredCombatActionWithBoundary.mockResolvedValue({
      outcomes: [],
      result: NUMBERS_OFF_ENGINE_RESULT,
      boundary: null,
    });
    executeAuthoritativeCombatIntent.mockResolvedValue({
      currentParticipant: NUMBERS_OFF_PARTICIPANTS[1],
    });
  });

  it('POSTs exactly the fixture body', async () => {
    setActiveClientFailureSessionId(NUMBERS_OFF_SESSION_ID);
    setSessionShowTargetNumbers(NUMBERS_OFF_SESSION_ID, false);

    await resolveDeclaredCombatActions({
      encounterId: 'enc-157',
      sessionId: NUMBERS_OFF_SESSION_ID,
      combatActions: [NUMBERS_OFF_ACTION] as any,
      declarationText: 'I swing at the mechanical server.',
      aiContext: { sessionId: NUMBERS_OFF_SESSION_ID, campaignId: 'campaign-1' },
      conversationHistory: conversationHistoryFrom(NUMBERS_OFF_TRANSCRIPT as any),
      participants: NUMBERS_OFF_PARTICIPANTS as any,
      playerInputOrigin: 'action_bar',
    });

    const generateCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes('/v1/llm/generate'),
    );
    expect(generateCalls).toHaveLength(1);
    const body = JSON.parse(generateCalls[0]![1].body as string);

    expect(body).toEqual(
      buildNumbersOffGenerateBody({
        prompt: body.prompt,
        systemPrompt: body.systemPrompt,
        metrics: body.metrics,
      }),
    );
    expect(body.prompt).toContain(NUMBERS_OFF_HISTORY);
    expect(body.prompt.endsWith(`<player_input>\n${NUMBERS_OFF_PAYLOAD}\n</player_input>`)).toBe(
      true,
    );
    expect(body.prompt).not.toMatch(/vs AC|vs DC|targetAC/);
  });
});
