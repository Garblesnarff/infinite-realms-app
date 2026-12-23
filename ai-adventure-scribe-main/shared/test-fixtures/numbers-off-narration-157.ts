/**
 * The fight-narration request of a session with target numbers off (#157), shared on purpose
 * (#2286 pattern): the client test asserts `AIService` POSTs exactly this body, and the server
 * test posts it through the real `POST /v1/llm/generate` schema.
 *
 * `prompt`, `systemPrompt` and `metrics` come from session state, so the client test passes its
 * own captured values and checks that the prompt ends with `NUMBERS_OFF_PAYLOAD` and holds
 * `NUMBERS_OFF_HISTORY`.
 */

export const NUMBERS_OFF_SESSION_ID = 'session-numbers-off';

export const NUMBERS_OFF_PARTICIPANTS = [
  { id: '1bc3932f-da2d-4525-84e5-77a31a4b3bef', name: 'The Apprentice', participantType: 'player' },
  {
    id: '5d1e0a44-1111-4222-8333-444444444444',
    name: 'Mechanical Server',
    participantType: 'monster',
  },
];

export const NUMBERS_OFF_ACTION = {
  actor_id: NUMBERS_OFF_PARTICIPANTS[0]!.id,
  action_type: 'attack',
  target_ids: [NUMBERS_OFF_PARTICIPANTS[1]!.id],
  weapon_id: 'longsword',
  spell_id: null,
  slot_level: 0,
  movement_feet: 0,
};

export const NUMBERS_OFF_ENGINE_RESULT = {
  hit: true,
  d20: 15,
  attackBonus: 7,
  totalAttackRoll: 22,
  targetAC: 15,
  actorName: 'The Apprentice',
  targetName: 'Mechanical Server',
  weaponResolution: { resolved: 'Longsword' },
  finalDamage: 9,
  damageType: 'slashing',
};

/** Rows saved while numbers were on. */
export const NUMBERS_OFF_TRANSCRIPT = [
  { sender: 'player', text: 'I step off the ledge.' },
  { sender: 'system', text: 'Dexterity saving throw: 16 vs DC 15, SUCCESS' },
];

export const NUMBERS_OFF_HISTORY =
  'Player: I step off the ledge.\n\nSystem: Dexterity saving throw: 16, SUCCESS';

export const NUMBERS_OFF_PAYLOAD =
  '{"authoritativeCombatResults":[{"action":{"actor_id":"1bc3932f-da2d-4525-84e5-77a31a4b3bef","action_type":"attack","target_ids":["5d1e0a44-1111-4222-8333-444444444444"],"weapon_id":"longsword","spell_id":null,"slot_level":0,"movement_feet":0},"outcomes":[],"engineResult":{"hit":true,"d20":15,"attackBonus":7,"totalAttackRoll":22,"actorName":"The Apprentice","targetName":"Mechanical Server","weaponResolution":{"resolved":"Longsword"},"finalDamage":9,"damageType":"slashing"},"engineFact":"The Apprentice rolled 15 + 7 = 22 against Mechanical Server with Longsword — HIT. 9 slashing damage."}],"authoritativeCombatResultsNote":"Each engineFact is what the engine resolved. It already happened; restate it in the fiction: the outcome (a hit or a miss, or a saving throw passed or failed), the damage, and how the target is left. Never contradict it. A failed save that dealt damage is not a fizzle, a miss, or \\"no effect\\". A saving-throw spell has no attack roll, so it has no hit or miss: its target has already rolled its save, so request no roll for it. Every die for this turn is in these results; return no roll_requests.","currentTurn":"Mechanical Server"}';

export function buildNumbersOffGenerateBody(
  assembled: { prompt?: string; systemPrompt?: string; metrics?: Record<string, number> } = {},
): Record<string, unknown> {
  return {
    prompt:
      assembled.prompt ??
      `${NUMBERS_OFF_HISTORY}\n\n<player_input>\n${NUMBERS_OFF_PAYLOAD}\n</player_input>`,
    systemPrompt: assembled.systemPrompt ?? 'You are the Dungeon Master.',
    maxTokens: 8192,
    temperature: 0.9,
    provider: 'openrouter',
    requestType: 'user',
    sessionId: NUMBERS_OFF_SESSION_ID,
    metrics: assembled.metrics ?? { total: 100, history: 30, player_input: 70 },
  };
}
