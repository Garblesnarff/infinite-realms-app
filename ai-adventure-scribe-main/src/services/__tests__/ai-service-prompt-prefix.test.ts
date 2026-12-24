/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * #352: how much of one DM turn's provider request is byte-identical to the next one.
 *
 * Plays turns 1-12 of the prompt-diet fixture session (synthetic, not a live recording) through
 * the real `AIService.chatWithDM` and the real OpenRouter request builder
 * (`LLMProviderService.generate`), with only I/O stubbed. No model is called.
 *
 * The text compared is tools, then system, then user message: the order the provider caches in.
 * It leaves out JSON framing, so byte counts are close but not exact. The common prefix is an
 * upper bound: only the part up to the `cache_control` marker (tools + system) is written to the
 * cache today. The route also appends directives (tracker, story map and others) after
 * `<player_input>`; they are not built here, and nothing after the first difference can hit.
 *
 * Print the tables with:
 *   PROMPT_PREFIX_TABLE=1 bun x vitest run src/services/__tests__/ai-service-prompt-prefix.test.ts
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { dmResponseSchema } from '../../../server-bun/src/services/dm/dm-response-schema';
import { LLMProviderService } from '../../../server-bun/src/services/llm-provider-service';
import {
  FIXTURE_CAMPAIGN_ID,
  FIXTURE_CHARACTER,
  FIXTURE_CURRENT_SCENE,
  FIXTURE_LOADOUT,
  FIXTURE_MEMORIES,
  FIXTURE_OPENING_DM,
  FIXTURE_OVERVIEW,
  FIXTURE_RULES,
  FIXTURE_TURNS,
  fixtureAssetsSection,
  fixtureEntities,
  fixtureSceneState,
} from '../ai/__tests__/fixtures/prompt-diet-session';
import { processDMResponse } from '../ai/dm-response-processor';
import { enforceNarrationContract } from '../ai/narration-contract-check';
import { sceneLoreCache } from '../ai/prompt-assembly';
import { AIService } from '../ai-service';
import { MemoryManager } from '../memory-manager';
import { fetchSceneState } from '../narrative/scene-state-client';
import { SessionStateService } from '../session-state-service';

import type { ChatMessage } from '../ai/shared/types';

import { getLoreKeeperService } from '@/agents/services/lore-keeper/LoreKeeperService';
import { llmApiClient } from '@/infrastructure/api';
import { fetchCampaignAssetsForPrompt } from '@/services/ai/asset-processor';

