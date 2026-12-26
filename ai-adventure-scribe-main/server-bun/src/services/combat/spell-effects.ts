/**
 * Spells that put an effect on a creature (#2271, groups D and E; SRD 5.1): the cast, the steps at the
 * start and end of a turn, and every way out. What a spell does stands in `shared/fight-effects.ts`.
 *
 * One effect has one owner, this file: it writes the row in `spell-effect-store.ts` and the condition
 * row beside it together, and it takes both away together.
 */
import { randomUUID } from 'node:crypto';

import { and, eq, inArray, sql } from 'drizzle-orm';

import { rollSavingThrowDice, saveDiceWords } from './combat-saving-throw.js';
import { clearRage } from './combat-turn-flags.js';
import { getActiveConditionNames, getParticipantAbilityProfile } from './data-access.js';
import { showTargetNumbersForSession } from './session-target-numbers.js';
import {
  creatureSaveBonus,
  hasNoSpeed,
  incapacitatedBy,
  isUnderMinusDie,
  resistsMagic,
  saveConditionWords,
  saveUnderConditions,
  type EffectCreature,
} from './spell-effect-rules.js';
import {
  readSpellEffects,
  writeSpellEffects,
  type LiveSpellEffect,
  type SpellEffectState,
} from './spell-effect-store.js';
import {
  applyTacticalMapAction,
  broadcastMovementLeft,
  recordDmTacticalFact,
} from './tactical-action-service.js';
import { loadActiveTacticalMap, saveTacticalMap } from './tactical-map-store.js';
import { db } from '../../../../db/client';
import {
  characterConcentration,
  characters,
  combatEncounters,
  combatParticipantConditions,
  combatParticipants,
  combatParticipantStatus,
  conditionsLibrary,
} from '../../../../db/schema/index';
import { displayNameOf } from '../../../../shared/engine-display-name.js';
import {
  fightEffectSpell,
  FIGHT_EFFECT_SPELLS,
  type CommandWord,
  type FightEffectCondition,
  type FightEffectSpell,
} from '../../../../shared/fight-effects.js';
import { rollDie } from '../../lib/rng.js';
import { getDistance, getReachableMoves } from '../../tactical/engine.js';

import type { MapEntity, Point, TacticalMap } from '../../tactical/types.js';
import type { AttackResult } from '../../types/combat.js';
import type { VitalsTx } from '../character-vitals-service.js';

/** Marks the condition rows that a spell wrote, so no other rule ends them. */
const SPELL_SOURCE = 'spell:';
/** A spell knocked it down. It stands up at the start of its turn. */
const SPELL_PRONE_SOURCE = `${SPELL_SOURCE}prone`;

type Creature = EffectCreature & {
  status?: { currentHp?: number } | null;
  maxHp?: number;
};

const LONG_ABILITY: Record<string, string> = {
  str: 'strength',
  dex: 'dexterity',
  con: 'constitution',
  int: 'intelligence',
  wis: 'wisdom',
  cha: 'charisma',
};

// ---- the store and the condition rows ----

async function addConditionRow(
  participantId: string,
  condition: FightEffectCondition,
  source: string,
  round: number,
): Promise<string> {
  const [library] = await db
    .select({ id: conditionsLibrary.id })
    .from(conditionsLibrary)
    .where(eq(conditionsLibrary.name, condition))
    .limit(1);
  if (!library) throw new Error(`Condition ${condition} is not in conditions_library`);
  // The row has no end of its own: the effect beside it ends it.
  const [row] = await db
    .insert(combatParticipantConditions)
    .values({
      participantId,
      conditionId: library.id,
      durationType: 'permanent',
      appliedAtRound: round,
      sourceDescription: source,
    })
    .returning({ id: combatParticipantConditions.id });
  return row!.id;
}

