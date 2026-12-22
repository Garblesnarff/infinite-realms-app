/* eslint-disable @typescript-eslint/no-explicit-any */
// #2046: tool-call markup (`<invoke dm_reply>`, `<parameter …>`) is never rendered as
// raw story text, whatever shape reaches the client.
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { applyAssetPostProcessing, getCachedAssets } from '../asset-processor';
import { processDMResponse } from '../dm-response-processor';

import { normalizeAssetTagsInContent } from '@/utils/normalize-asset-tags';

// Mock dependencies
vi.mock('../asset-processor', () => ({
  applyAssetPostProcessing: vi.fn((params) => params),
  insertAssetTags: vi.fn((text) => text),
  getCachedAssets: vi.fn(() => []),
}));

vi.mock('../xml-parser', () => ({
  parseXMLTagsFromResponse: vi.fn(() => ({
    hadTags: false,
    narrative: '',
    memories: [],
    worldUpdates: { npcs: [], locations: [], quests: [] },
  })),
}));

vi.mock('../../memory-manager', () => ({
  MemoryManager: {
    saveMemories: vi.fn(),
    extractMemories: vi.fn(() => ({ memories: [] })),
  },
}));

vi.mock('../../voice-consistency-service', () => ({
  voiceConsistencyService: {
    processVoiceAssignments: vi.fn(),
  },
}));

vi.mock('../../world-builders', () => ({
  WorldBuilderService: {
    respondToPlayerAction: vi.fn(),
  },
  WorldBuilderRepository: {
    saveNPCFromXML: vi.fn(),
    saveLocationFromXML: vi.fn(),
    saveQuestFromXML: vi.fn(),
  },
}));

vi.mock('@/lib/logger', () => ({
  default: {
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('@/utils/memory/segmentation', () => ({
  sanitizeForMemoryExtraction: vi.fn((text) => text),
}));

vi.mock('@/utils/normalize-asset-tags', () => ({
  normalizeAssetTagsInContent: vi.fn((text) => text),
}));

const NARRATION = 'Salt wind drags across the marsh at Leeds Point. What do you do?';
const TAG = /<\/?(?:[a-z_]+:)?(?:invoke|parameter|function_calls)\b/i;

describe('processDMResponse never renders tool-call markup (#2046)', () => {
  const params = {
    rawResponse: '',
    context: {
      sessionId: 'session-123',
      campaignId: 'campaign-456',
      characterId: 'character-789',
      userId: 'user-012',
    },
    message: 'I look around',
    conversationHistory: [],
    isFirstMessage: false,
    combatDetection: { isCombat: false, confidence: 0 } as any,
    voiceContext: null,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (getCachedAssets as any).mockReturnValue([]);
    (applyAssetPostProcessing as any).mockImplementation(({ text }: any) => ({ text }));
    (normalizeAssetTagsInContent as any).mockImplementation((text: string) => text);
  });

  it('strips markup trailing the narration of a structured reply', async () => {
    const result = await processDMResponse({
      ...params,
      rawResponse: JSON.stringify({
        text: `${NARRATION}\n\n<invoke dm_reply>\n</invoke>`,
        narration_segments: [],
      }),
    });
    expect(result.text).toBe(NARRATION);
    expect(result.text).not.toMatch(TAG);
  });

  it('renders only the narration of a raw markup-wrapped reply', async () => {
    const result = await processDMResponse({
      ...params,
      rawResponse: `<invoke name="dm_reply">\n<parameter name="text">${NARRATION}</parameter>\n</invoke>`,
    });
    expect(result.text).toBe(NARRATION);
    expect(result.text).not.toMatch(TAG);
  });

  it('strips markup from narration segments too', async () => {
    const result = await processDMResponse({
      ...params,
      voiceContext: { voiceId: 'v1' } as any,
      rawResponse: JSON.stringify({
        text: NARRATION,
        narration_segments: [{ type: 'dm', text: `${NARRATION} <invoke dm_reply>` }],
      }),
    });
    for (const segment of result.narrationSegments ?? []) {
      expect(segment.text).not.toMatch(TAG);
    }
  });

  it('strips markup from option labels', async () => {
    const result = await processDMResponse({
      ...params,
      rawResponse: JSON.stringify({
        text: NARRATION,
        options: ['Knock on the door. </invoke>', 'Wait.'],
        narration_segments: [],
      }),
    });
    expect(result.options).toEqual(['Knock on the door.', 'Wait.']);
  });

  it('leaves a clean reply unchanged', async () => {
    const result = await processDMResponse({
      ...params,
      rawResponse: JSON.stringify({ text: NARRATION, narration_segments: [] }),
    });
    expect(result.text).toBe(NARRATION);
  });
});

describe('processDMResponse gives the art tagger what the DM said before (#2135)', () => {
  it('passes the earlier DM messages only, for the introduction rule', async () => {
    vi.mocked(getCachedAssets).mockReturnValue([]);

    await processDMResponse({
      rawResponse: NARRATION,
      context: { sessionId: 'session-123' },
      message: 'I wait',
      conversationHistory: [
        { id: '1', role: 'user', content: 'I call for Rye.', timestamp: new Date() },
        { id: '2', role: 'assistant', content: 'Ines Calado waits.', timestamp: new Date() },
      ],
      voiceContext: null,
      isFirstMessage: false,
    });

    expect(applyAssetPostProcessing).toHaveBeenLastCalledWith(
      { text: NARRATION },
      'Ines Calado waits.',
    );
  });
});