vi.mock('@/infrastructure/api', () => ({ llmApiClient: { generateText: vi.fn() } }));
vi.mock('../memory-manager', () => ({
  MemoryManager: { getRelevantMemories: vi.fn(), saveMemories: vi.fn(), extractMemories: vi.fn() },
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
vi.mock('../ai/narration-contract-check', () => ({ enforceNarrationContract: vi.fn() }));
vi.mock('../narrative/scene-state-client', () => ({ fetchSceneState: vi.fn() }));
vi.mock('../session-state-service', () => ({
  SessionStateService: { getLatestRollOutcome: vi.fn() },
}));
vi.mock('@/agents/services/lore-keeper/LoreKeeperService', () => ({
  getLoreKeeperService: vi.fn(),
}));
vi.mock('@/services/ai/asset-processor', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchCampaignAssetsForPrompt: vi.fn(),
}));
vi.mock('@/services/user-data-api', () => ({
  userDataApi: { getCharacterLoadout: vi.fn(), reportClientFailure: vi.fn() },
}));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// The stubbed provider always refuses, so the real breaker would open and skip later requests.
vi.mock('../../../server-bun/src/utils/circuit-breaker', () => ({
  getCircuitBreaker: () => ({ allowOrThrow: vi.fn(), onSuccess: vi.fn(), onFailure: vi.fn() }),
  CircuitOpenError: class extends Error {},
}));

const TURN_COUNT = 12;
const MODEL = 'anthropic/claude-haiku-5.5';

interface WireTurn {
  /** Tool definitions then system text: everything up to the one `cache_control` marker. */
  marked: string;
  /** `marked` plus the user message, in the order the provider reads them. */
  full: string;
  metrics: Record<string, number>;
  /** The request's messages, as built. */
  messages: any[];
}

const message = (id: string, speakerType: 'player' | 'dm', content: string): ChatMessage => ({
  id,
  role: speakerType === 'player' ? 'user' : 'assistant',
  content,
  timestamp: new Date('2026-10-01T19:00:00Z'),
  speakerType,
});

/** The body `LLMProviderService` would POST to OpenRouter for this client call. */
async function wireBody(call: {
  systemPrompt?: string;
  prompt: string;
  promptCachePrefixChars?: number;
}): Promise<any> {
  const fetchStub = vi.fn().mockImplementation(async () => new Response('{}', { status: 400 }));
  vi.stubGlobal('fetch', fetchStub);
  const result = await LLMProviderService.generate({
    prompt: call.prompt,
    systemPrompt: call.systemPrompt,
    cachePrefixChars: call.promptCachePrefixChars,
    maxTokens: 8192,
    temperature: 0.9,
    responseSchema: dmResponseSchema,
    provider: 'openrouter',
  });
  expect(fetchStub, JSON.stringify(result)).toHaveBeenCalled();
  const body = JSON.parse(fetchStub.mock.calls[0][1].body);
  expect(body.model).toBe(MODEL);
  expect(body.tools).toHaveLength(1);
  return body;
}

function toWireTurn(body: any, metrics: Record<string, number>): WireTurn {
  const text = (m: any): string =>
    typeof m.content === 'string' ? m.content : m.content.map((b: any) => b.text).join('');
  const system = body.messages
    .filter((m: any) => m.role === 'system')
    .map(text)
    .join('');
  const user = body.messages
    .filter((m: any) => m.role !== 'system')
    .map(text)
    .join('\n');
  expect(system.length).toBeGreaterThan(0);
  const marked = `${JSON.stringify(body.tools)}\n${system}`;
  return { marked, full: `${marked}\n${user}`, metrics, messages: body.messages };
}

let playCounter = 0;

async function play(combat: boolean): Promise<WireTurn[]> {
  playCounter += 1;
  const sessionId = `prefix-session-${playCounter}`;
  sceneLoreCache.clear();
  const history: ChatMessage[] = [];
  const turns: WireTurn[] = [];

  for (let k = 0; k <= TURN_COUNT; k += 1) {
    const turn = k > 0 ? FIXTURE_TURNS[k - 1] : null;
    vi.mocked(fetchSceneState).mockResolvedValue(fixtureSceneState(k));
    await AIService.chatWithDM({
      message: turn?.player ?? '',
      context: {
        sessionId,
        campaignId: FIXTURE_CAMPAIGN_ID,
        characterId: FIXTURE_CHARACTER.id,
        starterCampaignId: 'fixture-starter',
        isStarterPlaythrough: true,
        campaignDetails: { name: FIXTURE_OVERVIEW.title, description: FIXTURE_OVERVIEW.premise },
        characterDetails: FIXTURE_CHARACTER,
        currentSceneDescription: k > 0 ? FIXTURE_CURRENT_SCENE : undefined,
        // The combat run sets the two keys `use-ai-response` adds to gameState in a fight.
        gameState: combat
          ? {
              isInCombat: true,
              round: k,
              tacticalContext: `<engine_resolved_outcomes>\nRound ${k}: the Wick-Eater misses.\n</engine_resolved_outcomes>`,
              tacticalDeliveryToken: `00000000-0000-4000-8000-${String(k).padStart(12, '0')}`,
            }
          : { isInCombat: false },
      } as any,
      conversationHistory: [...history],
    });
    expect(llmApiClient.generateText).toHaveBeenCalledTimes(k + 1);
    const call = vi.mocked(llmApiClient.generateText).mock.calls[k][0] as any;
    // The opening turn has no system message and is not part of any pair.
    if (k > 0) turns.push(toWireTurn(await wireBody(call), call.metrics));

    if (turn) {
      history.push(message(`p-${k}`, 'player', turn.player));
      history.push(message(`dm-${k}`, 'dm', turn.dm));
    } else {
      history.push(message('dm-0', 'dm', FIXTURE_OPENING_DM));
    }
  }
  return turns;
}

const encoder = new TextEncoder();

function commonBytes(a: string, b: string): number {
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  let i = 0;
  while (i < left.length && i < right.length && left[i] === right[i]) i += 1;
  return i;
}

/** The last prompt tag opened before the first byte that differs. */
function breaksIn(previous: string, next: string): string {
  let i = 0;
  while (i < next.length && previous[i] === next[i]) i += 1;
  return (
    next
      .slice(0, i)
      .match(/<[a-z_]+(?=[ >])/g)
      ?.at(-1)
      ?.slice(1) ?? 'none'
  );
}

/** The user-message blocks, in the order `assembleUserPrompt` and the route send them. */
const USER_BLOCKS = [
  'starter_campaign_lore',
  'game_context',
  'current_scene',
  'input_matched_lore',
  'story_memories',
  'tactical_context',
  'conversation_history',
  'immutable_game_state',
  'turn_flags',
  'scene_state',
  'player_input',
];

/** The last `<tag>...</tag>` pair: the rules and headers also mention some tags inline. */
function block(text: string, tag: string): string {
  const end = text.lastIndexOf(`</${tag}>`);
  return end < 0 ? '' : text.slice(text.lastIndexOf(`<${tag}>`, end), end + tag.length + 3);
}

/** Size on turn 6 and, over the 11 pairs, how often the block is byte-identical. */
function blockTable(turns: WireTurn[]): string[] {
  const parts: Array<[string, (turn: WireTurn) => string]> = [
    ['tools', (t) => t.marked.slice(0, t.marked.indexOf('\n'))],
    ['system', (t) => t.marked.slice(t.marked.indexOf('\n') + 1)],
    ...USER_BLOCKS.map((tag): [string, (turn: WireTurn) => string] => [
      tag,
      (t) => block(t.full.slice(t.marked.length), tag),
    ]),
    [
      'lore: setting head',
      (t) => block(t.full, 'starter_campaign_lore').split('<canonical_entities>')[0],
    ],
    ['lore: entity cards + roster', (t) => block(t.full, 'canonical_entities')],
    [
      'lore: rules tail + assets',
      (t) => block(t.full, 'starter_campaign_lore').split('</canonical_entities>')[1] ?? '',
    ],
  ];
  return [
    '| block | bytes on turn 6 | unchanged pairs of 11 |',
    '| --- | ---: | ---: |',
    ...parts.map(([name, read]) => {
      // A block that no turn carries is "absent", not "unchanged".
      if (turns.every((t) => read(t) === '')) return `| ${name} | absent | - |`;
      const same = turns.slice(1).filter((t, i) => read(t) === read(turns[i])).length;
      return `| ${name} | ${encoder.encode(read(turns[5])).length} | ${same} |`;
    }),
  ];
}

function table(label: string, turns: WireTurn[]): string {
  const rows = turns.slice(1).map((next, i) => {
    const previous = turns[i];
    const total = encoder.encode(next.full).length;
    const prefix = commonBytes(previous.full, next.full);
    const marked = encoder.encode(next.marked).length;
    const share = (n: number): string => `${((100 * n) / total).toFixed(1)}%`;
    return `| ${i + 1}->${i + 2} | ${total} | ${prefix} | ${share(prefix)} | ${marked} | ${share(marked)} | ${breaksIn(previous.full, next.full)} |`;
  });
  return [
    `### ${label}`,
    '| turns | total bytes | common prefix (upper bound) | share | tools+system (cached today) | share | last tag before first difference |',
    '| --- | ---: | ---: | ---: | ---: | ---: | --- |',
    ...rows,
    ...blockTable(turns),
    `turn 6 section tokens (chars/4): ${JSON.stringify(turns[5].metrics)}`,
    `turn 6 copies of tactical outcome text: ${turns[5].full.split('the Wick-Eater misses').length - 1}; delivery token value in prompt: ${turns[5].full.includes('00000000-0000-4000-8000-000000000006')}`,
  ].join('\n');
}

describe('DM request byte prefix between consecutive turns (#352)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubEnv('OPENROUTER_API_KEY', 'test-key-not-real');
    vi.stubEnv('LLM_SCENE_CACHE_ENABLED', 'true');
    // Production picks the model from this env var; the client sends none.
    vi.stubEnv('OPENROUTER_TEXT_MODEL', MODEL);
    vi.stubEnv('LLM_FIXTURE_DIR', '');
    vi.stubEnv('LLM_RECORD_DIR', '');
    vi.mocked(getLoreKeeperService).mockReturnValue({
      getCampaignOverview: vi.fn().mockResolvedValue(FIXTURE_OVERVIEW),
      getRules: vi.fn().mockResolvedValue(FIXTURE_RULES),
      getEntities: vi.fn().mockResolvedValue(fixtureEntities()),
    } as any);
    vi.mocked(fetchCampaignAssetsForPrompt).mockResolvedValue(fixtureAssetsSection());
    vi.mocked(MemoryManager.getRelevantMemories).mockResolvedValue(FIXTURE_MEMORIES as any);
    vi.mocked(SessionStateService.getLatestRollOutcome).mockResolvedValue(null);
    vi.mocked(llmApiClient.generateText).mockResolvedValue('AI RAW Response');
    vi.mocked(processDMResponse).mockResolvedValue({ text: 'Processed Text' } as any);
    vi.mocked(enforceNarrationContract).mockImplementation(async (raw: string) => raw);
    const { userDataApi } = await import('@/services/user-data-api');
    vi.mocked(userDataApi.getCharacterLoadout).mockResolvedValue(FIXTURE_LOADOUT as any);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each([
    ['out of combat', false],
    ['in combat', true],
  ])(
    'keeps tools + system byte-identical across 12 turns, %s',
    async (label, combat) => {
      const turns = await play(combat);
      if (process.env.PROMPT_PREFIX_TABLE) process.stdout.write(`${table(label, turns)}\n`);
      expect(turns).toHaveLength(TURN_COUNT);
      expect(new Set(turns.map((turn) => turn.marked)).size).toBe(1);

      // The order around the cache markers: one on the system block, then one user message
      // whose first block (the scene lore) carries the second, with its blocks in this order.
      const { messages, full } = turns[5];
      expect(messages.map((m) => m.role)).toEqual(['system', 'user']);
      expect(messages[0].content).toHaveLength(1);
      expect(messages[0].content[0].cache_control).toEqual({ type: 'ephemeral' });
      expect(messages[1].content).toHaveLength(2);
      const [sceneBlock, restBlock] = messages[1].content;
      expect(sceneBlock.cache_control).toEqual({ type: 'ephemeral' });
      expect(restBlock.cache_control).toBeUndefined();
      // The first block is the scene lore alone: nothing that changes each turn.
      expect(sceneBlock.text).toContain('<starter_campaign_lore>');
      for (const tag of ['game_context', 'conversation_history', 'immutable_game_state']) {
        expect(sceneBlock.text).not.toContain(`<${tag}>\n`);
        expect(restBlock.text).toContain(`<${tag}>`);
      }
      expect(sceneBlock.text).not.toContain('<player_input>');
      const system = messages[0].content[0].text as string;
      const user = `${sceneBlock.text}${restBlock.text}`;
      const sent = USER_BLOCKS.filter((tag) => block(user, tag) !== '');
      const positions = sent.map((tag) => user.lastIndexOf(block(user, tag)));
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
      expect(sent).toContain('starter_campaign_lore');
      expect(sent).toEqual(
        combat
          ? expect.arrayContaining(['tactical_context', 'immutable_game_state'])
          : expect.arrayContaining(['immutable_game_state']),
      );
      // The tactical text is sent once, and the delivery token not at all (#352).
      expect(full.split('the Wick-Eater misses')).toHaveLength(combat ? 2 : 1);
      expect(full).not.toContain('00000000-0000-4000-8000-');

      // #352: the authored setting ends the system block, ahead of the marker, and is sent once.
      const setting = block(system, 'starter_campaign_lore');
      for (const tag of [
        'canonical_setting',
        'darkness_rule',
        'creative_direction',
        'world_rules',
      ]) {
        expect(block(setting, tag)).not.toBe('');
        expect(user).not.toContain(`<${tag}>`);
      }
      expect(system.indexOf('</security_rules>')).toBeLessThan(system.indexOf(setting));
      // Nothing the player wrote may enter the system block.
      expect(system).not.toContain(FIXTURE_CHARACTER.name);
      expect(block(user, 'player_identity')).toContain(FIXTURE_CHARACTER.name);
    },
    60_000,
  );
});
