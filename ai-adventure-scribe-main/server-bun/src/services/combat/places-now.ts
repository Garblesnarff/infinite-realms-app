import { CombatEncounterService } from './combat-encounter-service.js';
import { rosterFor } from './turn-order-block.js';
import { vitalStateOf, type VitalsInput } from './vital-state.js';
import { displayNameFromRoster } from '../../../../shared/engine-display-name';
import { getDistance } from '../../tactical/engine.js';
import { entitySlug } from '../../tactical/identity.js';
import { ownedSessionCharacter } from '../dm/dm-feature-gate.js';

import type { DmFactAction, TacticalMap } from '../../tactical/types.js';

/** The whole line; the nearest creatures come first. A long list of actors is left out. */
const MAX_LINE_CHARS = 300;
const MAX_ACTED_CHARS = 100;

const wordList = (names: string[]): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

type Seat = {
  id: string;
  isActive?: boolean | null;
  conditions?: Array<{ isActive?: boolean | null; condition?: { name?: string } | null }>;
};

/**
 * Where everyone is after the turn, in words, for the telling (#2236): the story had creatures
 * close in and circle while the board did not move. It names the creatures of the tactical digest,
 * which the same request has. Null when there is no board or no fight, or when the hero is
 * down: a creature may then carry the hero away.
 */
export async function describePlacesNow(params: {
  sessionId: string;
  userId: string;
  map: TacticalMap | null;
  actions: DmFactAction[];
  /** How many facts the turn left, told or not (`readTacticalMapForTelling`). */
  factCount: number;
}): Promise<string | null> {
  const { sessionId, userId, map, actions, factCount } = params;
  if (!map) return null;
  try {
    const encounter = await CombatEncounterService.getActiveEncounter(sessionId, userId);
    if (!encounter) return null;
    // The player's own hero: a companion can sit in the first seat.
    const character = await ownedSessionCharacter(sessionId, userId);
    if (!character) return null;
    const { participants } = await CombatEncounterService.getCombatState(encounter.id, userId);
    const hero = participants.find(
      (participant) =>
        participant.participantType === 'player' && participant.characterId === character.id,
    );
    const heroAt = map.entities.find((entity) => entity.id === hero?.id);
    if (!hero || !heroAt || vitalStateOf(hero as unknown as VitalsInput) !== 'standing')
      return null;

    const roster = rosterFor(participants, map);
    const nameOf = (id: string) => displayNameFromRoster(id, roster);
    const heroName = nameOf(hero.id);
    const seats = (participants as unknown as Seat[]).flatMap((seat) => {
      const at = map.entities.find((entity) => entity.id === seat.id);
      if (!at || at.isLiving === false || !seat.isActive || seat.id === hero.id) return [];
      const feet = getDistance(heroAt, at);
      const conditions = (seat.conditions ?? [])
        .filter((entry) => entry.isActive !== false && entry.condition?.name)
        .map((entry) => `, ${entry.condition!.name!.toLowerCase()}`);
      const place = feet <= 5 ? `next to ${heroName}` : `${feet} ft from ${heroName}`;
      return [{ at, feet, text: `${nameOf(seat.id)} is ${place}${conditions.join('')}.` }];
    });
    seats.sort((a, b) => a.feet - b.feet);

    // "Only" must be true: a fact without an action (a move, a Boss Move) is an act of somebody
    // that the actions do not name. What happened before this result is not known here.
    const actors = [...new Set(actions.map((action) => action.actorSlug))].map((slug) =>
      [heroAt, ...seats.map((seat) => seat.at)].find((entity) => entitySlug(entity) === slug),
    );
    const known = actors.flatMap((actor) => (actor ? [nameOf(actor.id)] : []));
    const acted = ` In this result only ${wordList(known)} acted.`;
    const only =
      acted.length <= MAX_ACTED_CHARS &&
      known.length > 0 &&
      known.length === actors.length &&
      known.length <= seats.length &&
      factCount === actions.length
        ? acted
        : '';

    let line = 'Now:';
    for (const { text } of seats) {
      if (line.length + 1 + text.length + only.length > MAX_LINE_CHARS) break;
      line += ` ${text}`;
    }
    return line === 'Now:' ? null : line + only;
  } catch {
    // An extra: a failed read must not cost the DM the board.
    return null;
  }
}