const closeConditionRows = async (ids: readonly string[]): Promise<void> => {
  if (!ids.length) return;
  await db
    .update(combatParticipantConditions)
    .set({ isActive: false })
    .where(inArray(combatParticipantConditions.id, [...ids]));
};

const sessionOf = async (encounterId: string): Promise<string | null> => {
  const [row] = await db
    .select({ sessionId: combatEncounters.sessionId })
    .from(combatEncounters)
    .where(eq(combatEncounters.id, encounterId))
    .limit(1);
  return row?.sessionId ?? null;
};

/** The creatures of a fight by id: name, type and hit points as they are now. */
async function creaturesOf(
  encounterId: string,
): Promise<Map<string, Creature & { isDown: boolean }>> {
  const rows = await db
    .select({ participant: combatParticipants, currentHp: combatParticipantStatus.currentHp })
    .from(combatParticipants)
    .leftJoin(
      combatParticipantStatus,
      eq(combatParticipantStatus.participantId, combatParticipants.id),
    )
    .where(eq(combatParticipants.encounterId, encounterId));
  return new Map(
    rows.map(({ participant, currentHp }) => [
      participant.id,
      { ...participant, isDown: !participant.isActive || (currentHp ?? participant.maxHp) <= 0 },
    ]),
  );
}

/** Race and languages of the heroes a cast is about. */
export async function peopleOfCharacters(
  characterIds: readonly string[],
): Promise<
  Map<string, { race: string | null; subrace: string | null; languages: string[] | null }>
> {
  const rows = await db
    .select({
      id: characters.id,
      race: characters.race,
      subrace: characters.subrace,
      languages: characters.languages,
    })
    .from(characters)
    .where(inArray(characters.id, [...new Set(characterIds)]));
  return new Map(
    rows.map(({ id, race, subrace, languages }) => [id, { race, subrace, languages }]),
  );
}

const nameOf = (creature: { name?: string | null; monsterAttack?: unknown } | undefined): string =>
  (creature && displayNameOf(creature as Parameters<typeof displayNameOf>[0])) ||
  creature?.name ||
  'The creature';

/** A sentence for the player's transcript and, as the same fact, for the storyteller. */
async function say(state: SpellEffectState, sessionId: string | null, text: string): Promise<void> {
  state.lines.push({ id: randomUUID(), text });
  if (sessionId) await recordDmTacticalFact(sessionId, text);
}

// ---- movement ----

const seatOf = (map: TacticalMap | null, id: string): MapEntity | undefined =>
  map?.entities.find((entity) => entity.id === id);

async function setMovement(
  sessionId: string,
  participantId: string,
  feet: number,
): Promise<number | undefined> {
  const map = await loadActiveTacticalMap(sessionId);
  const seat = seatOf(map, participantId);
  if (!map || !seat) return undefined;
  const before = seat.movementRemaining;
  if (before === feet) return before;
  seat.movementRemaining = feet;
  await saveTacticalMap(map);
  broadcastMovementLeft(sessionId, participantId, feet);
  return before;
}

export const speedIsZero = async (participantId: string): Promise<boolean> =>
  hasNoSpeed(await getActiveConditionNames(participantId));

/** What a creature can walk on the turn that starts now: nothing at speed 0, half after it stood up. */
export async function movementAtTurnStart(
  participantId: string,
  speedFeet: number,
): Promise<number> {
  if (await speedIsZero(participantId)) return 0;
  const [row] = await db
    .select({ encounterId: combatParticipants.encounterId })
    .from(combatParticipants)
    .where(eq(combatParticipants.id, participantId))
    .limit(1);
  const state = row ? await readSpellEffects(row.encounterId) : null;
  return state?.stoodUp.includes(participantId) ? Math.floor(speedFeet / 2) : speedFeet;
}

// ---- the saving throw ----

export interface SpellSave {
  /** d20 and everything on top. */
  total: number;
  saved: boolean;
  blessDie: number;
  baneDie: number;
  /** What helped or hurt it, for the line. */
  words: string[];
}

