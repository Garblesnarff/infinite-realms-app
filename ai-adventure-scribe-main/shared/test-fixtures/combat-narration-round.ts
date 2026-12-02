/**
 * A typical combat round in a 3-hero, 4-foe fight (#905), built with the real producers.
 *
 * Producers:
 *  - Engine results: `./engine-results` (`PLAYER_HITS_ENEMY`, `ENEMY_HITS_PLAYER`,
 *    `ENEMY_HITS_COMPANION`), restamped with each actor's identity.
 *  - NPC results: shaped like `npc-turn-runner.ts`'s `advanceNpcTurns` result entries
 *    (action, round, outcomes, engineResult, actorIsPlayer:false, transcriptLines).
 *  - Engine rows: the real `buildNpcEngineMessage` (shared/npc-engine-message), stamped as
 *    the client does in `use-ai-response.ts` (npcResult + combatEncounterId + actionId); Boss
 *    Move rows via `boss-move-window.ts` `writeEngineLineRow` + `storeEngineRow`; cap rows via
 *    `npc-engine-row.ts` `writeNpcCapRow`; creature rows carry their own result in
 *    `engineResult.engineRows` as `npc-turn-runner.ts` flattens them.
 *  - Accumulation: `combat-resolution-step.ts` — the hero entry carries the whole intent
 *    result as its `engineResult` (so the drained batch rides inside it), and each batch
 *    result is retained entry by entry with the SAME `engineResult` object reference.
 *
 * Resolution order: player attacks foe1 -> intent result `{...playerHit, npcTurns: batch(foe1, foe2), engineRows}`;
 * companion A attacks -> `{...hit, npcTurns: batch(foe3), engineRows}`; companion B attacks ->
 * `{...hit, npcTurns: batch(foe4), engineRows}`. 3 heroes + 4 foes = 7 entries.
 */
import { buildNpcEngineMessage } from '../npc-engine-message';
import { PLAYER_HITS_ENEMY, ENEMY_HITS_PLAYER, ENEMY_HITS_COMPANION } from './engine-results';
import { ENGINE_FACT_NOTE } from '../../src/services/combat/dm-resolved-action';

export const COMBAT_ROUND_SESSION_ID = 'session-combat-round-narration';

export const ROUND_BOSS_MOVE_LINE =
  'Boss Move: Tail Sweep (legendary) — countered: Brenna braced behind her shield.';

export const ROUND_CAP_LINE =
  '⚙️ Engine: NPC turn loop stopped after 4 iterations; the encounter remains paused for safety.';

const hero = (id: string, name: string, maxHp: number) => ({
  id,
  name,
  participantType: 'player',
  maxHp,
});

const foe = (index: number) => ({
  id: `foe-${index}`,
  name: `Goblin ${index}`,
  participantType: 'monster',
  maxHp: 10,
});

export const ROUND_HERO_PLAYER = hero('hero-player', 'Aldric', 20);
export const ROUND_HERO_A = hero('hero-a', 'Brenna', 18);
export const ROUND_HERO_B = hero('hero-b', 'Cael', 16);
const FOES = [1, 2, 3, 4].map(foe);

const roster = [ROUND_HERO_PLAYER, ROUND_HERO_A, ROUND_HERO_B, ...FOES];

const restamp = (
  base: Record<string, unknown>,
  actor: { id: string; name: string },
  target: { id: string; name: string },
): Record<string, unknown> => ({
  ...base,
  actorId: actor.id,
  actorName: actor.name,
  targetId: target.id,
  targetName: target.name,
});

const outcomesFor = (result: Record<string, unknown>, targetId: string) => [
  {
    participantId: targetId,
    newHp: (result as { targetNewHp?: number }).targetNewHp,
    damageType: (result as { damageType?: string }).damageType,
    hit: (result as { hit?: boolean }).hit,
    finalDamage: (result as { finalDamage?: number }).finalDamage,
    isCritical: (result as { isCritical?: boolean }).isCritical,
  },
];

const npcResultFor = (
  f: ReturnType<typeof foe>,
  heroTarget: ReturnType<typeof hero>,
  round: number,
  base: Record<string, unknown>,
) => {
  const engineResult = restamp(base, f, heroTarget);
  return {
    action: {
      actor_id: f.id,
      action_type: 'attack' as const,
      target_ids: [heroTarget.id],
      weapon_id: null,
      spell_id: null,
      slot_level: null,
      movement_feet: 0,
    },
    round,
    outcomes: outcomesFor(engineResult, heroTarget.id),
    engineResult,
    actorIsPlayer: false as const,
    transcriptLines: [] as string[],
  };
};

