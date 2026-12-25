/** #2291: what the DM may not add to a healing spell that the engine resolved. */
import { expect, it } from 'bun:test';

import { dropResolvedHealing } from '../story-healing-reply';

it('drops the second healing, as a roll and as a cast, and nothing else', () => {
  const roll = (type: string, purpose: string) => ({ type, purpose });
  const act = (action_type: string, spell_id: string | null) => ({ action_type, spell_id });
  const envelope: Record<string, unknown> = {
    roll_requests: [
      roll('damage', 'Cure Wounds'),
      roll('damage', 'Hit points restored'),
      roll('damage', 'HP regained by Bram'),
      roll('damage', 'Fall damage'),
      roll('check', 'Medicine to heal the wound'),
    ],
    combat_actions: [
      act('cast_spell', 'cure-wounds'),
      act('cast_spell', 'Healing Word'),
      act('cast_spell', 'fire-bolt'),
      act('attack', null),
    ],
  };
  dropResolvedHealing(envelope);
  expect(envelope).toEqual({
    roll_requests: [roll('damage', 'Fall damage'), roll('check', 'Medicine to heal the wound')],
    combat_actions: [act('cast_spell', 'fire-bolt'), act('attack', null)],
  });
  const empty = { text: 'x' };
  dropResolvedHealing(empty);
  expect(empty).toEqual({ text: 'x' });
});