/** One saving throw of a creature or a hero against a spell here, with everything that acts on it. */
export async function rollSpellSave(input: {
  encounterId: string;
  target: Creature;
  ability: string;
  dc: number;
  /** What the spell gives, for the traits of a hero's race (#2327). */
  condition?: FightEffectCondition;
  effects: readonly LiveSpellEffect[];
  disadvantage?: boolean;
  bonus?: { amount: number; words: string } | null;
}): Promise<SpellSave> {
  const { encounterId, target, ability, dc } = input;
  const key = ability.toLowerCase().slice(0, 3);
  const { heroBlessDie, getConcentrationTargetingParticipant } =
    await import('./concentration-service.js');
  const { appliesBlessDie } = await import('./bless-rider.js');
  const hero = target.characterId
    ? await (
        await import('./hero-save.js')
      ).heroSave(target.characterId, key, { encounterId, participantId: target.id }, [
        'spell',
        ...(input.condition === 'Paralyzed' ? (['paralyzed'] as const) : []),
      ])
    : null;
  const conditions = await getActiveConditionNames(target.id);
  const under = saveUnderConditions(conditions, key);
  const resists = !hero && resistsMagic(target);
  const blessDie = target.characterId
    ? await heroBlessDie(target.characterId, target.id)
    : appliesBlessDie(await getConcentrationTargetingParticipant(target.id), target)
      ? rollDie(4)
      : 0;
  const baneDie = isUnderMinusDie(input.effects, target.id) ? rollDie(4) : 0;
  const own =
    hero?.bonus ?? creatureSaveBonus(target, key, await getParticipantAbilityProfile(target));
  const dice = await rollSavingThrowDice(
    encounterId,
    target.id,
    key,
    input.disadvantage === true || !!under.disadvantage,
    hero?.advantage === true || resists,
  );
  const total = dice.kept + own + (input.bonus?.amount ?? 0) + blessDie - baneDie;
  return {
    total,
    saved: !under.autoFail && total >= dc,
    blessDie,
    baneDie,
    words: [
      hero?.words,
      resists ? 'advantage: Magic Resistance' : null,
      ...saveDiceWords(dice),
      input.bonus ? input.bonus.words : null,
      saveConditionWords(under, baneDie),
    ].filter((word): word is string => !!word),
  };
}

// ---- the cast ----

const plainResult = (spellName: string): AttackResult => ({
  hit: true,
  targetAC: 0,
  totalAttackRoll: 0,
  finalDamage: 0,
  effectiveResistance: false,
  effectiveVulnerability: false,
  effectiveImmunity: false,
  isCritical: false,
  isNaturalOne: false,
  isNaturalTwenty: false,
  spellName,
});

export interface EffectCast {
  effect: FightEffectSpell;
  spellLevel: number;
  slotLevel: number;
  encounterId: string;
  round: number;
  sessionId: string;
  casterId: string;
  casterCharacterId: string;
  concentration: boolean;
  saveDc: number;
  /** In the order that the cast named them. */
  targets: ReadonlyArray<{
    creature: Creature;
    unaffected: string | null;
    cover: { amount: number; words: string } | null;
  }>;
  heightenedTargetId: string | null;
  option?: CommandWord;
  /** The squares of an area spell on the board. */
  cells: Point[];
}

