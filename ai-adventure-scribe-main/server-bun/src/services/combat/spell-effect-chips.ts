/**
 * The Cast menu rows of a spell in `shared/fight-effects.ts` (#2271): whom it can name, and one row for
 * each word of Command.
 */
import { nonHostileDisposition } from './npc-turn-runner.js';
import { unaffectedBecause, type EffectCreature } from './spell-effect-rules.js';
import { vitalStateOf, type VitalsInput } from './vital-state.js';
import { fightEffectTargets, type FightEffectSpell } from '../../../../shared/fight-effects.js';
import { checkLineOfSight, getDistance } from '../../tactical/engine.js';

import type { TacticalMap } from '../../tactical/types.js';

type Seat = EffectCreature & {
  participantType?: string;
  isActive?: boolean | null;
  spellMarks?: ReadonlyArray<{ spellId: string }>;
};

export interface EffectChip {
  /** After "Cast Bane": the names, or the word of Command. */
  suffix: string;
  targetIds?: string[];
  groupTargetIds?: string[];
  spellOption?: string;
}

export function fightEffectChips(input: {
  effect: FightEffectSpell;
  spellLevel: number;
  slotLevel: number | null;
  rangeFeet: number;
  casterId: string;
  participants: readonly Seat[];
  map: TacticalMap | null;
  nameOf: (seat: Seat) => string;
}): EffectChip[] {
  const { effect, casterId, participants, map, rangeFeet, nameOf } = input;
  const seats = new Map(map?.entities.map((entity) => [entity.id, entity]));
  const caster = seats.get(casterId);
  const feetFromCaster = (id: string): number => {
    const seat = seats.get(id);
    if (!caster || !seat || id === casterId) return 0;
    return map && checkLineOfSight(map, casterId, id)
      ? getDistance(caster, seat)
      : Number.POSITIVE_INFINITY;
  };
  const isFriend = (seat: Seat): boolean =>
    seat.participantType === 'player' ||
    nonHostileDisposition(seat as unknown as Record<string, unknown>);
  const wanted = participants
    .filter(
      (seat) =>
        seat.isActive !== false &&
        vitalStateOf(seat as unknown as VitalsInput) !== 'dead' &&
        isFriend(seat) === (effect.aim === 'friend') &&
        !seat.spellMarks?.some(({ spellId }) => spellId === effect.id),
    )
    .map((seat) => ({ seat, feet: feetFromCaster(seat.id) }))
    .sort((left, right) => left.feet - right.feet);
  // A creature that the spell does nothing to stays off the row, while another one is there.
  const touched = wanted.filter(({ seat }) => !unaffectedBecause(effect, seat, {}, []));
  const rows = touched.length ? touched : wanted;
  if (!rows.length) return [];

  const most = fightEffectTargets(effect, input.spellLevel, input.slotLevel);
  const group: Seat[] = [];
  for (const { seat, feet } of rows) {
    const isNear = group.every((other) => {
      const [from, to] = [seats.get(other.id), seats.get(seat.id)];
      return !effect.withinFeet || !from || !to || getDistance(from, to) <= effect.withinFeet;
    });
    if (group.length < most && feet <= rangeFeet && isNear) group.push(seat);
  }
  const chip: EffectChip =
    effect.aim !== 'area' && group.length > 1
      ? {
          suffix: `: ${group.map(nameOf).join(', ')}`,
          groupTargetIds: group.map(({ id }) => id),
        }
      : { suffix: '', targetIds: rows.map(({ seat }) => seat.id) };
  return effect.options
    ? effect.options.map(({ id, name }) => ({
        ...chip,
        suffix: ` (${name})${chip.suffix}`,
        spellOption: id,
      }))
    : [chip];
}
