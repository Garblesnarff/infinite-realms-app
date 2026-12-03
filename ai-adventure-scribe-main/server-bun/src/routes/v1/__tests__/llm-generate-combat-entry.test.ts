/* eslint-disable max-lines -- the route contract matrix keeps A1-A4 together. */
/**
 * #1779 §1 — the entry gate is wired into the turn pipeline, not merely written.
 *
 * The gate's own behaviour is covered in `services/combat/__tests__/combat-entry-gate.test.ts`.
 * What this file proves is that `POST /v1/llm/generate` — the single funnel every DM turn
 * passes through — runs detection against the accepted response and returns a pending handoff,
 * without creating an encounter before the player confirms it.
 */
import { beforeEach, describe, expect, it, mock } from 'bun:test';
import { Elysia } from 'elysia';

import {
  DECLARED_ATTACK_PLAYER_INPUT,
  declaredAttackCheckBody,
  declinedTurnBody,
  SHEET_CAST_PLAYER_INPUT,
  sheetCastRoster,
} from '../../../../../shared/test-fixtures/declared-attack-hold';
import { resetPendingCombatEntries } from '../../../services/combat/pending-combat-entry.js';

let generatedResult: Record<string, unknown> = { text: '{}', provider: 'openrouter', model: 'm' };
let generatedInputs: Record<string, unknown>[] = [];
const infoLogs: unknown[] = [];
const warningLogs: unknown[] = [];
const defaultIntentActors = [
  { name: 'Professor Emil Darkwater' },
  { name: 'The Ghoul', monsterId: 'srd:ghoul' },
  { name: 'Valerius' },
];
let intentActors: Array<{
  name: string;
  monsterId?: string;
  source?: 'ledger' | 'map' | 'campaign';
}> = defaultIntentActors;

mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({
    user: { userId: 'entry-user', email: 'entry@example.test', plan: 'free' },
    error: null,
  }),
}));
const testLogger = {
  debug: () => {},
  info: (entry: unknown) => {
    infoLogs.push(entry);
  },
  warn: (entry: unknown) => {
    warningLogs.push(entry);
  },
  error: () => {},
  child: () => testLogger,
};
mock.module('../../../lib/logger.js', () => ({
  logger: testLogger,
  combatLogger: testLogger,
  spellLogger: testLogger,
  progressionLogger: testLogger,
  errorLogSerializers: {},
  default: testLogger,
}));
mock.module('../../../middleware/admin.js', () => ({ isAdmin: () => false }));
mock.module('../../../middleware/rate-limit.js', () => ({
  planRateLimit: () => new Elysia({ name: 'test-plan-rate-limit' }),
}));
mock.module('../../../services/ai-usage-service.js', () => ({
  AIUsageService: {
    checkQuotaAndConsume: async () => ({
      allowed: true,
      remaining: 99,
      resetAt: new Date(Date.now() + 60_000),
    }),
    recordProviderUsage: async () => {},
  },
}));
mock.module('../../../services/llm-provider-service.js', () => ({
  LLMProviderService: {
    generate: async (input: Record<string, unknown>) => {
      generatedInputs.push(input);
      if (typeof input.onToken === 'function') input.onToken(generatedResult.text);
      return generatedResult;
    },
  },
}));
mock.module('../../../services/combat/combat-intent-roster.js', () => ({
  loadCombatIntentActorRoster: async () => intentActors,
  loadCombatIntentRoster: async () => ({ actors: [], deadNames: [], deadExcludedCount: 0 }),
}));
// #2514: encounter sizing context. Default is "no difficulty" (pre-#2514
// behaviour); the prompt-contract test below flips it to Hard. The index is
// a hand-built `CampaignMonsterIndex` shape carrying only what sizing reads
// (`byKey` / `blocklessNpcs`); the real builder is covered in
// `services/combat/__tests__/encounter-sizing.test.ts`.
let sizingDifficulty: 'hard' | null = null;
const sizingIndex = {
  campaignId: 'campaign-2514',
  byKey: new Map([
    [
      'professoremildarkwater',
      {
        entityName: 'Professor Emil Darkwater',
        chunkType: 'npc_tier1',
        parsed: {},
        coverage: 'full',
        content: '**Professor Emil Darkwater**\n\n**HP:** 10 **AC:** 12 **Speed:** 30ft',
      },
    ],
  ]),
  chunkCount: 1,
  blocklessNpcs: new Map(),
};
mock.module('../../../services/combat/combat-entry-campaign-index.js', () => ({
  loadSessionCampaignMonsterIndex: async () => ({
    campaignId: 'campaign-2514',
    byKey: new Map(),
    chunkCount: 0,
    blocklessNpcs: new Map(),
  }),
  loadSessionEncounterContext: async () => ({
    difficulty: sizingDifficulty,
    difficultyRaw: sizingDifficulty,
    index: sizingIndex,
  }),
}));

