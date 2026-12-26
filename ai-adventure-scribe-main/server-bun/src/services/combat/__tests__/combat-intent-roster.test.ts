import { describe, expect, it, mock } from 'bun:test';

const campaignChunks = { table: 'campaign_chunks' };
const dialogueHistory = { table: 'dialogue_history' };
const npcs = { table: 'npcs' };
let bestiary: unknown[] = [];
let declinedKeys: string[] = [];
let dmMessages: unknown[] = [];
let campaignNpcs = [{ name: 'Campaign NPC', id: 'npc-1' }];

mock.module('../../../../../db/client.js', () => ({
  db: {
    select: () => ({
      from: (table: unknown) => ({
        where: () => {
          const rows = Promise.resolve(rowsOf(table));
          return Object.assign(rows, { orderBy: () => ({ limit: async () => rows }) });
        },
      }),
    }),
  },
}));
const rowsOf = (table: unknown): unknown[] =>
  table === npcs
    ? campaignNpcs
    : table === dialogueHistory
      ? dmMessages
      : [
          {
            entityName: 'Asset NPC',
            metadata: { slug: 'asset-npc', monster_id: 'srd:bandit' },
          },
          ...bestiary,
        ];
mock.module('../../../../../db/schema/index.js', () => ({
  campaignChunks,
  dialogueHistory,
  npcs,
}));
mock.module('drizzle-orm', () => ({
  desc: (value: unknown) => value,
  and: (...conditions: unknown[]) => conditions,
  eq: (left: unknown, right: unknown) => [left, right],
  inArray: (left: unknown, right: unknown) => [left, right],
  isNotNull: (value: unknown) => value,
}));
let sessionLoadFails = false;
mock.module('../../session-service.js', () => ({
  SessionService: {
    getSessionById: async () =>
      sessionLoadFails
        ? Promise.reject(new Error('session store down'))
        : { campaignId: 'campaign-1', starterCampaignId: 'starter-1' },
  },
}));
mock.module('../../narrative/narrative-ledger-service.js', () => ({
  NarrativeLedgerService: {
    currentFacts: async () => ledgerFacts,
  },
}));
mock.module('../tactical-map-store.js', () => ({
  loadActiveTacticalMap: async () => ({
    entities: [
      {
        id: 'tactical-1',
        slug: 'orc-brute',
        name: 'Orc Brute',
        type: 'monster',
      },
    ],
  }),
}));

mock.module('../pending-combat-entry.js', () => ({
  readEverDeclinedActorKeys: async () => declinedKeys,
}));

let ledgerFacts: unknown[] = [
  { subjectName: 'professor emil darkwater', value: { state: 'watching' } },
];

const { loadCombatIntentActorRoster, loadCombatIntentRoster } =
  await import('../combat-intent-roster.js');

describe('loadCombatIntentActorRoster', () => {
  it('combines ledger NPC facts, campaign assets, and tactical entities per request', async () => {
    const roster = await loadCombatIntentActorRoster('session-1', 'user-1');

    expect(roster).toEqual([
      { name: 'Professor Emil Darkwater', source: 'ledger' },
      { name: 'Orc Brute', actorSlug: 'orc-brute', source: 'map' },
      { name: 'Campaign NPC', actorSlug: 'npc-1', source: 'campaign' },
      {
        name: 'Asset NPC',
        actorSlug: 'asset-npc',
        monsterId: 'srd:bandit',
        source: 'campaign',
      },
    ]);
  });

  it("lists the adventure's monsters, and the creatures of declined fights (#2383)", async () => {
    bestiary = [
      { entityName: 'Glass Prowler', metadata: {}, type: 'monster' },
      // Also in the cast: a person.
      { entityName: 'Asset NPC', metadata: {}, type: 'monster' },
      { entityName: 'Bloomhouse Blade', metadata: {}, type: 'monster' },
    ];
    declinedKeys = ['glass prowler', 'goblin|hostile creature'];
    try {
      const { actors } = await loadCombatIntentRoster('session-1', 'user-1');
      expect(actors.slice(3)).toEqual([
        {
          name: 'Asset NPC',
          actorSlug: 'asset-npc',
          monsterId: 'srd:bandit',
          source: 'campaign',
        },
        { name: 'Glass Prowler', source: 'campaign', kind: true, declined: true },
        { name: 'Bloomhouse Blade', source: 'campaign', kind: true },
        { name: 'Goblin', source: 'ledger', declined: true },
      ]);

      // The DM-side detector takes one word of a name, so an unmet monster is not on its list.
      const names = async () =>
        (await loadCombatIntentActorRoster('session-1', 'user-1')).slice(4).map(({ name }) => name);
      dmMessages = [{ text: 'A rusty blade lies on the table.' }];
      expect(await names()).toEqual(['Glass Prowler', 'Goblin']);
      dmMessages = [{ text: 'The Bloomhouse Blade hums.' }];
      expect(await names()).toEqual(['Glass Prowler', 'Bloomhouse Blade', 'Goblin']);
    } finally {
      bestiary = [];
      declinedKeys = [];
      dmMessages = [];
    }
  });

  it('returns an empty roster, not an error, when the session cannot be loaded (fail closed)', async () => {
    sessionLoadFails = true;
    try {
      expect(await loadCombatIntentActorRoster('session-1', 'user-1')).toEqual([]);
    } finally {
      sessionLoadFails = false;
    }
  });

  /**
   * #1595: the dead filter removes a ledger-dead creature from the live roster, and the loader
   * returns that name so a declared attack on it can be refused in words.
   */
  it('returns the names the dead filter removed, and leaves them off the live roster', async () => {
    ledgerFacts = [
      { subjectName: 'professor emil darkwater', value: { state: 'watching' } },
      { subjectName: 'dutch pellam', predicate: 'status', value: { state: 'dead' } },
      { subjectName: 'knife cook', predicate: 'status', value: { state: 'dead' } },
    ];
    // #2373: the adventure's cast says that he is one person, and nobody else says so.
    campaignNpcs = [...campaignNpcs, { name: 'Dutch Pellam', id: 'npc-2' }];
    try {
      const roster = await loadCombatIntentRoster('session-1', 'user-1');
      expect(roster.deadNames).toEqual(['Dutch Pellam']);
      expect(roster.deadExcludedCount).toBe(1);
      expect(roster.actors.map((actor) => actor.name)).not.toContain('Dutch Pellam');
      expect(roster.actors.map((actor) => actor.name)).toContain('Professor Emil Darkwater');
      // A kind can come again: it stays on the roster, marked.
      expect(roster.actors).toContainEqual({
        name: 'Knife Cook',
        source: 'ledger',
        fallen: true,
      });
    } finally {
      campaignNpcs = campaignNpcs.slice(0, 1);
      ledgerFacts = [{ subjectName: 'professor emil darkwater', value: { state: 'watching' } }];
    }
  });
});