const engineRowFor = (
  f: ReturnType<typeof foe>,
  result: ReturnType<typeof npcResultFor>,
  heroTarget: ReturnType<typeof hero>,
  round: number,
) => {
  const message = buildNpcEngineMessage(
    [heroTarget, f] as never,
    round,
    { type: 'attack', actorId: f.id, targetIds: [heroTarget.id] },
    result.engineResult as never,
  );
  const actionId = `enc-round:${round}:${f.id}:attack`;
  return {
    id: `npc-row-${f.id}-${round}`,
    sequence: 100 + round,
    text: message.text,
    kind: 'npc',
    actionId,
    sessionId: COMBAT_ROUND_SESSION_ID,
    timestamp: '2026-10-20T03:30:00.000Z',
    context: {
      ...message.context,
      npcResult: result.engineResult,
      combatEncounterId: 'enc-round',
      actionId,
    },
  };
};

const bossMoveRowFor = (round: number) => {
  const text = ROUND_BOSS_MOVE_LINE;
  const actionId = `boss:enc-round:${round}:foe-1:legendary`;
  return {
    id: `boss-row-enc-round-${round}`,
    sequence: 99 + round,
    text,
    kind: 'npc' as const,
    actionId,
    sessionId: COMBAT_ROUND_SESSION_ID,
    timestamp: '2026-10-20T03:30:00.000Z',
    context: {
      intent: 'combat_npc_result',
      round,
      combatEngineBlocks: [{ sequence: 0, round, source: 'npc', lines: [text], cards: [] }],
      combatEncounterId: 'enc-round',
      actionId,
    },
  };
};

const capRowFor = (round: number) => {
  const text = ROUND_CAP_LINE;
  return {
    id: `cap-row-enc-round-${round}`,
    sequence: 200 + round,
    text,
    kind: 'npc' as const,
    actionId: 'cap:1:foe-4',
    sessionId: COMBAT_ROUND_SESSION_ID,
    timestamp: '2026-10-20T03:30:00.000Z',
    context: {
      intent: 'combat_npc_result',
      round,
      combatEngineBlocks: [{ sequence: 0, round, source: 'npc', lines: [text], cards: [] }],
      combatEncounterId: 'enc-round',
      actionId: 'cap:1:foe-4',
    },
  };
};

const makeBatch = (
  foesInBatch: ReturnType<typeof foe>[],
  heroTargets: ReturnType<typeof hero>[],
  round: number,
  options?: { includeBossMove?: boolean },
) => {
  // The first foe in a batch hits with ENEMY_HITS_PLAYER, any later one with ENEMY_HITS_COMPANION.
  const resultsFixed = foesInBatch.map((f, i) => {
    const base = i === 0 ? ENEMY_HITS_PLAYER : ENEMY_HITS_COMPANION;
    const target = heroTargets[i % heroTargets.length];
    return npcResultFor(f, target, round, base as Record<string, unknown>);
  });
  const creatureRows = resultsFixed.map((r, i) =>
    engineRowFor(foesInBatch[i], r, heroTargets[i % heroTargets.length], round),
  );
  // Each creature result carries its own row (npc-turn-runner flattens these into the batch rows).
  // The row is built from the plain result first, so its context.npcResult has no engineRows.
  resultsFixed.forEach((r, i) => {
    r.engineResult = {
      ...(r.engineResult as Record<string, unknown>),
      engineRows: [creatureRows[i]],
    };
  });
  const engineRows = options?.includeBossMove
    ? [bossMoveRowFor(round), ...creatureRows]
    : creatureRows;
  const batch = {
    results: resultsFixed,
    currentParticipant: {
      id: ROUND_HERO_PLAYER.id,
      name: ROUND_HERO_PLAYER.name,
      participantType: 'player',
    },
    round,
    combatEnded: false,
    iterationCount: foesInBatch.length,
    iterationCap: (foesInBatch.length + 1) * 2,
    capReached: false,
    transcriptLines: [] as string[],
    engineRows,
  };
  return { batch, results: resultsFixed, engineRows };
};

