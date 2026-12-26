/**
 * A fight on a drawn board for the effect spells (#2271): a hero who knows them all, friends and
 * catalog creatures, played through the real routes. The suites replace only the authentication.
 */
import { spyOn } from 'bun:test';
import { and, asc, eq } from 'drizzle-orm';

import {
  campaigns,
  characterConcentration,
  characters,
  characterSpellSlots,
  characterStats,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
  dialogueHistory,
  gameSessions,
  tacticalMaps,
} from '../../../../../../db/schema/index';
import { realDb, testId } from '../../../../services/__tests__/fixtures/real-db.js';
import { findSrdMonster } from '../../../../services/combat/srd-monster-resolution.js';

import type { TacticalMap } from '../../../../tactical/types.js';

/**
 * The next dice of the engine, as [face, sides]. After them every die shows its middle. Other code
 * that draws a random number does not take one.
 */
export const dice = (...faces: Array<[number, number]>): void => {
  const queue = faces.map(([face, sides]) => (face - 0.5) / sides);
  spyOn(Math, 'random').mockImplementation(() =>
    /lib\/rng\.ts/.test(new Error().stack ?? '') ? (queue.shift() ?? 0.5) : 0.5,
  );
};
export const d20 = (face: number): [number, number] => [face, 20];

export type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

interface Handler {
  handle: (request: Request) => Promise<Response>;
}

/** Foes by the letter on the board. `ref` is the catalog creature, `hp` its hit points now. */
export interface Foe {
  ref?: string;
  hp?: number;
  type?: string | null;
  ac?: number;
}

export interface FightOptions {
  className?: string;
  level?: number;
  prepared?: string[];
  known?: string[];
  slots?: number[];
  race?: string;
  foes?: Record<string, Foe>;
  heroHp?: number;
}

