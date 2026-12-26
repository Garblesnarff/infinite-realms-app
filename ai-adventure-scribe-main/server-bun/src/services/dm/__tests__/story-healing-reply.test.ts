/** #2291: what the DM may not add to a healing spell that the engine resolved. */
import { expect, it } from 'bun:test';

import { dropResolvedHealing } from '../story-healing-reply';

const HERO = { id: 'c0a8', name: 'The Scholar' };
const roll = (type: string, purpose: string) => ({ type, purpose });
const act = (actor_id: string, spell_id: string | null) => ({
  actor_id,
  action_type: spell_id ? 'cast_spell' : 'attack',
  spell_id,
});

it('drops the second healing of the hero, as a roll and as a cast', () => {
  const envelope: Record<string, unknown> = {
    roll_requests: [
      roll('damage', 'Cure Wounds'),
      roll('damage', 'Hit points restored'),
      roll('damage', 'HP regained by Bram'),
      roll('damage', "The Scholar's Cure Wounds"),
      roll('damage', 'Healing for Bram'),
      roll('damage', 'Heal'),
      roll('damage', 'Health regained'),
    ],
    combat_actions: [
      act('the-scholar', 'cure-wounds'),
      act('The Scholar', 'Healing Word'),
      act('c0a8', 'cure-wounds'),
      act('player', 'cure-wounds'),
      act('hero', 'cure-wounds'),
    ],
  };
  dropResolvedHealing(envelope, HERO);
  expect(envelope).toEqual({ roll_requests: [], combat_actions: [] });
});

it('keeps the healing of somebody else, and what is no healing', () => {
  const envelope = {
    roll_requests: [
      roll('damage', 'Necrotic burn, the wound cannot heal'),
      roll('damage', "The priest's Cure Wounds on Bram"),
      roll('damage', 'Healing Word cast by the priest'),
      roll('damage', 'Potion of healing'),
      roll('damage', 'Fall damage'),
      roll('check', 'Medicine to heal the wound'),
    ],
    combat_actions: [
      act('the-priest', 'cure-wounds'),
      act('the-scholar', 'fire-bolt'),
      act('the-scholar', null),
    ],
  };
  const before = structuredClone(envelope);
  dropResolvedHealing(envelope, HERO);
  expect(envelope).toEqual(before);
  const empty = { text: 'x' };
  dropResolvedHealing(empty, HERO);
  expect(empty).toEqual({ text: 'x' });
});