export function buildCombatRoundResolvedActions(options?: { capReached?: boolean }): {
  resolvedActions: Array<Record<string, unknown>>;
  roster: Array<Record<string, unknown>>;
} {
  const resolvedActions: Array<Record<string, unknown>> = [];

  // Player attacks foe1; batch: foe1, foe2 attack heroes.
  const playerHit = restamp(
    PLAYER_HITS_ENEMY as Record<string, unknown>,
    ROUND_HERO_PLAYER,
    FOES[0],
  );
  const playerBatch = makeBatch([FOES[0], FOES[1]], [ROUND_HERO_PLAYER, ROUND_HERO_A], 1, {
    includeBossMove: true,
  });
  const playerIntentResult = {
    ...playerHit,
    npcTurns: playerBatch.batch,
    engineRows: playerBatch.engineRows,
  };
  resolvedActions.push({
    action: {
      actor_id: ROUND_HERO_PLAYER.id,
      action_type: 'attack',
      target_ids: [FOES[0].id],
      weapon_id: null,
      spell_id: null,
      slot_level: null,
      movement_feet: 0,
    },
    outcomes: outcomesFor(playerHit, FOES[0].id),
    engineResult: playerIntentResult,
  });
  for (const { transcriptLines: _dropped, ...result } of playerBatch.batch.results) {
    resolvedActions.push({ ...result, actorIsPlayer: false });
  }

  // Companion A attacks; batch: foe3 attacks companion B.
  const companionAHit = restamp(
    PLAYER_HITS_ENEMY as Record<string, unknown>,
    ROUND_HERO_A,
    FOES[2],
  );
  const companionABatch = makeBatch([FOES[2]], [ROUND_HERO_B], 1);
  const companionAIntentResult = {
    ...companionAHit,
    npcTurns: companionABatch.batch,
    engineRows: companionABatch.engineRows,
  };
  resolvedActions.push({
    action: {
      actor_id: ROUND_HERO_A.id,
      action_type: 'attack',
      target_ids: [FOES[2].id],
      weapon_id: null,
      spell_id: null,
      slot_level: null,
      movement_feet: 0,
    },
    outcomes: outcomesFor(companionAHit, FOES[2].id),
    engineResult: companionAIntentResult,
  });
  for (const { transcriptLines: _dropped, ...result } of companionABatch.batch.results) {
    resolvedActions.push({ ...result, actorIsPlayer: false });
  }

  // Companion B attacks; batch: foe4 attacks player.
  const companionBHit = restamp(
    PLAYER_HITS_ENEMY as Record<string, unknown>,
    ROUND_HERO_B,
    FOES[3],
  );
  const companionBBatch = makeBatch([FOES[3]], [ROUND_HERO_PLAYER], 1);
  if (options?.capReached) {
    companionBBatch.batch.capReached = true;
    companionBBatch.batch.transcriptLines = [ROUND_CAP_LINE];
    companionBBatch.batch.engineRows = [...companionBBatch.batch.engineRows, capRowFor(1)];
    companionBBatch.engineRows = companionBBatch.batch.engineRows;
  }
  const companionBIntentResult = {
    ...companionBHit,
    npcTurns: companionBBatch.batch,
    engineRows: companionBBatch.engineRows,
  };
  resolvedActions.push({
    action: {
      actor_id: ROUND_HERO_B.id,
      action_type: 'attack',
      target_ids: [FOES[3].id],
      weapon_id: null,
      spell_id: null,
      slot_level: null,
      movement_feet: 0,
    },
    outcomes: outcomesFor(companionBHit, FOES[3].id),
    engineResult: companionBIntentResult,
  });
  for (const { transcriptLines: _dropped, ...result } of companionBBatch.batch.results) {
    resolvedActions.push({ ...result, actorIsPlayer: false });
  }

  return { resolvedActions, roster };
}

/**
 * `narrate()`'s message envelope (combat-resolution-step.ts) for a turn with resolved actions,
 * no refusals and no withheld actions, handing the turn to `playerName`. The empty lists are
 * omitted, as `narrate()` omits them.
 */
export function buildNarrationMessage(
  entries: Record<string, unknown>[],
  currentTurn: string,
  playerName: string = currentTurn,
): string {
  return JSON.stringify({
    authoritativeCombatResults: entries,
    authoritativeCombatResultsNote: ENGINE_FACT_NOTE,
    currentTurn,
    turnHandoff: `End your response with: "${playerName}, what do you do?"`,
  });
}
