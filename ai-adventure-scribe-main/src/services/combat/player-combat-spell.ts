/**
 * The player combat spells, classified by how the client asks the player to take part. The lists are
 * shared with the server (`shared/player-combat-spells.ts`). Resolution belongs to the engine.
 */

import { FIGHT_EFFECT_SPELLS, type FightEffectOption } from '../../../shared/fight-effects';
import {
  PLAYER_COMBAT_DAMAGE_SPELLS,
  PLAYER_COMBAT_HEALING_SPELLS,
  PLAYER_COMBAT_SELF_SPELLS,
  type PlayerCombatDamageSpell,
  type PlayerCombatSpellKind,
} from '../../../shared/player-combat-spells';

import { getSpellById } from '@/utils/spell-lookup';

export type { PlayerCombatSpellKind };

export interface PlayerCombatSpell extends Omit<PlayerCombatDamageSpell, 'kind'> {
  kind: PlayerCombatSpellKind;
  /** A save spell that names one creature: it shows the "target saves" card. */
  singleTarget?: true;
  /** What the caster must choose first (the word of Command). */
  options?: readonly FightEffectOption[];
}

const PLAYER_COMBAT_SPELLS: readonly PlayerCombatSpell[] = [
  ...PLAYER_COMBAT_DAMAGE_SPELLS.map((spell) =>
    spell.kind === 'save' && !spell.areaOfEffect
      ? { ...spell, singleTarget: true as const }
      : spell,
  ),
  // #2271: a healing spell goes to a party member. No die is asked for: the engine rolls it.
  ...PLAYER_COMBAT_HEALING_SPELLS.map(({ id, name }) => ({ id, name, kind: 'heal' as const })),
  // A self spell names no target and rolls nothing.
  ...PLAYER_COMBAT_SELF_SPELLS.map(({ id, name }) => ({ id, name, kind: 'self' as const })),
  // #2271: an effect on a foe or in an area asks as a save spell does. A help goes to a friend.
  ...FIGHT_EFFECT_SPELLS.map(({ id, name, aim, saveAbility, options }) => ({
    id,
    name,
    kind:
      aim === 'friend'
        ? ('help' as const)
        : saveAbility
          ? ('save' as const)
          : ('auto-hit' as const),
    ...(saveAbility ? { saveAbility } : {}),
    ...(aim === 'area' ? { areaOfEffect: true as const } : {}),
    ...(aim === 'foe' && saveAbility ? { singleTarget: true as const } : {}),
    ...(options ? { options } : {}),
  })),
];

const byId = new Map(PLAYER_COMBAT_SPELLS.map((spell) => [spell.id, spell]));
const byName = new Map(PLAYER_COMBAT_SPELLS.map((spell) => [spell.name.toLowerCase(), spell]));

const normalize = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** Resolve a scoped combat spell from a model/engine id or display name. */
export function resolvePlayerCombatSpell(
  spellId?: string | null,
  spellName?: string | null,
): PlayerCombatSpell | null {
  const id = typeof spellId === 'string' ? normalize(spellId) : '';
  if (id && byId.has(id)) return byId.get(id) ?? null;
  const name = typeof spellName === 'string' ? spellName.trim().toLowerCase() : '';
  if (name && byName.has(name)) return byName.get(name) ?? null;
  if (id && byName.has(id.replace(/-/g, ' '))) return byName.get(id.replace(/-/g, ' ')) ?? null;
  return null;
}

const titleCase = (value: string): string =>
  value.replace(/-/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());

export function playerCombatSpellLabel(spellId?: string | null, spellName?: string | null): string {
  const resolved = resolvePlayerCombatSpell(spellId, spellName);
  if (resolved) return resolved.name;
  const raw = (spellName || spellId || '').trim();
  if (!raw) return 'unknown spell';
  return /[A-Z]/.test(raw) ? raw : titleCase(raw);
}

/** A cast that spends the bonus action leaves the Action, so it never ends the turn (#2271). */
export function castsWithBonusAction(action: {
  spell_id: string | null;
  metamagic?: string;
}): boolean {
  const castingTime = action.spell_id ? getSpellById(action.spell_id, false)?.casting_time : '';
  return action.metamagic === 'quickened' || !!castingTime?.toLowerCase().includes('bonus action');
}