export function effectFights(app: Handler, userId: string) {
  const seeded: Array<{ campaignId: string; characterId: string; sessionId: string }> = [];

  const send = async (method: string, path: string, body?: unknown) => {
    const response = await app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: { authorization: `Bearer ${userId}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    return { status: response.status, json: (await response.json()) as Json };
  };

  /** `@` is Adda, on turn. `b` is Bram, a friend with no sheet. A capital letter is a foe. */
  const seedFight = async (rows: string[], options: FightOptions = {}) => {
    const db = realDb();
    const { className = 'Cleric', level = 5, slots = [4, 3, 2], heroHp = 40 } = options;
    const spells = options.prepared ?? [
      'hold-person',
      'blindness-deafness',
      'bane',
      'shield-of-faith',
      'command',
      'sacred-flame',
      'bless',
    ];
    const [{ id: campaignId }] = await db
      .insert(campaigns)
      .values({ userId, name: testId('2271-effects') })
      .returning({ id: campaigns.id });
    const [{ id: characterId }] = await db
      .insert(characters)
      .values({
        userId,
        campaignId,
        name: 'Adda',
        class: className,
        race: options.race ?? 'Human',
        level,
        languages: ['Common'],
        ...(options.known ? { knownSpells: options.known.join(', ') } : {}),
        preparedSpells: spells.join(', '),
      })
      .returning({ id: characters.id });
    // 16 in every casting ability: DC 14 at level 5, whatever the class is.
    await db.insert(characterStats).values({
      characterId,
      intelligence: 16,
      wisdom: 16,
      charisma: 16,
      currentHitPoints: heroHp,
      maxHitPoints: 40,
      armorClass: 15,
      speed: 30,
    });
    await db.insert(characterSpellSlots).values(
      slots.map((totalSlots, index) => ({
        characterId,
        spellLevel: index + 1,
        totalSlots,
        usedSlots: 0,
      })),
    );
    const [{ id: sessionId }] = await db
      .insert(gameSessions)
      .values({ campaignId, characterId, sessionNumber: 1, status: 'active' })
      .returning({ id: gameSessions.id });
    seeded.push({ campaignId, characterId, sessionId });
    return seatFight(rows, options, { characterId, sessionId, heroHp });
  };

  const seatFight = async (
    rows: string[],
    options: FightOptions,
    hero: { characterId: string; sessionId: string; heroHp: number },
  ) => {
    const db = realDb();
    const { characterId, sessionId } = hero;
    const [{ id: encounterId }] = await db
      .insert(combatEncounters)
      .values({ sessionId, status: 'active', currentRound: 1, currentTurnOrder: 0, version: 1 })
      .returning({ id: combatEncounters.id });
    const tokens = rows
      .flatMap((row, y) => [...row].map((glyph, x) => ({ glyph, x, y })))
      .filter(({ glyph }) => /[@bA-Z]/.test(glyph))
      .sort((left, right) => Number(right.glyph === '@') - Number(left.glyph === '@'));
    const nameOf = (glyph: string) => (glyph === '@' ? 'Adda' : glyph === 'b' ? 'Bram' : glyph);
    const foeOf = (glyph: string): Foe => options.foes?.[glyph] ?? { ref: 'srd:bandit' };
    const values = tokens.map(({ glyph }, index) => {
      const isHero = glyph === '@';
      const isFoe = /[A-Z]/.test(glyph);
      const foe = isFoe ? foeOf(glyph) : null;
      const block = foe?.ref ? findSrdMonster(foe.ref) : null;
      if (foe?.ref && !block) throw new Error(`no catalog creature ${foe.ref}`);
      return {
        encounterId,
        ...(isHero ? { characterId } : {}),
        name: nameOf(glyph),
        participantType: isFoe ? ('monster' as const) : ('player' as const),
        creatureType: foe ? (foe.type === undefined ? (block?.type ?? null) : foe.type) : null,
        ...(block ? { monsterRef: block.id } : {}),
        ...(isFoe
          ? {
              monsterAttack: {
                source: 'catalog',
                attacks: [
                  {
                    name: 'Club',
                    attackBonus: 3,
                    damageDice: '1d4',
                    damageBonus: 1,
                    damageType: 'bludgeoning',
                    normalRange: 5,
                    ranged: false,
                  },
                ],
              },
            }
          : {}),
        turnOrder: index,
        initiative: 20 - index,
        armorClass: foe?.ac ?? (isFoe ? 12 : 15),
        maxHp: isFoe ? 60 : 40,
        speed: 30,
      };
    });
    const seats = await db
      .insert(combatParticipants)
      .values(values)
      .returning({ id: combatParticipants.id, turnOrder: combatParticipants.turnOrder });
    seats.sort((left, right) => left.turnOrder - right.turnOrder);
    const ids = Object.fromEntries(tokens.map(({ glyph }, index) => [glyph, seats[index]!.id]));
    const hpOf = (glyph: string): number =>
      /[A-Z]/.test(glyph) ? (foeOf(glyph).hp ?? 60) : glyph === '@' ? hero.heroHp : 40;
    await db.insert(combatParticipantStatus).values(
      tokens.map(({ glyph }) => ({
        participantId: ids[glyph]!,
        currentHp: hpOf(glyph),
        maxHp: /[A-Z]/.test(glyph) ? 60 : 40,
        isConscious: hpOf(glyph) > 0,
      })),
    );
    const mapId = crypto.randomUUID();
    const state: TacticalMap = {
      id: mapId,
      sessionId,
      width: rows[0]!.length,
      height: rows.length,
      round: 1,
      sceneDescription: 'A field',
      cells: rows.map((row) =>
        [...row].map((glyph) => ({
          terrain: glyph === '#' ? ('wall' as const) : ('floor' as const),
          blocksMovement: glyph === '#' || glyph === 't',
          blocksSight: glyph === '#',
          cover: glyph === '#' ? (3 as const) : glyph === 't' ? (1 as const) : (0 as const),
          elevation: 0,
        })),
      ),
      entities: tokens.map(({ glyph, x, y }) => ({
        id: ids[glyph]!,
        slug: nameOf(glyph).toLowerCase(),
        name: nameOf(glyph),
        x,
        y,
        size: 'medium' as const,
        type: /[@b]/.test(glyph) ? ('pc' as const) : ('monster' as const),
        speedFeet: 30,
        movementRemaining: 30,
      })),
      pendingDmFacts: [],
      pendingDmFactActions: [],
      dmSilentTurns: 0,
    };
    await db.insert(tacticalMaps).values({ id: mapId, sessionId, state, active: true });
    const cellOf = (glyph: string) => {
      const token = tokens.find((each) => each.glyph === glyph)!;
      return { x: token.x, y: token.y };
    };
    return { characterId, sessionId, encounterId, ids, cellOf };
  };
  type Fight = Awaited<ReturnType<typeof seatFight>>;

  const version = async (fight: Fight): Promise<number> => {
    const [row] = await realDb()
      .select({ version: combatEncounters.version })
      .from(combatEncounters)
      .where(eq(combatEncounters.id, fight.encounterId));
    return row!.version;
  };

  const intent = async (fight: Fight, body: Json, phase?: 'propose') =>
    send('POST', `/v1/combat/${fight.encounterId}/intent`, {
      source: 'player',
      origin: 'action_bar',
      ...(phase ? { phase } : {}),
      intent: { actorId: fight.ids['@'], expectedVersion: await version(fight), ...body },
    });

  const cast = (
    fight: Fight,
    spellId: string,
    glyphs: string,
    extra: Json = {},
    phase?: 'propose',
  ) =>
    intent(
      fight,
      {
        type: 'spell',
        actionId: crypto.randomUUID(),
        targetIds: [...glyphs].map((glyph) => fight.ids[glyph] ?? glyph),
        spellId,
        spellName: spellId,
        ...extra,
      },
      phase,
    );

  const castArea = (
    fight: Fight,
    spellId: string,
    at: string | { x: number; y: number },
    phase: 'propose' | 'resolve' = 'resolve',
    extra: Json = {},
  ) =>
    send('POST', `/v1/sessions/${fight.sessionId}/tactical-map/aoe-cast`, {
      phase,
      actorId: fight.ids['@'],
      spellId,
      origin: typeof at === 'string' ? fight.cellOf(at) : at,
      direction: null,
      slotLevel: null,
      actionOrigin: 'action_bar',
      ...extra,
    });

  const endTurn = (fight: Fight) =>
    send('POST', `/v1/combat/${fight.encounterId}/intent`, {
      source: 'player',
      origin: 'action_bar',
      intent: { type: 'end_turn', actorId: fight.ids['@'], actionId: crypto.randomUUID() },
    });

  /** The fight as the page reads it after a reload. */
  const stateOf = async (fight: Fight): Promise<Json> => {
    const { json } = await send('GET', `/v1/combat/${fight.encounterId}/status`);
    return json;
  };
  const seat = async (fight: Fight, glyph: string): Promise<Json> => {
    const state = await stateOf(fight);
    const participants = (state.participants ?? state.state?.participants) as Json[];
    return participants.find(({ id }) => id === fight.ids[glyph])!;
  };
  const conditions = async (fight: Fight, glyph: string): Promise<string[]> =>
    ((await seat(fight, glyph)).conditions as Json[]).map(({ condition }) => condition.name).sort();
  const marks = async (fight: Fight, glyph: string): Promise<string[]> =>
    (((await seat(fight, glyph)).spellMarks ?? []) as Json[]).map(({ label }) => label);

  const legal = async (fight: Fight): Promise<Json[]> =>
    (await send('GET', `/v1/combat/${fight.encounterId}/legal-actions`)).json.actions;

  const board = async (fight: Fight): Promise<TacticalMap> => {
    const [{ state }] = await realDb()
      .select({ state: tacticalMaps.state })
      .from(tacticalMaps)
      .where(and(eq(tacticalMaps.sessionId, fight.sessionId), eq(tacticalMaps.active, true)));
    return state as TacticalMap;
  };
  const token = async (fight: Fight, glyph: string) =>
    (await board(fight)).entities.find(({ id }) => id === fight.ids[glyph])!;

  /** Every line of the transcript that the server wrote, in order. */
  const transcript = async (fight: Fight): Promise<string> => {
    const rows = await realDb()
      .select({ message: dialogueHistory.message })
      .from(dialogueHistory)
      .where(eq(dialogueHistory.sessionId, fight.sessionId))
      .orderBy(asc(dialogueHistory.sequenceNumber));
    return rows.map(({ message }) => message).join('\n');
  };
  const facts = async (fight: Fight): Promise<string> =>
    ((await board(fight)).pendingDmFacts ?? []).join('\n');

  const usedSlots = async (fight: Fight): Promise<number[]> => {
    const rows = await realDb()
      .select({ level: characterSpellSlots.spellLevel, used: characterSpellSlots.usedSlots })
      .from(characterSpellSlots)
      .where(eq(characterSpellSlots.characterId, fight.characterId))
      .orderBy(asc(characterSpellSlots.spellLevel));
    return rows.map(({ used }) => used);
  };
  const concentration = async (fight: Fight): Promise<string | null> => {
    const [row] = await realDb()
      .select({ spellId: characterConcentration.spellId })
      .from(characterConcentration)
      .where(eq(characterConcentration.characterId, fight.characterId));
    return row?.spellId ?? null;
  };
  const patchSeat = (fight: Fight, glyph: string, values: Json) =>
    realDb()
      .update(combatParticipants)
      .set(values)
      .where(eq(combatParticipants.id, fight.ids[glyph]!));

  const cleanUp = async () => {
    const db = realDb();
    for (const row of seeded) {
      await db.delete(tacticalMaps).where(eq(tacticalMaps.sessionId, row.sessionId));
      await db.delete(gameSessions).where(eq(gameSessions.id, row.sessionId));
      await db.delete(characters).where(eq(characters.id, row.characterId));
      await db.delete(campaigns).where(eq(campaigns.id, row.campaignId));
    }
  };

  return {
    send,
    seedFight,
    seatFight,
    intent,
    cast,
    castArea,
    endTurn,
    stateOf,
    seat,
    conditions,
    marks,
    legal,
    board,
    token,
    transcript,
    facts,
    usedSlots,
    concentration,
    patchSeat,
    cleanUp,
  };
}