/** Cast it: roll each save, put the effect on whoever failed, and return one result for each target. */
export async function castFightEffect(cast: EffectCast): Promise<AttackResult[]> {
  const { effect, encounterId } = cast;
  // SRD 5.1: a second spell that needs concentration ends the first one, also when this one fails.
  if (cast.concentration) await endConcentrationSpells(cast.casterCharacterId, encounterId);
  const before = await readSpellEffects(encounterId);
  const live: LiveSpellEffect = {
    id: randomUUID(),
    spellId: effect.id,
    casterId: cast.casterId,
    concentratorId: cast.concentration ? cast.casterCharacterId : null,
    saveDc: cast.saveDc,
    lastRound: cast.round + effect.rounds,
    ...(cast.option ? { option: cast.option } : {}),
    targets: [],
    ...(effect.difficultGround && cast.cells.length ? { holdsArea: true as const } : {}),
  };
  const asleep = effect.hitPointDice ? await sleepersOf(cast) : null;
  const results: AttackResult[] = [];
  for (const { creature, unaffected, cover } of cast.targets) {
    const name = nameOf(creature);
    if (unaffected) {
      results.push({
        ...plainResult(effect.name),
        hit: false,
        spellEffect: { applied: false },
        spellNote: `${name} is not affected: ${unaffected}.`,
      });
      continue;
    }
    if (asleep && !asleep.ids.has(creature.id)) {
      results.push({
        ...plainResult(effect.name),
        hit: false,
        spellEffect: { applied: false },
        spellNote: `${name} stays awake.`,
      });
      continue;
    }
    const save = effect.saveAbility
      ? await rollSpellSave({
          encounterId,
          target: creature,
          ability: effect.saveAbility,
          condition: effect.condition,
          dc: cast.saveDc,
          effects: before.effects,
          disadvantage: creature.id === cast.heightenedTargetId,
          bonus: effect.saveAbility === 'DEX' ? cover : null,
        })
      : null;
    if (!save?.saved) {
      live.targets.push(await putOn(cast, live.id, creature.id));
    }
    results.push({
      ...plainResult(effect.name),
      hit: !save?.saved,
      spellEffect: { applied: !save?.saved },
      ...(save
        ? {
            totalAttackRoll: save.total,
            saveAbility: LONG_ABILITY[effect.saveAbility!.toLowerCase()],
            saveRoll: save.total,
            saveDC: cast.saveDc,
            saved: save.saved,
            ...(save.words.length ? { saveFeatures: save.words.join(', ') } : {}),
          }
        : {}),
      ...(save?.saved ? {} : { spellNote: `${name} ${startWords(effect, cast.option)}` }),
    });
  }
  if (live.targets.length || live.holdsArea) {
    const state = await readSpellEffects(encounterId);
    await writeSpellEffects({ ...state, effects: [...state.effects, live] });
  }
  if (live.holdsArea) await changeGround(cast.sessionId, live.id, effect.name, cast.cells);
  if (asleep && results[0]) {
    results[0].spellNote = `It can reach ${asleep.hitPoints} hit points of creatures. ${results[0].spellNote}`;
  }
  // SRD 5.1: whoever is incapacitated concentrates on nothing.
  if (effect.condition && incapacitatedBy([effect.condition])) {
    const { dropConcentration } = await import('./concentration-service.js');
    for (const { creature } of cast.targets) {
      if (creature.characterId && live.targets.some(({ id }) => id === creature.id)) {
        await dropConcentration(creature.characterId);
      }
    }
  }
  return results;
}

/**
 * Sleep: 5d8 hit points and 2d8 for each higher slot. The creature with the fewest goes first, and each
 * one must fit in what is left. Whoever is unconscious already does not count.
 */
async function sleepersOf(cast: EffectCast): Promise<{ hitPoints: number; ids: Set<string> }> {
  const { count, perSlot, sides } = cast.effect.hitPointDice!;
  const dice = count + perSlot * (cast.slotLevel - cast.spellLevel);
  const hitPoints = Array.from({ length: dice }, () => rollDie(sides)).reduce((a, b) => a + b, 0);
  const awake: Array<{ id: string; hp: number }> = [];
  for (const { creature, unaffected } of cast.targets) {
    const hp = creature.status?.currentHp ?? creature.maxHp ?? 0;
    const conditions = await getActiveConditionNames(creature.id);
    if (!unaffected && hp > 0 && !conditions.includes('unconscious')) {
      awake.push({ id: creature.id, hp });
    }
  }
  awake.sort((left, right) => left.hp - right.hp);
  const ids = new Set<string>();
  let left = hitPoints;
  for (const { id, hp } of awake) {
    if (hp > left) break;
    left -= hp;
    ids.add(id);
  }
  return { hitPoints, ids };
}

