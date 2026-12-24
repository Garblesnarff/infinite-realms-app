/**
 * Run M10 (#2438): the PC "The Apprentice" fought an enemy the engine seated as "Apprentice".
 * The popup asked "Strike at Apprentice?", the initiative line said "Apprentice: 17 + 0", and
 * the move line read "Apprentice moved 30 ft toward The Apprentice".
 *
 * Both fixtures follow their real producers. The pending entry comes from `detectCombatEntry`
 * and the seats from `buildEntryParticipants`, so the names that reach `startCombat` are the
 * ones the entry route sends, including the `Hostile Creature` label the gate falls back to
 * when the only creature the reply references is the player. The envelope is the shape
 * `applyCombatEntryGate` parses (`combat_transition: 'start'`, an empty `combatants`, the DM's
 * prose in `text`). The second test replays a stale `/enter` body that still carries the
 * collided name, which only the seating service can stop.
 *
 * Real database: the name is chosen inside `CombatEncounterService.startCombat` and stored on
 * the participant row, and the seating line is built from the rows it returns.
 *
 * Requires TEST_DATABASE_URL or DATABASE_URL — see fixtures/real-db.ts. Refuses every target
 * except the dedicated CI Postgres at 127.0.0.1:55432 because it deletes stale fixtures first.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from 'bun:test';
import { eq, like } from 'drizzle-orm';

import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  realDbUrl,
  testId,
} from './fixtures/real-db.js';
import {
  campaignChunks,
  campaigns,
  characterStats,
  characters,
  combatEncounters,
  combatParticipants,
  gameSessions,
  starterCampaigns,
} from '../../../../db/schema/index';

import type { CombatEntryResponse } from '../combat/combat-entry-gate.js';

const DEDICATED_REAL_DB_HOST = '127.0.0.1';
const DEDICATED_REAL_DB_PORT = '55432';
const FIXTURE_OWNER_PREFIX = 'combat-seat-player-name-user-';

function assertSafeDatabase(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(
      '[combat-seat-player-name] refusing real-DB fixtures: invalid URL; use the dedicated Postgres at 127.0.0.1:55432',
    );
  }
  const isPostgres = parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:';
  if (
    !isPostgres ||
    parsed.hostname !== DEDICATED_REAL_DB_HOST ||
    parsed.port !== DEDICATED_REAL_DB_PORT
  ) {
    const target = parsed.hostname ? `${parsed.hostname}:${parsed.port || '(default)'}` : 'unknown';
    throw new Error(
      `[combat-seat-player-name] refusing real-DB fixtures against ${target}; use the dedicated Postgres at 127.0.0.1:55432`,
    );
  }
}

if (hasRealDb) assertSafeDatabase(realDbUrl);

if (!hasRealDb) {
  console.warn(
    '[combat-seat-player-name] SKIPPED: set TEST_DATABASE_URL to the dedicated Postgres at 127.0.0.1:55432 to run these.',
  );
}

// The seating log line (#1102) is observed the way monster-attacks observes its profile
// lines: the logger module is stubbed before the service loads, and payloads are collected
// by message. Every export is stubbed: a missing child logger is a hard import error in
// some unrelated file. No other test in this file asserts logs, so swallowing them here
// changes no existing expectation.
type SeatedLogPayload = Record<string, unknown>;
const seatedLogs: SeatedLogPayload[] = [];
const recordSeatedLog = (payload: SeatedLogPayload): void => {
  if (payload.msg === 'COMBAT_PARTICIPANT_SEATED') seatedLogs.push(payload);
};
const logStub = () => ({
  info: mock(recordSeatedLog),
  warn: mock(() => {}),
  error: mock(() => {}),
  debug: mock(() => {}),
  child: () => logStub(),
});
mock.module('../../lib/logger.js', () => ({
  logger: logStub(),
  combatLogger: logStub(),
  spellLogger: logStub(),
  progressionLogger: logStub(),
  errorLogSerializers: {},
}));

const { CombatEncounterService } = await importWithRealDb(
  () => import('../combat/combat-encounter-service.js'),
);
const { buildCombatSeatingTranscript, buildEntryParticipants, detectCombatEntry } =
  await importWithRealDb(() => import('../combat/combat-entry-gate.js'));
const { loadSessionEncounterContext } = await importWithRealDb(
  () => import('../combat/combat-entry-campaign-index.js'),
);
const { clearCampaignMonsterCache } = await importWithRealDb(
  () => import('../combat/campaign-monster-resolution.js'),
);

const PLAYER_NAME = 'The Apprentice';
const NARRATION =
  'You push past the shelves toward the vibration. The Bitter End Mercenary, a scarred sellsword, ' +
  'is ten feet away, blocked by a pillar, his blade low.';

describeWithDb('a seated enemy never takes the player character name (#2438)', () => {
  const db = hasRealDb ? realDb() : (null as never);
  const userId = testId(FIXTURE_OWNER_PREFIX);
  const encounterIds: string[] = [];

  const starterCampaignId = testId('seat-bible');
  let campaignId: string;
  let characterId: string;
  const sessionIds: string[] = [];

  const player = () => ({ characterId, name: PLAYER_NAME, initiativeModifier: 1 });

  beforeAll(async () => {
    await db.delete(characters).where(like(characters.userId, `${FIXTURE_OWNER_PREFIX}%`));
    await db.delete(campaigns).where(like(campaigns.userId, `${FIXTURE_OWNER_PREFIX}%`));

    [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('seat-player-name-campaign') })
      .returning({ id: campaigns.id });
    [{ id: characterId }] = await db
      .insert(characters)
      .values({ userId, campaignId, name: PLAYER_NAME, class: 'Wizard', level: 1 })
      .returning({ id: characters.id });
    await db.insert(characterStats).values({
      characterId,
      dexterity: 12,
      armorClass: 11,
      maxHitPoints: 7,
      currentHitPoints: 7,
      speed: 30,
    });
  });

  afterAll(async () => {
    if (!hasRealDb) return;
    try {
      await db.delete(campaignChunks).where(eq(campaignChunks.campaignId, starterCampaignId));
      await db.delete(starterCampaigns).where(eq(starterCampaigns.id, starterCampaignId));
      for (const id of encounterIds) {
        await db.delete(combatParticipants).where(eq(combatParticipants.encounterId, id));
        await db.delete(combatEncounters).where(eq(combatEncounters.id, id));
      }
      for (const id of sessionIds) await db.delete(gameSessions).where(eq(gameSessions.id, id));
      await db.delete(characters).where(eq(characters.id, characterId));
      await db.delete(campaigns).where(eq(campaigns.id, campaignId));
    } finally {
      await closeRealDb();
    }
  });

  const newSession = async (sessionNumber: number, withBible = false): Promise<string> => {
    const [row] = await db
      .insert(gameSessions)
      .values({
        campaignId,
        characterId,
        sessionNumber,
        status: 'active',
        ...(withBible ? { starterCampaignId } : {}),
      })
      .returning({ id: gameSessions.id });
    sessionIds.push(row.id);
    return row.id;
  };

  const startAndRecord = async (
    id: string,
    participants: Parameters<typeof CombatEncounterService.startCombat>[1],
  ) => {
    const state = await CombatEncounterService.startCombat(id, participants, false, userId);
    encounterIds.push(state.encounter.id);
    return state;
  };

  test('prose entry: the player-name hostile is seated as the creature the DM narrated', async () => {
    const id = await newSession(1);
    // The model referenced the player by a short form of their name and the mercenary only in
    // prose, so the gate derives no hostile of its own.
    const envelope: CombatEntryResponse = {
      text: NARRATION,
      combat_transition: 'start',
      scene_spec: null,
      combatants: [{ monster_id: '', name: 'Apprentice', count: 1 }],
      map_actions: [],
      combat_actions: [],
      roll_requests: [],
    };
    const pending = detectCombatEntry({
      sessionId: id,
      playerName: PLAYER_NAME,
      response: envelope,
    });
    expect(pending?.combatants.map((combatant) => combatant.name)).not.toContain('Apprentice');

    const participants = buildEntryParticipants(player(), pending?.combatants ?? [], {
      sceneDescription: pending?.sceneSpec.sceneDescription,
      source: pending?.trigger,
    });
    const state = await startAndRecord(id, participants as never);

    const hostiles = state.participants.filter((participant) => !participant.characterId);
    expect(hostiles.map((participant) => participant.name)).toEqual(['Bitter End Mercenary']);

    const line = buildCombatSeatingTranscript(state.participants, player(), 10);
    expect(line).toContain('Bitter End Mercenary: ');
    expect(line).not.toMatch(/Initiative — Apprentice:|\. Apprentice:/);
  });

  test('a stale /enter body that still names the hostile "Apprentice" is re-seated from the prose', async () => {
    const id = await newSession(2);
    const participants = buildEntryParticipants(player(), [{ name: 'Apprentice', count: 1 }], {
      sceneDescription: NARRATION,
      source: 'combat_transition',
    });
    const state = await startAndRecord(id, participants as never);

    expect(
      state.participants
        .filter((participant) => !participant.characterId)
        .map((participant) => participant.name),
    ).toEqual(['Bitter End Mercenary']);
    expect(state.participants.find((participant) => participant.characterId)?.name).toBe(
      PLAYER_NAME,
    );
  });

  test('with no creature in the prose the seat is the unnamed creature, never the player', async () => {
    const id = await newSession(3);
    const participants = buildEntryParticipants(player(), [{ name: 'Apprentice', count: 1 }], {
      sceneDescription: 'Combat begins where the characters already stand.',
      source: 'combat_transition',
    });
    const state = await startAndRecord(id, participants as never);

    expect(
      state.participants
        .filter((participant) => !participant.characterId)
        .map((participant) => participant.name),
    ).toEqual(['Unknown creature']);
  });

  // #2083: the live seating path reads the difficulty and the party from the database.
  describe('the solo cap at startCombat (#2083)', () => {
    const three = () =>
      buildEntryParticipants(player(), [{ name: 'Sewer Lurker', count: 3 }], {
        sceneDescription: 'Sewer lurkers close in.',
        source: 'combat_transition',
      });
    const difficulty = (level: string | null) =>
      db.update(campaigns).set({ difficultyLevel: level }).where(eq(campaigns.id, campaignId));
    const seatedEnemies = async (sessionNumber: number) => {
      const state = await startAndRecord(await newSession(sessionNumber), three() as never);
      return state.participants.filter((participant) => !participant.characterId).length;
    };
    afterEach(() => difficulty(null));

    test('a solo hero on Medium fights one of the three the DM declared', async () => {
      await difficulty('Medium');
      expect(await seatedEnemies(20)).toBe(1);
      const context = await loadSessionEncounterContext(sessionIds.at(-1)!, userId);
      expect(context).toMatchObject({ difficulty: 'medium', partySize: 1 });
    });

    test('a solo hero with no difficulty set fights one', async () => {
      expect(await seatedEnemies(21)).toBe(1);
    });

    test('a solo hero on Hard still fights all three', async () => {
      await difficulty('Hard');
      expect(await seatedEnemies(22)).toBe(3);
    });
  });

  describe('the collided seat takes a name of its own (#2444)', () => {
    const hostileNames = (state: Awaited<ReturnType<typeof startAndRecord>>): string[] =>
      state.participants
        .filter((participant) => !participant.characterId)
        .map((participant) => participant.name);
    const staleSeats = (count: number, prose: string) =>
      buildEntryParticipants(player(), [{ name: 'Apprentice', count }], {
        sceneDescription: prose,
        source: 'combat_transition',
      });
    // #2083: a solo hero on easy, medium or unset difficulty fights one of a kind. The two-seat
    // cases are about names, so they run on Hard, which keeps both seats.
    const difficultyIs = async (difficulty: 'hard' | 'medium') => {
      await db
        .update(campaigns)
        .set({ difficultyLevel: difficulty === 'hard' ? 'Hard' : null })
        .where(eq(campaigns.id, campaignId));
      await db
        .update(starterCampaigns)
        .set({ difficulty })
        .where(eq(starterCampaigns.id, starterCampaignId));
    };
    afterEach(() => difficultyIs('medium'));

    beforeAll(async () => {
      await db.insert(starterCampaigns).values({
        id: starterCampaignId,
        slug: starterCampaignId,
        title: 'Seat Name Fixture Bible',
        genre: ['fixture'],
        tone: ['diagnostic'],
        difficulty: 'medium',
        premise: 'A bible that exists only to be seated from.',
      });
      // Chunk shapes follow the lore-keeper's: an NPC bio with a stat block, and one without.
      await db.insert(campaignChunks).values([
        {
          campaignId: starterCampaignId,
          chunkType: 'npc_tier1' as const,
          entityName: 'Captain Sarah Reeves',
          content: [
            '**Captain Sarah Reeves** (Human Fighter) - Stoic, scarred, pragmatic.',
            '*   *HP:* 45, *AC:* 15 (chain shirt).',
            '*   *Attack:* +3 to hit, 1d8 slashing (longsword)',
          ].join('\n'),
        },
        {
          campaignId: starterCampaignId,
          chunkType: 'npc_tier1' as const,
          entityName: 'Quill',
          content:
            '**Quill** (Human Scribe) - Nervous, ink-stained.\n*   **Goal:** Finish the ledger.',
        },
      ]);
      clearCampaignMonsterCache();
    });

    test('the bible NPC the prose names, word for word, is the seat', async () => {
      const id = await newSession(4, true);
      const state = await startAndRecord(
        id,
        staleSeats(1, 'Captain Sarah Reeves levels her pistol at you.') as never,
      );

      expect(hostileNames(state)).toEqual(['Captain Sarah Reeves']);
      // The stat block came with the name: the authored 45 HP (before party scaling), not the
      // generic fallback.
      const [row] = await db
        .select({ profile: combatParticipants.monsterAttack })
        .from(combatParticipants)
        .where(eq(combatParticipants.encounterId, state.encounter.id))
        .then((rows) => rows.filter((candidate) => candidate.profile));
      expect(row?.profile).toMatchObject({
        source: 'authored',
        attacks: [{ attackBonus: 3 }],
        partyScaling: { rawMaxHp: 45 },
      });
    });

    test('two collided seats never share a name, whoever the prose names', async () => {
      await difficultyIs('hard');
      const id = await newSession(5, true);
      const state = await startAndRecord(
        id,
        staleSeats(2, 'Quill hides behind Captain Sarah Reeves, who has already drawn.') as never,
      );

      expect(hostileNames(state).sort()).toEqual(['Captain Sarah Reeves', 'Quill']);
    });

    test('two collided seats with only a generic name in the prose are numbered', async () => {
      await difficultyIs('hard');
      const id = await newSession(6);
      const state = await startAndRecord(id, staleSeats(2, NARRATION) as never);

      expect(hostileNames(state).sort()).toEqual([
        'Bitter End Mercenary 1',
        'Bitter End Mercenary 2',
      ]);
    });

    test('two collided seats with nothing in the prose are numbered, never the player', async () => {
      await difficultyIs('hard');
      const id = await newSession(7);
      const state = await startAndRecord(
        id,
        staleSeats(2, 'Combat begins where the characters already stand.') as never,
      );

      expect(hostileNames(state).sort()).toEqual(['Unknown creature 1', 'Unknown creature 2']);
    });

    test('a seat that did not collide keeps its name beside a collided one', async () => {
      const id = await newSession(8);
      const participants = [
        ...staleSeats(1, NARRATION),
        ...buildEntryParticipants(player(), [{ name: 'Bitter End Mercenary', count: 1 }], {
          sceneDescription: NARRATION,
          source: 'combat_transition',
        }).slice(1),
      ];
      const state = await startAndRecord(id, participants as never);

      expect(hostileNames(state).sort()).toEqual([
        'Bitter End Mercenary',
        'Bitter End Mercenary 1',
      ]);
    });
  });

  describe('a name-matched campaign block wins over the DM monster_id (#1102)', () => {
    beforeAll(async () => {
      // The incident shape: the bible holds BOTH creatures, and the DM names the Prowler
      // while suggesting the Ape's id. Chunk shapes follow the lore-keeper's monster rows.
      await db.insert(campaignChunks).values([
        {
          campaignId: starterCampaignId,
          chunkType: 'monster' as const,
          entityName: 'Glass Prowler',
          content: [
            '**Glass Prowler**',
            '',
            '**HP:** 22 **AC:** 13 **Speed:** 30ft',
            '**Attack (Bite):** +4 to hit, 1d8+2 piercing',
          ].join('\n'),
        },
        {
          campaignId: starterCampaignId,
          chunkType: 'monster' as const,
          entityName: 'Glass-Hide Ape',
          content: [
            '**Glass-Hide Ape**',
            '',
            '**HP:** 30 **AC:** 12 **Speed:** 30ft',
            '**Attack (Strike):** +3 to hit, 1d4+3 bludgeoning',
          ].join('\n'),
        },
      ]);
      clearCampaignMonsterCache();
    });

    test('a DM reply naming Glass Prowler seats Bite 1d8+2 at 22 HP, not the suggested Ape', async () => {
      const id = await newSession(9, true);
      const participants = buildEntryParticipants(
        player(),
        [{ name: 'Glass Prowler', monsterId: 'srd:glass-hide-ape', count: 1 }],
        {
          sceneDescription: 'A glass prowler pads out of the dark.',
          source: 'combat_transition',
        },
      );
      const state = await startAndRecord(id, participants as never);

      expect(state.participants.find((participant) => !participant.characterId)?.name).toBe(
        'Glass Prowler',
      );
      // partyScaling.rawMaxHp is the scaling-proof HP: the seated row's maxHp is party-scaled.
      const [row] = await db
        .select({ profile: combatParticipants.monsterAttack })
        .from(combatParticipants)
        .where(eq(combatParticipants.encounterId, state.encounter.id))
        .then((rows) => rows.filter((candidate) => candidate.profile));
      // Party scaling rewrites the stored attack (1d8+2 -> 1d8 at party size 1), so the
      // issue's numbers are pinned where scaling preserves them: partyScaling's raw values.
      // On main this seats the Ape instead: rawMaxHp 30, rawAttacks ['1d4+3 (avg 5.5)'].
      expect(row?.profile).toMatchObject({
        source: 'authored',
        attacks: [{ name: 'Bite', damageDice: '1d8' }],
        partyScaling: { rawMaxHp: 22, rawAttacks: ['1d8+2 (avg 6.5)'] },
      });
      // Task 1 of the issue: the seating line names the template AND its source. The
      // player seat in this same encounter emits no line, so exactly one line belongs
      // to this session — the monster seat's.
      const seats = seatedLogs.filter((payload) => payload.sessionId === id);
      expect(seats).toHaveLength(1);
      expect(seats[0]).toMatchObject({
        msg: 'COMBAT_PARTICIPANT_SEATED',
        encounterId: state.encounter.id,
        combatantName: 'Glass Prowler',
        templateId: 'Glass Prowler',
        templateSource: 'campaign',
        statSource: 'campaign',
        resolvedAs: 'Glass Prowler',
        dmMonsterId: 'srd:glass-hide-ape',
      });
    });

    test('a generic seat still leaves a line, and the player seat leaves none', async () => {
      const id = await newSession(10, true);
      const participants = buildEntryParticipants(
        player(),
        [{ name: 'Mossback Brute', count: 1 }],
        {
          sceneDescription: 'A mossback brute lumbers forward.',
          source: 'combat_transition',
        },
      );
      const state = await startAndRecord(id, participants as never);

      // No bible entry, no SRD entry, no DM id: the seat fights at generic stats, and
      // the line says so (templateSource 'generic' — no rung supplied a template;
      // statSource 'generic' is what supplied the stats). The player seat emits nothing.
      const seats = seatedLogs.filter((payload) => payload.sessionId === id);
      expect(seats).toHaveLength(1);
      expect(seats[0]).toMatchObject({
        msg: 'COMBAT_PARTICIPANT_SEATED',
        encounterId: state.encounter.id,
        combatantName: 'Mossback Brute',
        templateId: null,
        templateSource: 'generic',
        statSource: 'generic',
        resolvedAs: null,
        dmMonsterId: null,
      });
    });

    test('a DM id naming an SRD block the name does not match still seats generic (#1115)', async () => {
      const id = await newSession(11, true);
      const participants = buildEntryParticipants(
        player(),
        [{ name: 'Mossback Brute', monsterId: 'srd:dire-wolf', count: 1 }],
        {
          sceneDescription: 'A mossback brute lumbers forward.',
          source: 'combat_transition',
        },
      );
      const state = await startAndRecord(id, participants as never);

      // The name matches nothing in the bible and nothing in the SRD catalog, so the
      // dire-wolf id alone must not seat that block: the seat fights at generic stats
      // (11 HP, unscaled — a generic seat is not party-scaled) and the line says
      // 'generic', not 'dm'. The ignored id is not echoed as the template either
      // (#1115 round 2): templateId is null, while dmMonsterId still records what
      // the DM sent.
      const seats = seatedLogs.filter((payload) => payload.sessionId === id);
      expect(seats).toHaveLength(1);
      expect(seats[0]).toMatchObject({
        msg: 'COMBAT_PARTICIPANT_SEATED',
        encounterId: state.encounter.id,
        combatantName: 'Mossback Brute',
        templateId: null,
        templateSource: 'generic',
        statSource: 'generic',
        resolvedAs: null,
        dmMonsterId: 'srd:dire-wolf',
      });
      expect(state.participants.find((participant) => !participant.characterId)?.maxHp).toBe(11);
      // The ignored id is recorded nowhere as the template: the stored row's
      // monsterRef is null too, not just the log line's templateId (#1115 round 2).
      expect(state.participants.find((participant) => !participant.characterId)?.monsterRef).toBe(
        null,
      );
    });

    test('an id-corroborated SRD seat reads templateSource lookup, party-scaled (#1115)', async () => {
      const id = await newSession(12);
      const participants = buildEntryParticipants(
        player(),
        [{ name: 'Goblin Archer', monsterId: 'srd:goblin', count: 1 }],
        {
          sceneDescription: 'A goblin archer draws its bow.',
          source: 'combat_transition',
        },
      );
      const state = await startAndRecord(id, participants as never);

      // Required 3, id-matched branch: "Goblin Archer" corroborates srd:goblin, so the
      // seat resolves to the SRD goblin and the line says 'lookup' (round 1 said 'dm'
      // whenever a DM id was present). The stored row attributes the template, and the
      // seat is party-scaled: a 1-player party scales the goblin's 7 HP by 1/4 to 2.
      const seats = seatedLogs.filter((payload) => payload.sessionId === id);
      expect(seats).toHaveLength(1);
      expect(seats[0]).toMatchObject({
        msg: 'COMBAT_PARTICIPANT_SEATED',
        encounterId: state.encounter.id,
        combatantName: 'Goblin Archer',
        templateId: 'srd:goblin',
        templateSource: 'lookup',
        statSource: 'srd',
        resolvedAs: 'Goblin',
        dmMonsterId: 'srd:goblin',
      });
      const monster = state.participants.find((participant) => !participant.characterId);
      expect(monster?.maxHp).toBe(2);
      expect(monster?.monsterRef).toBe('srd:goblin');
    });
  });
});