// Route contract tests stub persistence; roll serialization is exercised with real PostgreSQL.
mock.module('../../../services/session/session-message-service.js', () => ({
  SessionMessageService: {
    withRollTurn: async (
      _sessionId: string,
      _userId: string,
      _playerInput: string | undefined,
      _rollId: string | undefined,
      _replyId: string | undefined,
      generate: () => Promise<unknown>,
    ) => generate(),
  },
}));

const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
// #1344: the generate handler re-resolves the plan strictly; the auth stub's
// plan is what the strict lookup must return here.
mock.module('../../../lib/user-plan.js', () => ({
  resolveUserPlanStrict: async () => 'free',
}));
const { llmRoutes } = await import('../llm.js');
const app = createRequestPipelineApp().use(llmRoutes);

const SESSION_ID = '11111111-2222-4333-8444-555555555555';
const COMBAT_ENTRY = {
  sessionId: SESSION_ID,
  player: { characterId: 'char-1', name: 'The Storyteller', initiativeModifier: 2 },
};

const dmEnvelope = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({
    text: "Your fist lands with a sickening squelch. Dishwasher Prime doesn't seem hurt.",
    narration_segments: [],
    roll_requests: [],
    combat_transition: 'none',
    scene_spec: null,
    map_actions: [],
    handout_actions: [],
    combatants: [],
    combat_actions: [],
    ...overrides,
  });