/** Ground that a spell makes difficult. No squares: the spell is over and the ground is as before. */
async function changeGround(
  sessionId: string,
  effectId: string,
  name: string,
  cells: Point[],
): Promise<void> {
  const map = await loadActiveTacticalMap(sessionId);
  if (!map) return;
  const others = (map.spellGround ?? []).filter((ground) => ground.effectId !== effectId);
  map.spellGround = cells.length ? [...others, { effectId, name, cells }] : others;
  await saveTacticalMap(map);
}

/** Whether this cast left something that its caster concentrates on. */
export async function holdsFightEffect(encounterId: string, characterId: string): Promise<boolean> {
  const { effects } = await readSpellEffects(encounterId);
  return effects.some(({ concentratorId }) => concentratorId === characterId);
}

const startWords = (effect: FightEffectSpell, option?: string): string => {
  const word = effect.options?.find(({ id }) => id === option)?.name;
  return word ? `hears "${word}" and ${effect.starts}` : effect.starts;
};

async function putOn(
  cast: EffectCast,
  effectId: string,
  participantId: string,
): Promise<LiveSpellEffect['targets'][number]> {
  const { condition, id: spellId } = cast.effect;
  if (!condition) return { id: participantId, conditionIds: [] };
  const source = `${SPELL_SOURCE}${spellId}:${effectId}`;
  const conditionIds = [await addConditionRow(participantId, condition, source, cast.round)];
  if (condition === 'Unconscious') {
    await clearRage(cast.encounterId, participantId);
    // SRD 5.1: an unconscious creature falls prone, and it lies there when it wakes.
    await addConditionRow(participantId, 'Prone', SPELL_PRONE_SOURCE, cast.round);
  }
  const movementHeld = hasNoSpeed([condition])
    ? await setMovement(cast.sessionId, participantId, 0)
    : undefined;
  return { id: participantId, conditionIds, ...(movementHeld ? { movementHeld } : {}) };
}

// ---- the ends ----

/**
 * Take effects off creatures. `isOver` picks them. A spell with nobody left is gone, and so is the
 * concentration on it. Returns the sentences: "Goblin is no longer held."
 */
async function takeOff(
  state: SpellEffectState,
  sessionId: string | null,
  isOver: (live: LiveSpellEffect, targetId: string | null) => boolean,
): Promise<string[]> {
  const creatures = await creaturesOf(state.encounterId);
  const sentences: string[] = [];
  const kept: LiveSpellEffect[] = [];
  for (const live of state.effects) {
    const effect = fightEffectSpell(live.spellId);
    if (!effect) continue;
    const isWhollyOver = isOver(live, null);
    const over = live.targets.filter(({ id }) => isWhollyOver || isOver(live, id));
    if (!over.length && !isWhollyOver) {
      kept.push(live);
      continue;
    }
    await closeConditionRows(over.flatMap(({ conditionIds }) => conditionIds));
    for (const target of over) {
      const creature = creatures.get(target.id);
      if (creature && !creature.isDown) sentences.push(`${nameOf(creature)} ${effect.ends}`);
      if (sessionId && target.movementHeld && !(await speedIsZero(target.id))) {
        await setMovement(sessionId, target.id, target.movementHeld);
      }
    }
    const targets = live.targets.filter((target) => !over.includes(target));
    if (!isWhollyOver && (targets.length || live.holdsArea)) {
      kept.push({ ...live, targets });
      continue;
    }
    if (live.holdsArea && sessionId) await changeGround(sessionId, live.id, effect.name, []);
    if (live.concentratorId) await releaseConcentration(live.concentratorId, live.spellId);
  }
  state.effects = kept;
  return sentences;
}

