/**
 * Every REST route that takes an id, called by a user who does not own it.
 *
 * Anna owns a playthrough with a live fight. Bert calls each route with Anna's ids: the answer is
 * 404 (or 401/403), it holds no text of Anna, and no row of Anna changes. The route list comes from
 * the real app, and a body comes from the route's own schema. So a new route that uses the id names
 * of `idFor` is covered without an edit, and one with another id name fails until `idFor` or
 * NOT_AN_OWNED_ROW names it. A route with no body schema shows only the ids in its path. A route
 * that rightly answers something else is named in OTHER_ANSWER with the reason.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, expect, it, mock } from 'bun:test';
import postgres from 'postgres';

import { IR_VOICES } from '../../../../../shared/npc-voices.js';
import {
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDbUrl,
} from '../../../services/__tests__/fixtures/real-db.js';

if (hasRealDb) {
  process.env.DATABASE_URL ??= process.env.TEST_DATABASE_URL;
  process.env.CORS_ORIGIN ??= 'http://localhost:5173';
  process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';
  process.env.PORT ??= '8888';
  process.env.SUPABASE_URL ??= 'http://127.0.0.1:9';
  process.env.SUPABASE_ANON_KEY ??= 'test';
  process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'test';
  process.env.SUPABASE_SERVICE_KEY ??= 'test';
  process.env.RESEND_API_KEY ??= 're_test';
  process.env.STRIPE_SECRET_KEY ??= 'sk_test_x';
  process.env.STRIPE_WEBHOOK_SECRET ??= 'whsec_x';
  process.env.OPENROUTER_API_KEY = 'test-openrouter-key';
  process.env.GOOGLE_GEMINI_API_KEY = 'test-google-key';
  process.env.COMPANIONS_ENABLED = 'true';
  for (const bucket of ['LLM', 'IMAGES', 'VOICE', 'DEFAULT', 'DM_ACTIONS'])
    for (const scope of ['IP', 'USER']) process.env[`RATE_LIMIT_${bucket}_${scope}_PRO`] = '100000';
}

const run = randomUUID().slice(0, 8);
const USERS: Record<string, string> = { A: `walk-anna-${run}`, B: `walk-bert-${run}` };
const MARK = `ANNASTEXT${run}`;
const NPC_VOICE = Object.keys(IR_VOICES).find((id) => id !== 'narrator')!;
const realWorkos = await importWithRealDb(() => import('../../../services/workos.js'));
mock.module('../../../services/workos.js', () => ({
  ...realWorkos,
  verifyWorkOSToken: async (token: string) =>
    USERS[token] ? { userId: USERS[token], email: `${token}-${run}@example.test` } : null,
}));

type AppRoute = { method: string; path: string; hooks?: { body?: any; query?: any } };
type App = { routes: AppRoute[]; modules: Promise<unknown>; handle(r: Request): Promise<Response> };
const app = await importWithRealDb(async () => {
  const { createApp } = await import('../../../app.js');
  const made = createApp() as unknown as App;
  await made.modules;
  return made;
});
let db: ReturnType<typeof postgres>;

type Ids = Record<string, string>;
type Reply = { status: number; text: string; json: any };
async function call(who: string, method: string, path: string, body?: unknown): Promise<Reply> {
  const response = await app.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: { authorization: `Bearer ${who}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const text = await response.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Not JSON: the caller reads the text.
  }
  return { status: response.status, text, json };
}

async function seed(who: string, tag: string): Promise<Ids> {
  const must = async (
    m: string,
    p: string,
    b?: unknown,
    pick = (j: any) => j?.id,
  ): Promise<string> => {
    const r = await call(who, m, p, b);
    const id = r.status < 300 ? pick(r.json) : undefined;
    if (!id) throw new Error(`seed ${m} ${p}: ${r.status} ${r.text.slice(0, 200)}`);
    return id;
  };
  await db`INSERT INTO users (id,email,plan) VALUES (${USERS[who]!}, ${`${who}-${run}@x.test`}, 'pro') ON CONFLICT (id) DO UPDATE SET plan='pro'`;
  const hero = (n: string) => ({
    name: `${tag} ${n}`,
    race: 'Human',
    class: 'Paladin',
    level: 4,
    description: tag,
    session_notes: tag,
    stats: {
      strength: 15,
      dexterity: 14,
      constitution: 13,
      intelligence: 12,
      wisdom: 10,
      charisma: 8,
    },
    equipment: [{ item_name: 'Longsword', item_type: 'equipment' }],
  });
  const i: Ids = {};
  i.user = USERS[who]!;
  i.campaign = await must('POST', '/v1/campaigns/', { name: `${tag} camp`, description: tag });
  i.character = await must('POST', '/v1/characters/', hero('hero'));
  i.companionChar = await must('POST', '/v1/characters/', hero('friend'));
  i.session = await must('POST', '/v1/sessions/', {
    campaign_id: i.campaign,
    character_id: i.character,
    summary: tag,
  });
  const sid = i.session;
  i.message = await must(
    'POST',
    `/v1/sessions/${sid}/messages`,
    { id: randomUUID(), speaker_type: 'player', message: `${tag} hello` },
    (j) => j?.messages?.[0]?.id,
  );
  i.companion = await must(
    'POST',
    `/v1/sessions/${sid}/companions`,
    { character_id: i.companionChar },
    (j) => j?.id ?? j?.companion?.id,
  );
  i.memory = await must(
    'POST',
    '/v1/memories/',
    { session_id: sid, type: 'npc', content: `${tag} memory` },
    (j) => j?.[0]?.id ?? j?.id,
  );
  await must(
    'POST',
    '/v1/narrative-facts/',
    {
      session_id: sid,
      subject_type: 'npc',
      subject_name: `${tag} Bob`,
      predicate: 'status',
      value: 'alive',
    },
    () => 'ok',
  );
  i.quest = await must(
    'POST',
    '/v1/quests',
    { campaign_id: i.campaign, title: `${tag} quest` },
    (j) => j?.id ?? j?.quest?.id,
  );
  i.npc = await must('POST', '/v1/world-builder/npcs', {
    campaign_id: i.campaign,
    name: `${tag} npc`,
  });
  i.location = await must('POST', '/v1/world-builder/locations', {
    campaign_id: i.campaign,
    name: `${tag} place`,
  });
  const [vm] =
    await db`INSERT INTO character_voice_mappings (session_id,character_name,voice_id) VALUES (${sid},${`${tag} v`},'v1') RETURNING id`;
  i.voiceMapping = vm!.id;
  i.item = await must(
    'POST',
    `/v1/characters/${i.character}/inventory`,
    {
      name: `${tag} potion`,
      itemType: 'consumable',
      quantity: 50,
      description: tag,
      requiresAttunement: true,
    },
    (j) => j?.id ?? j?.item?.id,
  );
  await must(
    'PUT',
    `/v1/characters/${i.character}/voice-profile`,
    { voice_style: tag },
    () => 'ok',
  );
  await must(
    'POST',
    `/v1/combat/characters/${i.character}/attacks`,
    { name: `${tag} axe`, damageDice: '1d8', damageType: 'slashing', attackBonus: 3 },
    () => 'ok',
  );
  const sc = await call(who, 'POST', '/api/trpc/scenes.create', {
    name: `${tag} scene`,
    campaignId: i.campaign,
  });
  expect(sc.status).toBe(200);
  i.scene = sc.json.result.data.id;
  const [layer] = await db`SELECT id FROM scene_layers WHERE scene_id=${i.scene} LIMIT 1`;
  i.layer = layer!.id;
  // Rows with no simple create route.
  const [ch] =
    await db`INSERT INTO session_chronicles (session_id,user_id,status,chronicle_text,chapter_title,previously_on,share_token,share_enabled)
    VALUES (${sid},${i.user},'ready',${tag},${tag},${tag},${`${tag}token`},false) RETURNING id`;
  i.chronicle = ch!.id;
  await db`INSERT INTO campaign_journal_entries (campaign_id,session_id,entry_type,handout_mode,title,body) VALUES (${i.campaign},${sid},'handout','improvised',${tag},${tag})`;
  await db`INSERT INTO session_trackers (session_id,name,value,"limit") VALUES (${sid},${tag},1,6)`;
  await db`INSERT INTO rest_events (character_id,session_id,rest_type,notes) VALUES (${i.character},${sid},'short',${tag})`;
  await db`INSERT INTO session_config (session_id,config_key,config_value) VALUES (${sid},${tag},${db.json({ v: tag })})`;
  // A live fight on the board.
  const en = await call(who, 'POST', `/v1/combat/sessions/${sid}/enter`, {
    player: { characterId: i.character, name: `${tag} hero`, initiativeModifier: 2 },
    combatants: [{ name: 'Goblin', monsterId: 'goblin', count: 1 }],
    sceneSpec: {
      environment: 'forest_clearing',
      size: 'small',
      enemyPlacement: 'guarding',
      sceneDescription: tag,
    },
    playerInitiativeRoll: 20,
  });
  expect(en.status).toBeLessThan(300);
  const [enc] = await db`SELECT id FROM combat_encounters WHERE session_id=${sid} LIMIT 1`;
  i.encounter = enc!.id;
  const [part] =
    await db`SELECT id FROM combat_participants WHERE encounter_id=${i.encounter} AND character_id=${i.character} LIMIT 1`;
  i.participant = part!.id;
  const [foe] =
    await db`SELECT id FROM combat_participants WHERE encounter_id=${i.encounter} AND character_id IS NULL LIMIT 1`;
  i.foe = foe!.id;
  const [lib] = await db`SELECT id FROM conditions_library LIMIT 1`;
  const [c] =
    await db`INSERT INTO combat_participant_conditions (participant_id,condition_id,duration_type,applied_at_round,source_description,save_dc,save_ability)
    VALUES (${i.participant},${lib!.id},'rounds',1,${tag},10,'wisdom') RETURNING id`;
  i.condition = c!.id;
  const [board] = await db`SELECT state FROM tactical_maps WHERE session_id=${sid} LIMIT 1`;
  const ents = (board?.state as any)?.entities ?? [];
  const keys: string[] = Array.isArray(ents) ? ents.map((e: any) => e.id) : Object.keys(ents);
  i.entity = String(keys[0] ?? 'pc');
  i.entity2 = String(keys[1] ?? 'goblin');
  const [f] =
    await db`SELECT id FROM class_features_library WHERE class_name='Paladin' AND subclass_name IS NULL LIMIT 1`;
  i.feature = f?.id ?? randomUUID();
  const [sp] = await db`SELECT id FROM spells LIMIT 1`;
  i.spell = sp?.id ?? randomUUID();
  return i;
}

/** A path parameter or a body/query field name -> the id it takes. */
function idFor(name: string, prefix: string): string | null {
  const n = name.replace(/_/g, '').toLowerCase();
  if (n === 'id') {
    if (prefix.startsWith('/v1/campaigns')) return 'campaign';
    if (/\/characters\//.test(prefix)) return 'character';
    if (prefix.startsWith('/v1/sessions')) return 'session';
    if (prefix.startsWith('/v1/memories')) return 'memory';
    if (prefix.startsWith('/v1/chronicles')) return 'chronicle';
    if (prefix.startsWith('/v1/npcs')) return 'npc';
    if (prefix.startsWith('/v1/voice-mappings')) return 'voiceMapping';
    if (prefix.startsWith('/v1/images')) return 'message';
    return null;
  }
  const map: Record<string, string> = {
    sessionid: 'session',
    campaignid: 'campaign',
    characterid: prefix.endsWith('/companions') ? 'companionChar' : 'character',
    character: 'character',
    targetcharacterid: 'companionChar',
    encounterid: 'encounter',
    participantid: 'participant',
    actorid: 'participant',
    targetids: 'foe',
    sourceparticipantid: 'foe',
    conditionid: 'condition',
    itemid: 'item',
    companionid: 'companion',
    entityid: 'entity',
    fromid: 'entity',
    toid: 'entity2',
    featureid: 'feature',
    spellid: 'spell',
    locationid: 'location',
    npcid: 'npc',
    messageid: 'message',
  };
  return map[n] ?? null;
}
const SHARED = new Set(['feature', 'spell']); // reference rows, the same for everybody

type Pick = (kind: string) => string;
/** Optional fields that make an update a real one. */
const KEEP = new Set([
  'name',
  'description',
  'summary',
  'content',
  'importance',
  'quantity',
  'voice_style',
  'strength',
  'currentHp',
  'session_state',
  'combatants',
  'count',
]);

/** A valid body from the route's own schema. `pick` gives the id for each id field, in order. */
function sample(schema: any, name: string, prefix: string, pick: Pick): any {
  if (!schema) return undefined;
  if (schema.anyOf) {
    const one = schema.anyOf.find((s: any) => s.type !== 'null') ?? schema.anyOf[0];
    return sample(one, name, prefix, pick);
  }
  if (schema.const !== undefined) return schema.const;
  if (schema.type === 'object' && schema.properties) {
    const out: any = {};
    for (const [k, v] of Object.entries<any>(schema.properties)) {
      const needed = (schema.required ?? []).includes(k);
      if (needed || (k !== 'id' && idFor(k, prefix) !== null) || KEEP.has(k))
        out[k] = sample(v, k, prefix, pick);
    }
    return out;
  }
  if (schema.type === 'array')
    return schema.items ? [sample(schema.items, name, prefix, pick)] : [];
  const kind = idFor(name, prefix);
  if (kind && (schema.type === 'string' || !schema.type)) return pick(kind);
  if (schema.type === 'string') {
    if (schema.format === 'integer') return 1;
    if (schema.format === 'email') return 'nobody@x.test';
    if (schema.format === 'uuid' || schema.pattern?.includes('{8}')) return randomUUID();
    return /url/i.test(name) ? 'https://x.test/a.png' : 'probe';
  }
  if (schema.type === 'integer' || schema.type === 'number')
    return Math.max(schema.minimum ?? 1, 1);
  if (schema.type === 'boolean') return true;
  return {};
}

/** Bodies that the schema does not describe. */
const BODY: Record<string, (p: Pick) => any> = {
  'POST /v1/combat/:encounterId/conditions/apply': (p) => ({
    participantId: p('participant'),
    conditionName: 'Prone',
    durationType: 'rounds',
    durationValue: 2,
  }),
  'POST /v1/combat/:encounterId/conditions/:conditionId/save': () => ({ saveRoll: 20, roll: 20 }),
  'POST /v1/combat/:encounterId/spell-attack': (p) => ({
    casterId: p('participant'),
    targetIds: [p('foe')],
    spellName: 'Fire Bolt',
    expectedVersion: 1,
    damageDice: '1d10',
    damageType: 'fire',
  }),
  'POST /v1/combat/:encounterId/intent': (p) => ({
    intent: { type: 'dodge', actorId: p('participant') },
    source: 'player',
  }),
  'POST /v1/combat/:encounterId/end': () => ({ reason: 'dm_ended_scene' }),
  'POST /v1/combat/sessions/:sessionId/start': (p) => ({
    participants: [
      {
        name: 'x',
        participantType: 'player',
        characterId: p('character'),
        initiativeModifier: 1,
      },
    ],
  }),
  'POST /v1/combat/characters/:characterId/attacks': () => ({
    name: 'x',
    damageDice: '1d8',
    damageType: 'fire',
    attackBonus: 1,
  }),
  'POST /v1/combat/encounters/:encounterId/persistence': (p) => ({
    participants: [{ id: p('participant'), currentHp: 1 }],
  }),
  'POST /v1/ws/ticket': (p) => ({ sessionId: p('session') }),
  'POST /v1/telemetry/client-failure': (p) => ({
    event: 'x',
    kind: 'x',
    sessionId: p('session'),
    session_id: p('session'),
  }),
  'POST /v1/llm/generate': (p) => ({
    prompt: 'Go on.',
    combatEntry: {
      sessionId: p('session'),
      player: { characterId: p('character'), name: 'x', initiativeModifier: 0 },
    },
  }),
  'POST /v1/sessions/:id/tactical-map/dm-actions': (p) => ({
    actions: [{ type: 'move', entityId: p('entity'), to: { x: 1, y: 1 } }],
  }),
  'POST /v1/sessions/:id/handout-actions': () => ({
    actions: [{ type: 'give', mode: 'improvised', key: null, title: 'x', body: 'x', giver: null }],
  }),
  'POST /v1/characters/:id/level-choices': () => ({ kind: 'spells', level: 1, spellIds: ['x'] }),
  'PATCH /v1/npcs/:id/voice': () => ({ voice_id: NPC_VOICE }),
  'PATCH /v1/combat/participants/:participantId/status': () => ({ currentHp: 1, tempHp: 1 }),
  'POST /v1/encounters/telemetry': (p) => ({
    sessionId: p('session'),
    difficulty: 'easy',
    resourcesUsedEst: 0.5,
  }),
  'POST /v1/sessions/:id/lethal-act': () => ({ text: 'I drink the poison.' }),
};

/** Routes that take an id and do not answer 404 to a stranger. */
const OTHER_ANSWER: Record<string, string> = {
  'GET /v1/characters/': 'a list of the caller, filtered',
  'GET /v1/characters/:id/attuned': 'an empty list',
  'GET /v1/characters/:id/usage-history': 'an empty list',
  'GET /v1/sessions/': 'a list of the caller, filtered',
  'GET /v1/sessions/resumable': 'a list of the caller, filtered',
  'POST /v1/characters/:id/attune/:itemId': 'refused with 400, Item not found',
  'POST /v1/characters/:id/inventory/:itemId/equip': 'refused with 400, Item not found',
  'GET /v1/quests': 'a list of the caller, filtered',
  'POST /v1/images/generate': 'the session id is only a label on the usage row',
  'POST /v1/ai-proxy/voice/:voiceId': 'the session id is only a label on the usage row',
  'POST /v1/combat/sessions/:sessionId/declared-attack': 'reads the text; loads nothing',
  'POST /v1/combat/sessions/:sessionId/start': 'retired, 410',
  'POST /v1/combat/encounters/:encounterId/persistence': 'retired, 410',
  'POST /v1/telemetry/client-failure': 'a log line',
  'POST /v1/telemetry/character-creation-flow': 'a log line',
  'POST /v1/feedback/': 'the id is stored as text',
  'POST /v1/ws/ticket': 'the owner is checked when the socket opens',
};
/** Names that `idFor` does not know, with the reason why they reach no row of another player. */
const NOT_AN_OWNED_ROW: Record<string, string> = {
  className: 'a class of the rules',
  dmReplyId: 'read inside the session of the path',
  hero_id: 'a shipped hero',
  model_id: 'a model of the voice provider',
  monsterId: 'a monster of the rules',
  priceId: 'our price at the payment provider',
  rollRequestId: 'read inside the session of the turn',
  speaker_id: 'a label on a message of the session of the path',
  spellIds: 'spells of the rules',
  starter_campaign_id: 'a shipped campaign',
  starter_template_id: 'a shipped hero',
  voiceId: 'a voice of the provider',
  voice_id: 'a voice of the provider',
};
/** Content that is the same for everybody; writing to the blog needs an admin. */
const PUBLIC_CONTENT =
  /^\/(v1\/)?(blog|spells|class-features\/subclasses|personality|public)\/|^\/chronicle\//;
const ID_NAME = /^id$|_ids?$|Ids?$/;

/** The names of the id fields of a schema, at any depth. */
function idNames(schema: any): string[] {
  if (!schema || typeof schema !== 'object') return [];
  return [
    ...Object.entries<any>(schema.properties ?? {}).flatMap(([name, field]) => [
      ...(ID_NAME.test(name) ? [name] : []),
      ...idNames(field),
    ]),
    ...(schema.anyOf ?? []).flatMap(idNames),
    ...idNames(schema.items),
  ];
}
const NO_USER_ID = /\/auth\/|billing\/webhook|internal\//;

describeWithDb('a stranger gets nothing from any route that takes an id', () => {
  let anna: Ids;
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    db = postgres(realDbUrl, { max: 2, onnotice: () => {} });
    globalThis.fetch = (async () => new Response('{}', { status: 500 })) as unknown as typeof fetch;
    anna = await seed('A', MARK);
    await seed('B', `BERTSTEXT${run}`);
  }, 30_000);
  afterAll(async () => {
    globalThis.fetch = realFetch;
    for (const userId of Object.values(USERS)) {
      await db`DELETE FROM combat_encounters WHERE session_id IN (
        SELECT id FROM game_sessions WHERE campaign_id IN (
          SELECT id FROM campaigns WHERE user_id = ${userId}))`;
      await db`DELETE FROM campaigns WHERE user_id = ${userId}`;
      await db`DELETE FROM characters WHERE user_id = ${userId}`;
      await db`DELETE FROM feedback WHERE user_id = ${userId}`;
      await db`DELETE FROM ai_usage WHERE user_id = ${userId}`;
      await db`DELETE FROM users WHERE id = ${userId}`;
    }
    await db.end({ timeout: 5 });
  }, 30_000);

  /** One hash for each table, over the rows that hold an id or text of Anna (not Bert's report). */
  const rowsOfAnna = async (needle: string): Promise<Record<string, string>> => {
    const tables = await db`
      SELECT table_name AS t FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
        AND table_name NOT IN ('spells', 'class_spells', 'feedback')`;
    const each = tables.map(
      ({ t }) => `SELECT '${t}' AS t, md5(string_agg(x::text, '|' ORDER BY x::text)) AS h
                  FROM public."${t}" x WHERE x::text ~ '${needle}'`,
    );
    const rows = await db.unsafe(each.join(' UNION ALL '));
    return Object.fromEntries(rows.filter((row) => row.h).map((row) => [row.t, row.h]));
  };

  it('knows each id name that a route takes', () => {
    const unknown = new Set<string>();
    for (const { method, path, hooks } of app.routes) {
      if (!/^(GET|POST|PUT|PATCH|DELETE)$/.test(method) || PUBLIC_CONTENT.test(path)) continue;
      if (NO_USER_ID.test(`${method} ${path}`)) continue;
      const params = [...path.matchAll(/:(\w+)/g)].map((match) => match[1]!);
      for (const name of [...params, ...idNames(hooks?.query), ...idNames(hooks?.body)]) {
        if (idFor(name, path) === null && !(name in NOT_AN_OWNED_ROW)) {
          unknown.add(`${method} ${path} ${name}`);
        }
      }
    }
    expect([...unknown]).toEqual([]);
  });

  it('answers 404 to each of them, and changes no row', async () => {
    const own = Object.entries(anna)
      .filter(([kind, id]) => !SHARED.has(kind) && id.length > 20)
      .map(([, id]) => id);
    await Bun.sleep(300);
    const before = await rowsOfAnna([MARK, ...own].join('|'));

    const wrong: string[] = [];
    const walked = new Set<string>();
    for (const route of app.routes) {
      const key = `${route.method} ${route.path}`;
      if (walked.has(key) || !/^(GET|POST|PUT|PATCH|DELETE)$/.test(route.method)) continue;
      if (NO_USER_ID.test(key)) continue;
      let ids = 0;
      const pick: Pick = (kind) => {
        if (!SHARED.has(kind)) ids += 1;
        return anna[kind]!;
      };
      const path = route.path.replace(/:(\w+)/g, (_all, name: string) => {
        const kind = idFor(name, route.path);
        return kind ? encodeURIComponent(pick(kind)) : 'x';
      });
      const query = new URLSearchParams();
      for (const [name, schema] of Object.entries<any>(route.hooks?.query?.properties ?? {})) {
        if (idFor(name, route.path) || route.hooks?.query.required?.includes(name))
          query.set(name, String(sample(schema, name, route.path, pick)));
      }
      if (key === 'GET /v1/encounters/adjustment') query.set('difficulty', 'easy');
      if (key === 'GET /v1/quests') query.set('campaign_id', pick('campaign'));
      const body =
        route.method === 'GET'
          ? undefined
          : (BODY[key]?.(pick) ?? sample(route.hooks?.body, '', route.path, pick) ?? {});
      if (ids === 0) continue;
      walked.add(key);

      const answer = await call('B', route.method, path + (query.size ? `?${query}` : ''), body);
      const sent = path + JSON.stringify(body ?? '');
      if ([MARK, ...own].some((s) => answer.text.includes(s) && !sent.includes(s)))
        wrong.push(`${key}: the answer holds a value of the owner`);
      if (!(key in OTHER_ANSWER) && ![401, 403, 404].includes(answer.status))
        wrong.push(`${key}: ${answer.status} ${answer.text.slice(0, 120)}`);
    }
    await Bun.sleep(300);

    expect(wrong).toEqual([]);
    expect(await rowsOfAnna([MARK, ...own].join('|'))).toEqual(before);
    // The list is the real one: a change of the router's shape must not empty this test.
    expect(walked.size).toBeGreaterThan(140);
    expect(Object.keys(OTHER_ANSWER).filter((key) => !walked.has(key))).toEqual([]);

    // The ids are real: the owner gets an answer on the same reads.
    for (const path of [
      `/v1/sessions/${anna.session}`,
      `/v1/characters/${anna.character}`,
      `/v1/campaigns/${anna.campaign}`,
      `/v1/memories/${anna.memory}`,
      `/v1/combat/${anna.encounter}/status`,
      `/v1/combat/participants/${anna.participant}/conditions`,
      `/v1/sessions/${anna.session}/tactical-map`,
    ])
      expect([path, (await call('A', 'GET', path)).status]).toEqual([path, 200]);
  }, 60_000);
});