const generate = async (body: Record<string, unknown>): Promise<Response> =>
  app.handle(
    new Request('http://localhost/v1/llm/generate', {
      method: 'POST',
      headers: { authorization: 'Bearer smoke-token', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );

describe('POST /v1/llm/generate — combat entry gate', () => {
  beforeEach(async () => {
    await resetPendingCombatEntries();
    generatedResult = { text: '{}', provider: 'openrouter', model: 'm' };
    generatedInputs = [];
    intentActors = defaultIntentActors;
    sizingDifficulty = null;
    infoLogs.length = 0;
    warningLogs.length = 0;
  });

  it.each([
    [
      'I draw my longsword and strike at the skeleton.',
      'The blade bites through. The skeletons start to move, joints flexing.',
      'The skeletons start to move, joints flexing.',
      [],
    ],
    [
      'Press my shield forward and hold the line.',
      'The skeletons keep moving. You drive it into the oncoming bones. A rib plate splits.',
      'The skeletons keep moving.',
      [],
    ],
    ['I climb the ladder.', 'The lantern swings.', 'The lantern swings.', ['The lantern swings.']],
  ])('streams only eligible preview text for %s', async (input, rawText, acceptedText, deltas) => {
    generatedResult = {
      text: dmEnvelope({ text: rawText }),
      provider: 'openrouter',
      model: 'test/model',
    };
    const response = await generate({
      prompt: input,
      player_input: input,
      combatEntry: COMBAT_ENTRY,
      stream: true,
    });
    expect(response.status).toBe(200);
    const events = (await response.text())
      .split('\n\n')
      .filter((event) => event.startsWith('data: '))
      .map((event) => JSON.parse(event.slice(6)));
    expect(events.filter((event) => event.type === 'delta').map((event) => event.text)).toEqual(
      deltas,
    );
    const done = events.find((event) => event.type === 'done');
    expect(JSON.parse(done.payload.text).text).toBe(acceptedText);
    expect(generatedInputs).toHaveLength(1);
    expect(generatedInputs[0]?.onToken).toBeFunction();
  });

  it('returns a pending entry for a hostile turn without seating an encounter', async () => {
    generatedResult = {
      text: dmEnvelope({
        combat_actions: [
          {
            actor_id: 'the-storyteller',
            action_type: 'attack',
            target_ids: ['dishwasher-prime'],
            weapon_id: null,
            spell_id: null,
            slot_level: null,
            movement_feet: 0,
          },
        ],
      }),
      provider: 'openrouter',
      model: 'test/model',
    };

    const response = await generate({ prompt: 'I punch it', combatEntry: COMBAT_ENTRY });
    const body = (await response.json()) as { text: string };

    expect(response.status).toBe(200);
    const envelope = JSON.parse(body.text) as Record<string, unknown>;
    expect(envelope.combat_transition).toBe('none');
    expect(envelope.combat_entry_pending).toMatchObject({
      trigger: 'tactical_action',
      combatants: [{ name: 'Dishwasher Prime', count: 1 }],
      sceneSpecSynthesized: true,
    });
  });

  it('returns combat-entry intent for an attack against a named friendly NPC (#1943)', async () => {
    generatedResult = {
      text: dmEnvelope({
        text: 'Vance catches your arm before the punch lands.',
        combat_actions: [
          {
            actor_id: 'the-storyteller',
            action_type: 'attack',
            target_ids: ['vance'],
            weapon_id: null,
            spell_id: null,
            slot_level: null,
            movement_feet: 0,
          },
        ],
      }),
      provider: 'openrouter',
      model: 'test/model',
    };

    const response = await generate({
      prompt: 'I attempt to punch Vance',
      combatEntry: COMBAT_ENTRY,
    });
    const body = (await response.json()) as { text: string };
    const envelope = JSON.parse(body.text) as Record<string, unknown>;

    expect(envelope.combat_transition).toBe('none');
    expect(envelope.combat_entry_pending).toMatchObject({
      trigger: 'tactical_action',
      combatants: [{ name: 'Vance', count: 1 }],
    });
    expect(envelope.combat_actions).toEqual([
      expect.objectContaining({
        actor_id: 'the-storyteller',
        action_type: 'attack',
        target_ids: ['vance'],
      }),
    ]);
  });

  it('end-to-end: resolves the raw swing-and-punch declaration into an unarmed first-action handoff', async () => {
    generatedResult = {
      text: dmEnvelope({ text: 'The professor braces as your attack begins.' }),
      provider: 'openrouter',
      model: 'test/model',
    };

    const response = await generate({
      prompt: 'Continue the scene.',
      player_input: 'I attempt to swing and punch the professor',
      combatEntry: COMBAT_ENTRY,
    });
    const body = (await response.json()) as { text: string };
    const envelope = JSON.parse(body.text) as Record<string, any>;

    expect(response.status).toBe(200);
    expect(envelope.combat_entry_pending).toMatchObject({
      trigger: 'player_intent',
      declaredAttack: {
        verb: 'punch',
        actorName: 'Professor Emil Darkwater',
        attackSource: 'unarmed',
      },
    });
  });

  it('forces player-intent entry from pure prose and injects the server directive (#1943 A1-A3)', async () => {
    generatedResult = {
      text: 'Darkwater flinches as you square your shoulders.',
      provider: 'openrouter',
      model: 'test/model',
    };

    const response = await generate({
      prompt: 'Continue the scene.',
      player_input: 'i punch Darkwater',
      combatEntry: COMBAT_ENTRY,
    });
    const body = (await response.json()) as { text: string };
    const envelope = JSON.parse(body.text) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(envelope.combat_entry_pending).toMatchObject({
      trigger: 'player_intent',
      combatants: [{ name: 'Professor Emil Darkwater', count: 1 }],
    });
    expect(envelope.text).toContain('Darkwater flinches');
    expect(generatedInputs[0]?.prompt).toContain(
      '<declared_attack actor="Professor Emil Darkwater">',
    );
    expect(generatedInputs[0]?.prompt).toContain('Do NOT resolve it.');
  });

  it('tells the DM prompt the engine-decided count before it narrates (#2514)', async () => {
    sizingDifficulty = 'hard';
    generatedResult = {
      text: 'The spell gathers at the tip of your finger.',
      provider: 'openrouter',
      model: 'test/model',
    };

    const response = await generate({
      prompt: 'Continue the scene.',
      player_input: 'cast Magic Missile at the ghoul',
      combatEntry: COMBAT_ENTRY,
    });
    const body = (await response.json()) as { text: string };
    const envelope = JSON.parse(body.text) as Record<string, unknown>;

    expect(response.status).toBe(200);
    // The prose prompt carries the count and the numbered names BEFORE the
    // DM narrates the approach; the pending handoff seats the same total.
    const prompt = String(generatedInputs[0]?.prompt);
    expect(prompt).toContain('<declared_attack actor="The Ghoul">');
    expect(prompt).toContain('Do NOT resolve it.');
    expect(prompt).toContain('Encounter size (engine-decided): 2 hostile creatures');
    expect(prompt).toContain('The Ghoul 1');
    expect(prompt).toContain('The Ghoul 2');
    expect(envelope.combat_entry_pending).toMatchObject({
      combatants: [{ name: 'The Ghoul', monsterId: 'srd:ghoul', count: 2 }],
    });
  });

  it('never multiplies a named NPC, even on Hard (#2514 round 2)', async () => {
    sizingDifficulty = 'hard';
    generatedResult = {
      text: 'Darkwater flinches as you square your shoulders.',
      provider: 'openrouter',
      model: 'test/model',
    };

    const response = await generate({
      prompt: 'Continue the scene.',
      player_input: 'i punch Darkwater',
      combatEntry: COMBAT_ENTRY,
    });
    const body = (await response.json()) as { text: string };
    const envelope = JSON.parse(body.text) as Record<string, unknown>;

    expect(response.status).toBe(200);
    // Professor Emil Darkwater is a named unique: the prompt seats exactly
    // one of him, with no invented numbered copies, and so does the handoff.
    const prompt = String(generatedInputs[0]?.prompt);
    expect(prompt).toContain('<declared_attack actor="Professor Emil Darkwater">');
    expect(prompt).toContain('Encounter size (engine-decided): 1 hostile creature');
    expect(prompt).not.toContain('Professor Emil Darkwater 1');
    expect(prompt).not.toContain('Professor Emil Darkwater 2');
    expect(envelope.combat_entry_pending).toMatchObject({
      combatants: [{ name: 'Professor Emil Darkwater', count: 1 }],
    });
  });

  it('drives ordinary attack phrasing through the contract-violation telemetry path (#1943)', async () => {
    generatedResult = {
      text: dmEnvelope({
        text: 'Your punch hits Professor Emil Darkwater before he can react.',
      }),
      provider: 'openrouter',
      model: 'test/model',
    };

    const response = await generate({
      prompt: 'Continue the scene.',
      player_input: 'i take a swing and attempt to punch the professor',
      combatEntry: COMBAT_ENTRY,
    });
    const body = (await response.json()) as { text: string };
    const envelope = JSON.parse(body.text) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(envelope.combat_entry_pending).toMatchObject({
      trigger: 'player_intent',
      combatants: [{ name: 'Professor Emil Darkwater', count: 1 }],
    });
    expect(generatedInputs[0]?.prompt).toContain(
      '<declared_attack actor="Professor Emil Darkwater">',
    );
    expect(warningLogs).toContainEqual(
      expect.objectContaining({
        msg: 'COMBAT_INTENT_DIRECTIVE_CONTRACT_VIOLATION',
        event: 'contract_violation',
        sessionId: SESSION_ID,
        actorName: 'Professor Emil Darkwater',
        verb: 'punch',
      }),
    );
  });

  it('uses the tail-tagged player input for old clients (#1943 A1)', async () => {
    generatedResult = {
      text: 'The blow is only a wind-up.',
      provider: 'openrouter',
      model: 'test/model',
    };

    const response = await generate({
      prompt: 'Continue the scene.\n<player_input>i punch Darkwater</player_input>',
      combatEntry: COMBAT_ENTRY,
    });
    const envelope = JSON.parse(((await response.json()) as { text: string }).text) as Record<
      string,
      unknown
    >;

    expect(envelope.combat_entry_pending).toMatchObject({ trigger: 'player_intent' });
    expect(generatedInputs[0]?.prompt).toContain(
      '<declared_attack actor="Professor Emil Darkwater">',
    );
  });

  it('does not treat a peaceful question to an NPC as an attack (#1943 A2)', async () => {
    generatedResult = {
      text: dmEnvelope({ text: 'Darkwater considers your question.' }),
      provider: 'openrouter',
      model: 'test/model',
    };

    const response = await generate({
      prompt: 'Continue the scene.',
      player_input: 'I ask Darkwater why he lied',
      combatEntry: COMBAT_ENTRY,
    });
    const envelope = JSON.parse(((await response.json()) as { text: string }).text) as Record<
      string,
      unknown
    >;

    expect(envelope.combat_entry_pending).toBeUndefined();
    expect(generatedInputs[0]?.prompt).not.toContain('<declared_attack');
    expect(infoLogs).toContainEqual(
      expect.objectContaining({
        msg: 'COMBAT_INTENT_NO_DECLARATION',
        sessionId: SESSION_ID,
        prefilter: false,
        detector: null,
      }),
    );
  });

  it('strips an untargeted initiative request from Cast Light (#1943 A4)', async () => {
    generatedResult = {
      text: dmEnvelope({
        text: 'You cast Light and the room brightens.',
        roll_requests: [
          {
            type: 'initiative',
            formula: '1d20+dex',
            purpose: 'Initiative',
            dc: null,
            ac: null,
            advantage: false,
            disadvantage: false,
          },
        ],
      }),
      provider: 'openrouter',
      model: 'test/model',
    };

    const response = await generate({
      prompt: 'Continue the scene.',
      player_input: 'Cast Light',
      combatEntry: COMBAT_ENTRY,
    });
    const envelope = JSON.parse(((await response.json()) as { text: string }).text) as Record<
      string,
      unknown
    >;

    expect(envelope.combat_entry_pending).toBeUndefined();
    expect(envelope.roll_requests).toEqual([]);
    expect(generatedInputs).toHaveLength(1);
  });

  it('recognizes a damage spell declared against a roster actor (#1943 A2-A3)', async () => {
    generatedResult = {
      text: 'The spell gathers at the tip of your finger.',
      provider: 'openrouter',
      model: 'test/model',
    };

    const response = await generate({
      prompt: 'Continue the scene.',
      player_input: 'cast Magic Missile at the ghoul',
      combatEntry: COMBAT_ENTRY,
    });
    const envelope = JSON.parse(((await response.json()) as { text: string }).text) as Record<
      string,
      unknown
    >;

    expect(envelope.combat_entry_pending).toMatchObject({
      trigger: 'player_intent',
      combatants: [{ name: 'The Ghoul', monsterId: 'srd:ghoul', count: 1 }],
    });
    expect(generatedInputs[0]?.prompt).toContain('<declared_attack actor="The Ghoul">');
  });

  it('leaves a peaceful turn untouched', async () => {
    generatedResult = {
      text: dmEnvelope({
        roll_requests: [
          {
            type: 'check',
            formula: '1d20+3',
            purpose: 'Investigation',
            dc: 12,
            ac: null,
            advantage: false,
            disadvantage: false,
          },
        ],
      }),
      provider: 'openrouter',
      model: 'test/model',
    };

    const response = await generate({ prompt: 'I search the kitchen', combatEntry: COMBAT_ENTRY });
    const body = (await response.json()) as { text: string };
    expect((JSON.parse(body.text) as Record<string, unknown>).combat_entry_pending).toBeUndefined();
  });

  it('stays backward compatible with clients that send no combatEntry', async () => {
    generatedResult = {
      text: dmEnvelope({ combat_transition: 'start' }),
      provider: 'openrouter',
      model: 'test/model',
    };
    const response = await generate({ prompt: 'I punch it' });
    expect(response.status).toBe(200);
    expect(
      (JSON.parse(((await response.json()) as { text: string }).text) as Record<string, unknown>)
        .combat_entry_pending,
    ).toBeUndefined();
  });

  it("tells the DM run 14's Chill Touch has not been resolved (#2341)", async () => {
    generatedResult = {
      text: dmEnvelope({ text: 'Frost gathers on your fingertips.' }),
      provider: 'openrouter',
      model: 'test/model',
    };

    const response = await generate({
      prompt: 'Continue the scene.',
      player_input: DECLARED_ATTACK_PLAYER_INPUT,
      combatEntry: { sessionId: SESSION_ID, player: declaredAttackCheckBody.player },
    });
    const envelope = JSON.parse(((await response.json()) as { text: string }).text) as Record<
      string,
      unknown
    >;

    expect(envelope.combat_entry_pending).toMatchObject({
      trigger: 'player_intent',
      declaredAttack: { actorName: 'Valerius', spellName: 'Chill Touch' },
    });
    const prompt = String(generatedInputs[0]?.prompt);
    expect(prompt).toContain('<declared_attack actor="Valerius">');
    expect(prompt).toContain('has NOT been resolved');
    expect(prompt).toContain('describe only the moment before the roll');
  });

  it('does not ask again when the player declined: the turn body carries no combatEntry (#2341)', async () => {
    generatedResult = {
      text: dmEnvelope({ text: 'You let the spell fade. Valerius watches from the ceiling.' }),
      provider: 'openrouter',
      model: 'test/model',
    };

    const response = await generate({ prompt: 'Continue the scene.', ...declinedTurnBody });
    const envelope = JSON.parse(((await response.json()) as { text: string }).text) as Record<
      string,
      unknown
    >;

    expect(response.status).toBe(200);
    expect(declinedTurnBody).not.toHaveProperty('combatEntry');
    expect(envelope.combat_entry_pending).toBeUndefined();
    expect(generatedInputs[0]?.prompt).not.toContain('<declared_attack');

    // The same words with `combatEntry` DO reach the gate: leaving it off is what stops the
    // second popup, so the client omitting it is the whole fix for a declined turn.
    const withEntry = await generate({
      prompt: 'Continue the scene.',
      ...declinedTurnBody,
      combatEntry: { sessionId: SESSION_ID, player: declaredAttackCheckBody.player },
    });
    const gated = JSON.parse(((await withEntry.json()) as { text: string }).text) as Record<
      string,
      unknown
    >;
    expect(gated.combat_entry_pending).toMatchObject({ trigger: 'player_intent' });
  });
  describe('a sheet cast that names no creature (#2415, run 17)', () => {
    const sheetCastTurn = {
      prompt: 'Continue the scene.',
      player_input: SHEET_CAST_PLAYER_INPUT,
      combatEntry: { sessionId: SESSION_ID, player: declaredAttackCheckBody.player },
    };
    /** The DM's reply to run 17's cast: a fight, against a name taken from its own mood text. */
    const unseenShadowReply = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
      text: 'Frost gathers on your fingertips. Shadows that do not cast light shift below.',
      provider: 'openrouter',
      model: 'test/model',
      ...extra,
    });
    const shadowEnvelope = (combatants: Array<{ name: string; count: number }>): string =>
      dmEnvelope({
        combat_transition: 'start',
        combatants,
        roll_requests: [
          { type: 'initiative', purpose: 'Roll initiative' },
          { type: 'skill', skill: 'perception', purpose: 'Notice the shaft' },
        ],
      });
    const envelopeOf = async (response: Response): Promise<Record<string, unknown>> =>
      JSON.parse(((await response.json()) as { text: string }).text);
    const playerId = declaredAttackCheckBody.player.characterId;
    // Shapes follow DMMapAction / DMTargetedCombatAction in dm-response-schema.ts.
    const forcedMove = (target: string): Record<string, unknown> => ({
      action: 'forced_move',
      target,
      mode: 'shove',
      origin: null,
      distance: 5,
      destination: null,
    });
    const attack = (actorId: string, targetIds: string[]): Record<string, unknown> => ({
      actor_id: actorId,
      action_type: 'attack',
      target_ids: targetIds,
      weapon_id: null,
      spell_id: null,
      slot_level: null,
      movement_feet: 0,
    });

    it('never seats a combatant the DM invented, and starts no fight', async () => {
      intentActors = sheetCastRoster;
      generatedResult = unseenShadowReply({
        text: shadowEnvelope([{ name: 'The Unseen Shadow', count: 1 }]),
      });

      const envelope = await envelopeOf(await generate(sheetCastTurn));

      expect(envelope.combat_entry_pending).toBeUndefined();
      expect(envelope.combat_transition).toBe('none');
      expect(envelope.combatants).toBeUndefined();
      // Only the combat dice go; an ordinary check the DM asked for stays.
      expect(envelope.roll_requests).toEqual([
        { type: 'skill', skill: 'perception', purpose: 'Notice the shaft' },
      ]);
      expect(infoLogs).toContainEqual(
        expect.objectContaining({ msg: 'COMBAT_ENTRY_INVENTED_TARGET_DROPPED' }),
      );
    });

    it('starts no fight when no creature is present at all', async () => {
      intentActors = [];
      generatedResult = unseenShadowReply({ text: shadowEnvelope([]) });

      const envelope = await envelopeOf(await generate(sheetCastTurn));

      expect(envelope.combat_entry_pending).toBeUndefined();
      expect(envelope.combat_transition).toBe('none');
    });

    it('keeps a combatant that is on the roster and drops the invented one beside it', async () => {
      intentActors = sheetCastRoster;
      generatedResult = unseenShadowReply({
        text: shadowEnvelope([
          { name: 'The Unseen Shadow', count: 1 },
          { name: 'Captain Sarah Reeves', count: 1 },
        ]),
      });

      const envelope = await envelopeOf(await generate(sheetCastTurn));

      expect(envelope.combat_entry_pending).toMatchObject({
        combatants: [{ name: 'Captain Sarah Reeves', count: 1 }],
      });
    });

    it('also strips the invented creature from the envelope the client applies after the player confirms', async () => {
      intentActors = sheetCastRoster;
      generatedResult = unseenShadowReply({
        text: dmEnvelope({
          combat_transition: 'start',
          combatants: [
            { monster_id: 'unseen-shadow', name: 'The Unseen Shadow', count: 1 },
            { monster_id: '', name: 'Captain Sarah Reeves', count: 1 },
          ],
          map_actions: [
            forcedMove('unseen-shadow'),
            forcedMove('captain-sarah-reeves'),
            { action: 'move', entityId: 'goblin-1', x: 2, y: 2, changes: null },
            {
              action: 'place',
              entityId: null,
              x: 5,
              y: 5,
              changes: { id: 'unseen-shadow', name: 'The Unseen Shadow', type: 'monster' },
            },
          ],
          combat_actions: [
            attack('unseen-shadow', [playerId]),
            attack(playerId, ['unseen-shadow']),
            attack(playerId, ['captain-sarah-reeves']),
          ],
        }),
      });

      const envelope = await envelopeOf(await generate(sheetCastTurn));

      expect(envelope.combat_entry_pending).toMatchObject({
        combatants: [{ name: 'Captain Sarah Reeves', count: 1 }],
      });
      expect(envelope.combatants).toEqual([
        { monster_id: '', name: 'Captain Sarah Reeves', count: 1 },
      ]);
      // An id the roster cannot match to a name is not an invented creature: it stays.
      expect(envelope.map_actions).toEqual([
        forcedMove('captain-sarah-reeves'),
        { action: 'move', entityId: 'goblin-1', x: 2, y: 2, changes: null },
      ]);
      expect(envelope.combat_actions).toEqual([attack(playerId, ['captain-sarah-reeves'])]);
    });

    it('strips the invented creature when the DM omits combatants and the actions name it (#2441 NIT A)', async () => {
      intentActors = sheetCastRoster;
      generatedResult = unseenShadowReply({
        text: dmEnvelope({
          combat_transition: 'start',
          combatants: [],
          map_actions: [forcedMove('unseen-shadow'), forcedMove('captain-sarah-reeves')],
          combat_actions: [
            attack('unseen-shadow', [playerId]),
            attack(playerId, ['unseen-shadow']),
            attack(playerId, ['captain-sarah-reeves']),
          ],
        }),
      });

      const envelope = await envelopeOf(await generate(sheetCastTurn));

      expect(envelope.combat_entry_pending).toMatchObject({
        combatants: [{ name: 'Captain Sarah Reeves', count: 1 }],
      });
      expect(envelope.map_actions).toEqual([forcedMove('captain-sarah-reeves')]);
      expect(envelope.combat_actions).toEqual([attack(playerId, ['captain-sarah-reeves'])]);
    });

    it('strips a place with no entityId whose name is only in changes (#2441 NIT A)', async () => {
      intentActors = sheetCastRoster;
      const place = (changes: Record<string, unknown>): Record<string, unknown> => ({
        action: 'place',
        entityId: null,
        x: 5,
        y: 5,
        changes,
      });
      const shadowOnly = place({ name: 'Unseen Shadow', type: 'monster' });
      const reevesOnly = place({ name: 'Captain Sarah Reeves', type: 'npc' });
      // Without `combatants` the gate reads them from the action targets; with them it takes them as given.
      const authored = [
        { monster_id: '', name: 'Unseen Shadow', count: 1 },
        { monster_id: '', name: 'Captain Sarah Reeves', count: 1 },
      ];
      for (const combatants of [[], authored]) {
        generatedResult = unseenShadowReply({
          text: dmEnvelope({
            combat_transition: 'start',
            combatants,
            map_actions: [shadowOnly, reevesOnly],
            combat_actions: [attack(playerId, ['unseen-shadow', 'captain-sarah-reeves'])],
          }),
        });

        const envelope = await envelopeOf(await generate(sheetCastTurn));

        expect(envelope.map_actions).toEqual([reevesOnly]);
      }
    });

    it('fails closed when the roster cannot be loaded (empty roster): the invented fight is dropped', async () => {
      intentActors = [];
      generatedResult = unseenShadowReply({
        text: shadowEnvelope([{ name: 'The Unseen Shadow', count: 1 }]),
      });

      const envelope = await envelopeOf(await generate(sheetCastTurn));

      expect(envelope.combat_entry_pending).toBeUndefined();
      expect(envelope.combat_transition).toBe('none');
      expect(envelope.combatants).toBeUndefined();
    });

    it('lets the DM seat a creature it just introduced when the player cast "at him"', async () => {
      intentActors = sheetCastRoster;
      generatedResult = unseenShadowReply({
        text: shadowEnvelope([{ name: 'The Bandit', count: 1 }]),
      });

      const envelope = await envelopeOf(
        await generate({ ...sheetCastTurn, player_input: 'I cast Chill Touch at him.' }),
      );

      expect(envelope.combat_entry_pending).toMatchObject({
        combatants: [{ name: 'The Bandit', count: 1 }],
      });
    });

    it('does not touch a player who named the creature, or a DM-started fight on a plain turn', async () => {
      intentActors = sheetCastRoster;
      generatedResult = unseenShadowReply({
        text: shadowEnvelope([{ name: 'The Unseen Shadow', count: 1 }]),
      });

      const named = await envelopeOf(
        await generate({ ...sheetCastTurn, player_input: 'I cast Chill Touch at Reeves' }),
      );
      expect(named.combat_entry_pending).toMatchObject({
        declaredAttack: { actorName: 'Captain Sarah Reeves', spellName: 'Chill Touch' },
      });

      const ambush = await envelopeOf(
        await generate({ ...sheetCastTurn, player_input: 'I open the door.' }),
      );
      expect(ambush.combat_entry_pending).toMatchObject({
        combatants: [{ name: 'The Unseen Shadow', count: 1 }],
      });
    });
  });

  describe('a hostile act when the roster holds exactly one actor (#862)', () => {
    it('offers combat entry when the player grabs the one creature present', async () => {
      // Hark N1019-015 / N21-015: "I grab the Professor" became an Athletics
      // check and never opened the Strike panel. Narrow case only: the total
      // roster holds exactly one actor, so the roster-length-1 fallback in
      // `unambiguousCreature` resolves the unmatched title "Professor" to
      // Dr. Marrow (ledger). This is NOT #1044's antecedent logic — the
      // generate route passes no antecedent, so a ledger creature beside the
      // campaign cast does not resolve here; that parity gap stays open on
      // #862 and this test must not be read as closing it.
      intentActors = [{ name: 'Dr. Marrow', source: 'ledger' }];
      generatedResult = {
        text: 'You lunge for the Professor, meaning to drag him away from the edge.',
        provider: 'openrouter',
        model: 'test/model',
      };

      const response = await generate({
        prompt: 'Continue the scene.',
        player_input: 'I grab the Professor',
        combatEntry: COMBAT_ENTRY,
      });
      expect(response.status).toBe(200);
      const envelope = JSON.parse(((await response.json()) as { text: string }).text) as Record<
        string,
        unknown
      >;

      expect(envelope.combat_entry_pending).toMatchObject({
        trigger: 'player_intent',
        detail: 'player declared an attack on Dr. Marrow',
        combatants: [{ name: 'Dr. Marrow', count: 1 }],
        declaredAttack: {
          verb: 'grab',
          actorName: 'Dr. Marrow',
          attackSource: 'unarmed',
          weaponStated: false,
        },
      });
      // The handoff is an offer, not a started fight: the transition stays
      // 'none' and the DM's prose survives verbatim beside the pending entry.
      expect(envelope.combat_transition).toBe('none');
      expect(envelope.text).toContain('You lunge for the Professor');
      // The title resolved through the honorific path, not a name match.
      expect(infoLogs).toContainEqual(
        expect.objectContaining({
          msg: 'COMBAT_INTENT_HONORIFIC_RESOLVED',
          verb: 'grab',
          honorific: 'professor',
          actorName: 'Dr. Marrow',
        }),
      );
      expect(generatedInputs).toHaveLength(1);
      expect(generatedInputs[0]?.prompt).toContain('<declared_attack actor="Dr. Marrow">');
      expect(generatedInputs[0]?.prompt).toContain('Do NOT resolve it.');
    });

    it('leaves smashing an object a check, not combat, with the same creature present', async () => {
      // The same single-actor roster, the same verb family — but the act is
      // aimed at an object, so the detector must return null, no combat
      // directive may reach the model, and the DM's check stands.
      intentActors = [{ name: 'Dr. Marrow', source: 'ledger' }];
      generatedResult = {
        text: dmEnvelope({
          text: 'The cauldron rings like a bell and rocks on its base.',
          roll_requests: [
            {
              type: 'check',
              formula: '1d20+3',
              purpose: 'Athletics',
              dc: 13,
              ac: null,
              advantage: false,
              disadvantage: false,
            },
          ],
        }),
        provider: 'openrouter',
        model: 'test/model',
      };

      const response = await generate({
        prompt: 'Continue the scene.',
        player_input: 'I smash the cauldron',
        combatEntry: COMBAT_ENTRY,
      });
      expect(response.status).toBe(200);
      const envelope = JSON.parse(((await response.json()) as { text: string }).text) as Record<
        string,
        unknown
      >;

      expect(envelope.combat_entry_pending).toBeUndefined();
      expect(envelope.roll_requests).toContainEqual(
        expect.objectContaining({ type: 'check', purpose: 'Athletics' }),
      );
      expect(generatedInputs).toHaveLength(1);
      expect(generatedInputs[0]?.prompt).not.toContain('<declared_attack');
      // The detector ran and decided null: the prefilter matched "smash", so
      // this is not a prefilter miss. (The log carries no reason; the
      // object-target half is the joint fact that no entry was offered, no
      // directive was sent, and the check survives.)
      expect(infoLogs).toContainEqual(
        expect.objectContaining({
          msg: 'COMBAT_INTENT_NO_DECLARATION',
          sessionId: SESSION_ID,
          prefilter: true,
          detector: null,
        }),
      );
    });
  });
});