const releaseConcentration = async (characterId: string, spellId: string): Promise<void> => {
  await db
    .delete(characterConcentration)
    .where(
      and(
        eq(characterConcentration.characterId, characterId),
        eq(characterConcentration.spellId, spellId),
      ),
    );
};

/** The hero lost concentration, or concentrates on something else now: the spells that hung on it end. */
export async function endConcentrationSpells(
  characterId: string,
  encounterId?: string,
  keepSpellId?: string,
): Promise<void> {
  const fightId =
    encounterId ?? (await (await import('./hero-save.js')).liveSeat(characterId))?.encounterId;
  if (!fightId) return;
  const state = await readSpellEffects(fightId);
  const hangsOnIt = (live: LiveSpellEffect): boolean =>
    live.concentratorId === characterId && live.spellId !== keepSpellId;
  if (!state.effects.some(hangsOnIt)) return;
  const sessionId = await sessionOf(fightId);
  const lost = state.effects.filter(hangsOnIt).map((live) => fightEffectSpell(live.spellId)?.name);
  const hero = [...(await creaturesOf(fightId)).values()].find(
    (creature) => creature.characterId === characterId,
  );
  const sentences = await takeOff(state, sessionId, hangsOnIt);
  sentences.unshift(`${nameOf(hero)} no longer concentrates on ${lost.join(' and ')}.`);
  await say(state, sessionId, sentences.join(' '));
  await writeSpellEffects(state);
}

/** Damage wakes a sleeper, and a dead creature holds no effect. */
export async function spellsAfterDamage(
  encounterId: string,
  participantId: string,
  isDead: boolean,
): Promise<void> {
  const state = await readSpellEffects(encounterId);
  const isOver = (live: LiveSpellEffect, targetId: string | null): boolean =>
    targetId === participantId && (isDead || !!fightEffectSpell(live.spellId)?.endsOnDamage);
  if (!state.effects.some((live) => isOver(live, participantId) && isOn(live, participantId))) {
    return;
  }
  const sessionId = await sessionOf(encounterId);
  const sentences = await takeOff(state, sessionId, isOver);
  if (sentences.length) await say(state, sessionId, sentences.join(' '));
  await writeSpellEffects(state);
}

const isOn = (live: LiveSpellEffect, participantId: string): boolean =>
  live.targets.some(({ id }) => id === participantId);

/** The fight is over: no spell of the table goes on into the story or the next fight. */
export async function endFightSpells(
  executor: Pick<VitalsTx, 'update' | 'delete' | 'select'>,
  encounterId: string,
): Promise<void> {
  const inFight = executor
    .select({ id: combatParticipants.id })
    .from(combatParticipants)
    .where(eq(combatParticipants.encounterId, encounterId));
  await executor
    .update(combatParticipantConditions)
    .set({ isActive: false })
    .where(
      and(
        inArray(combatParticipantConditions.participantId, inFight),
        eq(combatParticipantConditions.isActive, true),
        sql`${combatParticipantConditions.sourceDescription} LIKE ${`${SPELL_SOURCE}%`}`,
      ),
    );
  const heroes = executor
    .select({ id: combatParticipants.characterId })
    .from(combatParticipants)
    .where(eq(combatParticipants.encounterId, encounterId));
  await executor.delete(characterConcentration).where(
    and(
      inArray(characterConcentration.characterId, heroes),
      inArray(
        characterConcentration.spellId,
        FIGHT_EFFECT_SPELLS.map(({ id }) => id),
      ),
    ),
  );
}

// ---- the turn ----

/**
 * What the spells do between two turns. The end of a turn: a new save against Hold Person and its kin,
 * and Command is over. The start of a turn: the caster's spells whose time is up, and who lies on the
 * ground stands up.
 */
export async function settleSpellsBetweenTurns(input: {
  encounterId: string;
  sessionId: string;
  endingId: string | null;
  startingId: string;
  round: number;
}): Promise<void> {
  const { encounterId, sessionId, endingId, startingId, round } = input;
  const state = await readSpellEffects(encounterId);
  const isIdle = !state.effects.length && !state.stoodUp.length;
  const proneRows = await spellProneRows(startingId);
  if (isIdle && !proneRows.length) return;
  state.stoodUp = [];
  const creatures = await creaturesOf(encounterId);
  const ending = endingId ? creatures.get(endingId) : undefined;

  if (ending && !ending.isDown) {
    for (const live of [...state.effects]) {
      const effect = fightEffectSpell(live.spellId);
      if (!effect?.repeatsSave || !effect.saveAbility || !isOn(live, ending.id)) continue;
      const save = await rollSpellSave({
        encounterId,
        target: ending,
        ability: effect.saveAbility,
        condition: effect.condition,
        dc: live.saveDc,
        effects: state.effects,
      });
      const versus = (await showTargetNumbersForSession(sessionId)) ? ` vs DC ${live.saveDc}` : '';
      const why = save.words.length ? ` (${save.words.join(', ')})` : '';
      const outcome = save.saved
        ? await takeOff(state, sessionId, (one, id) => one.id === live.id && id === ending.id)
        : [`${nameOf(ending)} ${effect.stays ?? effect.starts}`];
      await say(
        state,
        sessionId,
        `${nameOf(ending)} makes a new ${effect.saveAbility} save against ${effect.name}: ${save.total}${versus} — ${save.saved ? 'PASS' : 'FAIL'}${why}. ${outcome.join(' ')}`,
      );
    }
  }
  // A command holds for one turn of the creature. Its turn told the rest.
  if (endingId) {
    await takeOff(
      state,
      sessionId,
      (live, id) => id === endingId && !!fightEffectSpell(live.spellId)?.options,
    );
  }
  const overNow = await takeOff(state, sessionId, (live, id) => {
    if (id !== null) return false;
    const casterIsGone = creatures.get(live.casterId)?.isDown !== false;
    return live.casterId === startingId
      ? round >= live.lastRound
      : casterIsGone && round > live.lastRound;
  });
  if (overNow.length) await say(state, sessionId, overNow.join(' '));

  const starting = creatures.get(startingId);
  if (proneRows.length && starting && !starting.isDown && !(await speedIsZero(startingId))) {
    await closeConditionRows(proneRows);
    state.stoodUp = [startingId];
    await say(state, sessionId, `${nameOf(starting)} spends half its movement to stand up.`);
  }
  await writeSpellEffects(state);
}

async function spellProneRows(participantId: string): Promise<string[]> {
  const rows = await db
    .select({ id: combatParticipantConditions.id })
    .from(combatParticipantConditions)
    .where(
      and(
        eq(combatParticipantConditions.participantId, participantId),
        eq(combatParticipantConditions.isActive, true),
        eq(combatParticipantConditions.sourceDescription, SPELL_PRONE_SOURCE),
      ),
    );
  return rows.map(({ id }) => id);
}

const HELPLESS_WORDS: Record<string, string> = {
  paralyzed: 'is held',
  unconscious: 'is asleep',
  stunned: 'is stunned',
  petrified: 'is turned to stone',
  incapacitated: 'is incapacitated',
};

/** Why nobody can act with this creature now, or null. */
export async function cannotActBecause(participantId: string): Promise<string | null> {
  const word = incapacitatedBy(await getActiveConditionNames(participantId));
  if (!word) return null;
  // A creature at 0 hit points is unconscious too, and the rules for the dying say what it can do.
  const [status] = await db
    .select({ currentHp: combatParticipantStatus.currentHp })
    .from(combatParticipantStatus)
    .where(eq(combatParticipantStatus.participantId, participantId))
    .limit(1);
  return status && status.currentHp <= 0 ? null : HELPLESS_WORDS[word];
}

/**
 * A creature's turn starts: play what a spell makes of it. True when the turn is over with that.
 * `encounter` is the fight as the turn runner read it.
 */
export async function playSpellTurn(
  encounter: { id: string; sessionId: string; currentRound: number },
  participantId: string,
): Promise<boolean> {
  const state = await readSpellEffects(encounter.id);
  const creature = (await creaturesOf(encounter.id)).get(participantId);
  const name = nameOf(creature);
  const helpless = await cannotActBecause(participantId);
  const command = state.effects.find((live) => live.option && isOn(live, participantId));
  if (!helpless && !command) return false;
  if (helpless) {
    await say(state, encounter.sessionId, `${name} ${helpless} and cannot act.`);
  } else if (command!.option === 'halt') {
    await say(state, encounter.sessionId, `${name} obeys and halts. It does not move or act.`);
  } else if (command!.option === 'grovel') {
    await addConditionRow(participantId, 'Prone', SPELL_PRONE_SOURCE, encounter.currentRound);
    await say(state, encounter.sessionId, `${name} obeys, falls prone and ends its turn.`);
  } else {
    const feet = await runFrom(encounter.sessionId, participantId, command!.casterId);
    const caster = nameOf((await creaturesOf(encounter.id)).get(command!.casterId));
    await say(
      state,
      encounter.sessionId,
      feet
        ? `${name} obeys and runs away. It is now ${feet} feet from ${caster}.`
        : `${name} obeys, but it has no way to run. It does nothing else.`,
    );
  }
  await writeSpellEffects(state);
  return true;
}

/** Flee: Dash, and the square farthest from the caster that it reaches. Its distance there, or 0. */
async function runFrom(sessionId: string, participantId: string, fromId: string): Promise<number> {
  const map = await loadActiveTacticalMap(sessionId);
  const runner = seatOf(map, participantId);
  const from = seatOf(map, fromId);
  if (!map || !runner || !from || (await speedIsZero(participantId))) return 0;
  runner.movementRemaining += runner.speedFeet;
  const distanceAt = (cell: { x: number; y: number }): number =>
    getDistance({ ...runner, ...cell }, from);
  const best = getReachableMoves(map, participantId).reduce(
    (most, cell) => {
      const gain = distanceAt(cell) - distanceAt(most);
      return gain > 0 || (gain === 0 && cell.costFeet < most.costFeet) ? cell : most;
    },
    { x: runner.x, y: runner.y, costFeet: 0 },
  );
  if (best.x === runner.x && best.y === runner.y) return 0;
  await saveTacticalMap(map);
  const moved = await applyTacticalMapAction(sessionId, {
    action: 'move',
    entityId: participantId,
    x: best.x,
    y: best.y,
    changes: null,
  });
  return moved.applied ? distanceAt(best) : 0;
}

/** The spell that holds a creature in place and that a Strength check breaks, with its DC. */
export async function spellHoldOn(
  encounterId: string,
  participantId: string,
): Promise<{ effectId: string; spellName: string; dc: number } | null> {
  const { effects } = await readSpellEffects(encounterId);
  const live = effects.find(
    (one) => fightEffectSpell(one.spellId)?.breaksFree && isOn(one, participantId),
  );
  return live
    ? { effectId: live.id, spellName: fightEffectSpell(live.spellId)!.name, dc: live.saveDc }
    : null;
}

/** A creature broke the hold of one spell. The check that did it says so. */
export async function breakFree(
  encounterId: string,
  participantId: string,
  effectId: string,
): Promise<void> {
  const state = await readSpellEffects(encounterId);
  await takeOff(
    state,
    await sessionOf(encounterId),
    (live, id) => live.id === effectId && id === participantId,
  );
  await writeSpellEffects(state);
}
